import { isUnrecoverableSigningError, signTransaction } from '../transaction-signing'
import { parseAccountId, type ChainAccount } from '@/core/accounts/domain'
import { parseChainId, type AssetRegistry } from '@/core/chains/registry'
import { parseKeyDomainId } from '@/core/keyring/domain'
import type { PreparedSigningCommand, SigningCommandId, SigningResult } from '@/core/keyring/ports'
import {
  type NearIntentsTransactionBinding,
  parseTransactionId,
  parseTransactionSegmentId,
  type TransactionAccountScope,
  type TransactionGraph,
  type TransactionId,
  type TransactionLifecycleStatus,
  type TransactionSegmentEvent
} from '@/core/transactions/domain'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'
import {
  persistPendingTransactionStatus,
  persistSignedTransactionGraph,
  transitionPendingTransactionGraph
} from '@/services/chains/pending-transaction-persistence'
import {
  resumeSignedTransfers,
  type PendingBroadcastRecoveryResult
} from '@/services/chains/pending-transfer-recovery'
import type {
  AwaitingApprovalDashTransfer,
  DashPendingTransferStore,
  PendingDashTransfer,
  SignedPendingDashTransfer
} from '@/infrastructure/chains/dash/dash-pending-transfer-store'
import type { DashInsightClient } from '@/infrastructure/chains/dash/dash-insight-client'
import type { DashDiscoveryRepository } from '@/infrastructure/chains/dash/dash-discovery-repository'
import type { DashAddressDerivationPort } from '@/infrastructure/chains/dash/dash-address-scanner'
import { prepareDashTransfer } from '@/infrastructure/chains/dash/dash-transfer-preparer'
import { finalizeDashPsbt } from '@/infrastructure/chains/dash/dash-psbt'
import { createDashTransferGraph } from '@/infrastructure/chains/dash/dash-transaction-graph'
import { dashTransactionNetworkAdapter } from '@/infrastructure/chains/dash/dash-transaction-network-adapter'
import { DashTransactionBuildError } from '@/infrastructure/chains/dash/dash-coin-selection'

function dashTransferPayload(chainId: string, accountIndex: number, psbt: string) {
  return Object.freeze({
    kind: 'dash-psbt' as const,
    chainId: parseChainId(chainId).id,
    accountIndex,
    psbt
  })
}

export interface DashTransferSigningPort {
  readonly prepare: (
    keyDomainId: ChainAccount['scope']['keyDomainId'],
    payload: ReturnType<typeof dashTransferPayload>,
    signal?: AbortSignal
  ) => Promise<PreparedSigningCommand>
  readonly confirm: (
    keyDomainId: ChainAccount['scope']['keyDomainId'],
    commandId: SigningCommandId,
    signal?: AbortSignal
  ) => Promise<SigningResult>
  readonly cancel: (
    keyDomainId: ChainAccount['scope']['keyDomainId'],
    commandId: SigningCommandId,
    signal?: AbortSignal
  ) => Promise<void>
}

export interface DashTransferOrchestratorOptions {
  readonly chainId: string
  readonly repository: TransactionRepository
  readonly pendingStore: DashPendingTransferStore
  readonly signer: DashTransferSigningPort
  readonly rpc: DashInsightClient
  readonly derivation: DashAddressDerivationPort
  readonly discovery: DashDiscoveryRepository
  readonly assets: AssetRegistry
  readonly now?: () => number
  readonly createId?: () => string
  readonly onPendingBroadcast?: () => Promise<void> | void
  readonly canBroadcastSigned?: (scope: TransactionAccountScope) => Promise<boolean> | boolean
  readonly onMonitoringRequired?: (
    graph: TransactionGraph,
    recovered: boolean
  ) => Promise<void> | void
}

export interface PrepareDashTransferInput {
  readonly chainAccount: ChainAccount
  readonly accountIndex: number
  readonly recipient: string
  readonly amountRaw: string
  readonly maximum?: boolean
  readonly signal?: AbortSignal
  readonly nearIntentsBinding?: NearIntentsTransactionBinding
}

export interface PreparedDashTransferApproval {
  readonly graph: TransactionGraph
  readonly signing: PreparedSigningCommand
}

function normalizeScope(value: TransactionAccountScope): TransactionAccountScope {
  return Object.freeze({
    keyDomainId: parseKeyDomainId(value.keyDomainId),
    accountId: parseAccountId(value.accountId)
  })
}

function scopesMatch(left: TransactionAccountScope, right: TransactionAccountScope): boolean {
  return left.keyDomainId === right.keyDomainId && left.accountId === right.accountId
}

