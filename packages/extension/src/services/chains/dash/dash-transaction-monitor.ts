import { parseChainId } from '@/core/chains/registry'
import {
  parseTransactionEventId,
  type TransactionAccountScope,
  type TransactionGraph,
  type TransactionSegment,
  type TransactionSegmentEvent
} from '@/core/transactions/domain'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import {
  createScopedMonitorPoll,
  monitoredSegments,
  parseMonitorConcurrency,
  settleMonitorWork
} from '@/services/chains/transaction-monitor'
import type { DashInsightClient, DashTransactionStatus } from '@/infrastructure/chains/dash'
import { dashTransactionNetworkAdapter } from '@/infrastructure/chains/dash/dash-transaction-network-adapter'
import { DASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'

export interface DashTransactionMonitorResult {
  readonly checked: number
  readonly applied: number
  readonly unchanged: number
  readonly errors: number
}

function eventForStatus(
  status: DashTransactionStatus,
  requiredConfirmations: number,
  eventId: ReturnType<typeof parseTransactionEventId>,
  observedAt: number
): TransactionSegmentEvent | null {
  const confirmed = status.instantSendLocked || status.confirmations >= requiredConfirmations
  if (status.confirmations <= 0 && !status.instantSendLocked) {
    return Object.freeze({
      id: eventId,
      status: 'confirming',
      cause: 'reconciliation',
      observedAt,
      evidence: Object.freeze({
        transactionHash: status.transactionId,
        confirmations: 0,
        requiredConfirmations
      })
    })
  }
  return Object.freeze({
    id: eventId,
    status: confirmed ? 'final' : 'confirming',
    cause: 'reconciliation',
    observedAt,
    evidence: Object.freeze({
      transactionHash: status.transactionId,
      ...(status.blockHeight === null ? {} : { blockHeight: status.blockHeight }),
      confirmations: status.instantSendLocked
        ? Math.max(status.confirmations, 1)
        : status.confirmations,
      requiredConfirmations: status.instantSendLocked ? 1 : requiredConfirmations
    })
  })
}

export class DashTransactionMonitor {
  private readonly repository: TransactionRepository
  private readonly chainId: ReturnType<typeof parseChainId>['id']
  private readonly rpc: Pick<DashInsightClient, 'getTransactionStatus'>
  private readonly requiredConfirmations: number
  private readonly now: () => number
  private readonly createEventId: () => string
  private readonly concurrency: number
  private readonly pollScopes = createScopedMonitorPoll(
    (scopes): Promise<DashTransactionMonitorResult> => this.runPoll(scopes),
    'Dash transaction monitor Account scope limit exceeded',
    'Invalid Dash transaction monitor Account scope'
  )

  constructor(options: {
    readonly repository: TransactionRepository
    readonly chainId: string
    readonly rpc: Pick<DashInsightClient, 'getTransactionStatus'>
    readonly requiredConfirmations: number
    readonly now?: () => number
    readonly createEventId?: () => string
    readonly concurrency?: number
  }) {
    const chainId = parseChainId(options.chainId).id
    if (chainId !== DASH_CHAIN_IDS.mainnet && chainId !== DASH_CHAIN_IDS.testnet) {
      throw new Error('Dash transaction monitor requires a supported Dash chain')
    }
    this.repository = options.repository
    this.chainId = chainId
    this.rpc = options.rpc
    this.requiredConfirmations = options.requiredConfirmations
    this.now = options.now ?? Date.now
    this.createEventId = options.createEventId ?? (() => crypto.randomUUID())
    this.concurrency = parseMonitorConcurrency(options.concurrency, 'Dash')
  }

  poll(scopes: readonly TransactionAccountScope[]): Promise<DashTransactionMonitorResult> {
    return this.pollScopes(scopes)
  }

  private async runPoll(
    scopes: readonly TransactionAccountScope[]
  ): Promise<DashTransactionMonitorResult> {
    const graphs: TransactionGraph[] = []
    for (const scope of scopes) {
      graphs.push(
        ...(await this.repository.list({
          scope,
          chainId: this.chainId,
          statuses: ['signed', 'broadcast', 'confirming'],
          limit: 200
        }))
      )
    }
    const work = graphs.flatMap(graph =>
      monitoredSegments(graph, this.chainId, true).map(segment => ({ graph, segment }))
    )
    const results = await settleMonitorWork(work, this.concurrency, item => this.observe(item))
    let applied = 0
    let unchanged = 0
    let errors = 0
    for (const result of results) {
      if (result.status === 'rejected') errors += 1
      else if (result.value === 'applied') applied += 1
      else unchanged += 1
    }
    return Object.freeze({ checked: work.length, applied, unchanged, errors })
  }

  private async observe(input: {
    readonly graph: TransactionGraph
    readonly segment: TransactionSegment
  }): Promise<'applied' | 'unchanged'> {
    const hash = input.segment.evidence?.transactionHash
    if (!hash) throw new Error('Monitored Dash transaction has no hash')
    const status = await dashTransactionNetworkAdapter.getTransactionStatus(this.rpc, hash)
    const event = eventForStatus(
      status,
      this.requiredConfirmations,
      parseTransactionEventId(`event:dash:${this.createEventId()}`),
      this.now()
    )
    if (!event) return 'unchanged'
    const result = await writeLocalActivity('applySegmentEvent', this.repository, {
      scope: input.graph.root.scope,
      transactionId: input.graph.root.id,
      segmentId: input.segment.id,
      event,
      expectedRootRevision: input.graph.root.revision,
      expectedSegmentRevision: input.segment.revision
    })
    return result.status === 'applied' ? 'applied' : 'unchanged'
  }
}