function pendingSigning(pending: AwaitingApprovalDashTransfer): PreparedSigningCommand {
  return Object.freeze({
    commandId: pending.signingCommandId,
    chainId: parseChainId(pending.prepared.chainId).id,
    operation: 'transaction' as const,
    summary: pending.signingSummary,
    payloadFingerprint: Object.freeze({
      algorithm: 'sha256' as const,
      digestHex: pending.payloadFingerprint
    }),
    execution: pending.signingExecution ?? Object.freeze({ kind: 'internal' as const }),
    expiresAt: pending.expiresAt
  })
}

export class DashTransferOrchestrator {
  private readonly chainId: string
  private readonly repository: TransactionRepository
  private readonly pendingStore: DashPendingTransferStore
  private readonly signer: DashTransferSigningPort
  private readonly rpc: DashInsightClient
  private readonly derivation: DashAddressDerivationPort
  private readonly discovery: DashDiscoveryRepository
  private readonly assets: AssetRegistry
  private readonly now: () => number
  private readonly createId: () => string
  private readonly onPendingBroadcast?: DashTransferOrchestratorOptions['onPendingBroadcast']
  private readonly canBroadcastSigned?: DashTransferOrchestratorOptions['canBroadcastSigned']
  private readonly onMonitoringRequired?: DashTransferOrchestratorOptions['onMonitoringRequired']

  constructor(options: DashTransferOrchestratorOptions) {
    this.chainId = parseChainId(options.chainId).id
    this.repository = options.repository
    this.pendingStore = options.pendingStore
    this.signer = options.signer
    this.rpc = options.rpc
    this.derivation = options.derivation
    this.discovery = options.discovery
    this.assets = options.assets
    this.now = options.now ?? Date.now
    this.createId = options.createId ?? (() => crypto.randomUUID())
    this.onPendingBroadcast = options.onPendingBroadcast
    this.canBroadcastSigned = options.canBroadcastSigned
    this.onMonitoringRequired = options.onMonitoringRequired
  }

  async prepare(input: PrepareDashTransferInput): Promise<PreparedDashTransferApproval> {
    if (input.chainAccount.scope.chainId !== this.chainId) {
      throw new Error('Dash transfer network does not match its ChainAccount')
    }
    const prepared = await prepareDashTransfer({
      chainId: this.chainId,
      accountIndex: input.accountIndex,
      keyDomainId: input.chainAccount.scope.keyDomainId,
      scope: input.chainAccount.scope,
      recipient: input.recipient,
      amountDuffs: input.amountRaw,
      maximum: input.maximum === true,
      rpc: this.rpc,
      derivation: this.derivation,
      repository: this.discovery,
      signal: input.signal
    })
    const signing = await this.signer.prepare(
      input.chainAccount.scope.keyDomainId,
      dashTransferPayload(this.chainId, input.accountIndex, prepared.psbtBase64),
      input.signal
    )
    if (signing.summary.schema !== 'dash.psbt.v1' || signing.expiresAt <= this.timestamp()) {
      await this.cancelSigning(
        input.chainAccount.scope.keyDomainId,
        signing.commandId,
        input.signal
      ).catch(() => {})
      throw new Error('Dash signing request cannot be approved')
    }
    const id = this.createId()
    const transactionId = parseTransactionId(`transaction:dash:${id}`)
    const segmentId = parseTransactionSegmentId(`segment:dash:${id}`)
    const scope = normalizeScope(input.chainAccount.scope)
    const graph = createDashTransferGraph({
      prepared,
      scope,
      transactionId,
      segmentId,
      assets: this.assets,
      createdAt: this.timestamp(),
      chainAccountId: input.chainAccount.id
    })
    const pending: AwaitingApprovalDashTransfer = Object.freeze({
      schemaVersion: 1,
      phase: 'awaiting-approval',
      transactionId,
      segmentId,
      scope,
      prepared,
      signingSummary: signing.summary,
      signingCommandId: signing.commandId,
      signingExecution: signing.execution,
      accountIndex: input.accountIndex,
      payloadFingerprint: signing.payloadFingerprint.digestHex,
      expiresAt: signing.expiresAt
    })
    try {
      await this.pendingStore.put(pending, graph)
      return Object.freeze({ graph, signing })
    } catch (error) {
      await Promise.all([
        this.pendingStore.delete(transactionId).catch(() => {}),
        this.cancelSigning(scope.keyDomainId, signing.commandId, input.signal).catch(() => {})
      ])
      throw error
    }
  }

  async getPendingApproval(input: {
    readonly scope: TransactionAccountScope
    readonly transactionId: TransactionId
  }): Promise<PreparedDashTransferApproval | null> {
    const pending = await this.pendingStore.get(input.transactionId)
    if (
      !pending ||
      pending.phase !== 'awaiting-approval' ||
      !scopesMatch(pending.scope, input.scope)
    ) {
      return null
    }
    if (this.timestamp() >= pending.expiresAt) {
      await this.failAwaitingApproval(pending)
      return null
    }
    const graph = await this.requireReviewGraph(pending)
    return Object.freeze({ graph, signing: pendingSigning(pending) })
  }

  async approve(input: {
    readonly scope: TransactionAccountScope
    readonly transactionId: TransactionId
    readonly payloadFingerprint: string
    readonly signal?: AbortSignal
  }): Promise<{
    readonly status: 'broadcast' | 'signed-pending-broadcast'
    readonly graph: TransactionGraph
  }> {
    const pending = await this.pendingStore.get(input.transactionId)
    if (!pending || !scopesMatch(pending.scope, input.scope)) {
      throw new Error('Pending Dash transfer was not found')
    }
    if (pending.phase === 'signed') {
      throw new Error('Dash transfer is already signed; resume its broadcast instead')
    }
    if (input.payloadFingerprint !== pending.payloadFingerprint) {
      throw new Error('Dash approval payload fingerprint does not match')
    }
    if (this.timestamp() >= pending.expiresAt) {
      await this.failAwaitingApproval(pending, input.signal)
      throw new Error('Dash signing request expired')
    }
    let graph = this.transitionReviewGraph(
      pending,
      await this.requireReviewGraph(pending),
      'approved'
    )
    const signed = await signTransaction('dash', {
      persistApproval: () => this.pendingStore.put(pending, graph),
      failApproval: () => this.failAwaitingApproval(pending, input.signal),
      confirm: () =>
        this.signer.confirm(pending.scope.keyDomainId, pending.signingCommandId, input.signal)
    })
    if (signed.kind !== 'signed-payload' || signed.payload.encoding !== 'base64') {
      await this.pendingStore.delete(pending.transactionId)
      throw new Error('Signed Dash transaction failed integrity validation')
    }
    let finalized: ReturnType<typeof finalizeDashPsbt>
    try {
      finalized = finalizeDashPsbt({
        prepared: pending.prepared,
        signedPsbtBase64: signed.payload.value
      })
    } catch {
      await this.pendingStore.delete(pending.transactionId)
      throw new Error('Signed Dash transaction failed integrity validation')
    }
    const signedPending: SignedPendingDashTransfer = Object.freeze({
      schemaVersion: 1,
      phase: 'signed',
      transactionId: pending.transactionId,
      segmentId: pending.segmentId,
      scope: pending.scope,
      rawTransactionHex: finalized.rawTransactionHex,
      transactionHash: finalized.transactionId,
      signedAt: this.timestamp()
    })
    graph = this.transitionReviewGraph(pending, graph, 'signed', {
      transactionHash: signedPending.transactionHash
    })
    await this.pendingStore.put(signedPending, graph)
    graph = await this.persistSignedGraph(signedPending, graph)
    return this.broadcast(signedPending, input.signal, graph)
  }

  async reject(input: {
    readonly scope: TransactionAccountScope
    readonly transactionId: TransactionId
    readonly signal?: AbortSignal
  }): Promise<TransactionGraph> {
    const pending = await this.pendingStore.get(input.transactionId)
    if (!pending || !scopesMatch(pending.scope, input.scope) || pending.phase === 'signed') {
      throw new Error('Pending Dash approval was not found')
    }
    const graph = this.transitionReviewGraph(
      pending,
      await this.requireReviewGraph(pending),
      'failed',
      undefined,
      { code: 'user-rejected', occurredAt: this.timestamp() }
    )
    await Promise.all([
      this.pendingStore.delete(input.transactionId),
      this.cancelSigning(pending.scope.keyDomainId, pending.signingCommandId, input.signal).catch(
        () => {}
      )
    ])
    return graph
  }

  async resumeBroadcast(input: {
    readonly scope: TransactionAccountScope
    readonly transactionId: TransactionId
    readonly signal?: AbortSignal
  }) {
    const pending = await this.pendingStore.get(input.transactionId)
    if (!pending || !scopesMatch(pending.scope, input.scope) || pending.phase !== 'signed') {
      throw new Error('Signed Dash transfer was not found')
    }
    return this.broadcast(pending, input.signal)
  }

  async resumePendingBroadcasts(): Promise<PendingBroadcastRecoveryResult> {
    const signed = (await this.pendingStore.list()).filter(
      (candidate): candidate is SignedPendingDashTransfer => candidate.phase === 'signed'
    )
    return resumeSignedTransfers(signed, candidate => this.broadcast(candidate))
  }

  cancelAwaitingApprovalsForScope(scope: TransactionAccountScope, signal?: AbortSignal) {
    return this.cancelAwaitingApprovals(candidate => scopesMatch(candidate.scope, scope), signal)
  }

  cancelAwaitingApprovalsExceptScope(scope: TransactionAccountScope, signal?: AbortSignal) {
    return this.cancelAwaitingApprovals(candidate => !scopesMatch(candidate.scope, scope), signal)
  }

  cancelAllAwaitingApprovals(signal?: AbortSignal) {
    return this.cancelAwaitingApprovals(() => true, signal)
  }

  clearPendingTransfers() {
    return this.pendingStore.clear()
  }

  private async broadcast(
    pending: SignedPendingDashTransfer,
    signal?: AbortSignal,
    currentGraph?: TransactionGraph
  ) {
    const signedGraph = await this.persistSignedGraph(pending, currentGraph)
    if ((await this.canBroadcastSigned?.(pending.scope)) === false) {
      await Promise.resolve(this.onPendingBroadcast?.()).catch(() => {})
      return Object.freeze({ status: 'signed-pending-broadcast' as const, graph: signedGraph })
    }
    let accepted = false
    try {
      await dashTransactionNetworkAdapter.broadcastTransaction({
        rpc: this.rpc,
        rawTransactionHex: pending.rawTransactionHex,
        expectedTransactionHash: pending.transactionHash,
        signal
      })
      accepted = true
    } catch {
      const observed = await dashTransactionNetworkAdapter
        .getTransactionStatus(this.rpc, pending.transactionHash, signal)
        .catch(() => null)
      accepted = observed !== null
    }
    if (!accepted) {
      await Promise.resolve(this.onPendingBroadcast?.()).catch(() => {})
      return Object.freeze({ status: 'signed-pending-broadcast' as const, graph: signedGraph })
    }
    const graph = await persistPendingTransactionStatus({
      repository: this.repository,
      reference: pending,
      eventId: `event:dash:${this.createId()}`,
      label: 'Dash',
      status: 'broadcast',
      observedAt: this.timestamp(),
      evidence: { transactionHash: pending.transactionHash }
    })
    await this.pendingStore.delete(pending.transactionId)
    await Promise.resolve(this.onMonitoringRequired?.(graph, currentGraph === undefined)).catch(
      () => {}
    )
    return Object.freeze({ status: 'broadcast' as const, graph })
  }

  private async cancelAwaitingApprovals(
    matches: (pending: AwaitingApprovalDashTransfer) => boolean,
    signal?: AbortSignal
  ) {
    const pending = (await this.pendingStore.list()).filter(
      (candidate): candidate is AwaitingApprovalDashTransfer =>
        candidate.phase === 'awaiting-approval' && matches(candidate)
    )
    for (const candidate of pending) {
      await this.cancelSigning(candidate.scope.keyDomainId, candidate.signingCommandId, signal)
      await this.pendingStore.delete(candidate.transactionId)
    }
    return pending.length
  }

  private async failAwaitingApproval(pending: AwaitingApprovalDashTransfer, signal?: AbortSignal) {
    await Promise.all([
      this.pendingStore.delete(pending.transactionId),
      this.cancelSigning(pending.scope.keyDomainId, pending.signingCommandId, signal).catch(
        () => {}
      )
    ])
  }

  private async requireReviewGraph(pending: PendingDashTransfer): Promise<TransactionGraph> {
    const sessionGraph = await this.pendingStore.getReviewGraph(pending.transactionId)
    if (sessionGraph) return sessionGraph
    throw new Error('Pending Dash review graph was not found')
  }

  private transitionReviewGraph(
    pending: Pick<AwaitingApprovalDashTransfer, 'transactionId' | 'segmentId'>,
    graph: TransactionGraph,
    status: TransactionLifecycleStatus,
    evidence?: TransactionSegmentEvent['evidence'],
    failure?: TransactionSegmentEvent['failure']
  ) {
    return transitionPendingTransactionGraph({
      reference: pending,
      graph,
      status,
      eventId: `event:dash:${this.createId()}`,
      observedAt: this.timestamp(),
      evidence,
      failure,
      label: 'Dash'
    })
  }

  private persistSignedGraph(pending: SignedPendingDashTransfer, currentGraph?: TransactionGraph) {
    return persistSignedTransactionGraph({
      validateEvidence: segment =>
        segment.target.kind === 'onchain' && segment.target.chainId === this.chainId,
      repository: this.repository,
      reference: pending,
      currentGraph,
      loadReviewGraph: () => this.requireReviewGraph(pending),
      label: 'Dash'
    })
  }

  private async cancelSigning(
    keyDomainId: ChainAccount['scope']['keyDomainId'],
    commandId: SigningCommandId,
    signal?: AbortSignal
  ) {
    try {
      await this.signer.cancel(keyDomainId, commandId, signal)
    } catch (error) {
      if (!isUnrecoverableSigningError(error)) throw error
    }
  }

  private timestamp() {
    const value = this.now()
    if (!Number.isSafeInteger(value) || value < 0)
      throw new Error('Invalid Dash transfer timestamp')
    return value
  }
}

export { DashTransactionBuildError }
