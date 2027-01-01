import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import type { KeyringCommandBinding, KeyringCommandPayload } from '@/core/keyring/ports'
import type { KeyDomainId } from '@/core/keyring/domain'
import { parseSigningSummary, type DashPsbtSummary } from '@/core/keyring/domain'
import {
  parseSigningCommandId,
  type PreparedSigningCommand,
  type SigningCommandId,
  type SigningResult
} from '@/core/keyring/ports'
import type { ChainId } from '@/core/chains/domain'
import { parseChainId } from '@/core/chains/registry'
import { DASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'
import {
  assertExactKeys,
  readBoolean,
  readLiteral,
  readRecord,
  readSafeInteger,
  readString
} from '@/core/keyring/protocol/raw-wallet-engine'
import {
  BackgroundMultichainTransport,
  type BackgroundMultichainForwarder
} from './background-transport'

export interface DashSigningPreparePayload {
  readonly kind: 'dash-psbt'
  readonly chainId: ChainId
  readonly accountIndex: number
  readonly psbt: string
}

export interface DashSigningCredentialBindingProvider {
  readonly getCredentialBinding: (
    keyDomainId: string
  ) => Promise<Extract<KeyringCommandBinding, { readonly kind: 'credential' }>>
}

export interface DashMultichainSigningClientOptions {
  readonly credentials: DashSigningCredentialBindingProvider
  readonly forward?: BackgroundMultichainForwarder
  readonly now?: () => number
  readonly createCommandId?: () => string
}

function parseCanonicalBase64(value: unknown, label: string, maximum: number): string {
  const parsed = readString(value, label, maximum)
  if (
    parsed.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(parsed)
  ) {
    throw new Error(`${label} must be canonical base64`)
  }
  return parsed
}

function parsePreparedDashSigning(
  value: unknown,
  payload: DashSigningPreparePayload
): PreparedSigningCommand {
  const record = readRecord(value, 'Prepared Dash signing command')
  assertExactKeys(
    record,
    [
      'commandId',
      'chainId',
      'operation',
      'summary',
      'payloadFingerprint',
      'execution',
      'expiresAt'
    ],
    [],
    'Prepared Dash signing command'
  )
  if (record.chainId !== payload.chainId) {
    throw new Error('Prepared Dash signing chain does not match the request')
  }
  readLiteral(record.operation, ['transaction'], 'Dash signing operation')
  const fingerprint = readRecord(record.payloadFingerprint, 'Dash signing payload fingerprint')
  assertExactKeys(fingerprint, ['algorithm', 'digestHex'], [], 'Dash signing payload fingerprint')
  const execution = readRecord(record.execution, 'Dash signing execution')
  assertExactKeys(execution, ['kind'], [], 'Dash signing execution')
  readLiteral(execution.kind, ['internal'], 'Dash signing execution kind')
  const digestHex = readString(fingerprint.digestHex, 'Dash fingerprint digest', 64)
  if (!/^[0-9a-f]{64}$/.test(digestHex)) {
    throw new Error('Dash fingerprint digest must be canonical lowercase hex')
  }
  const chainId = parseChainId(payload.chainId).id
  const summary = parseSigningSummary(record.summary, {
    family: 'dash',
    chainId,
    operation: 'transaction'
  })
  if (summary.schema !== 'dash.psbt.v1') throw new Error('Invalid Dash review summary')
  return Object.freeze({
    commandId: parseSigningCommandId(readString(record.commandId, 'Dash signing command ID', 128)),
    chainId,
    operation: 'transaction',
    summary: summary as DashPsbtSummary,
    payloadFingerprint: Object.freeze({
      algorithm: readLiteral(fingerprint.algorithm, ['sha256'], 'fingerprint algorithm'),
      digestHex
    }),
    execution: Object.freeze({ kind: 'internal' as const }),
    expiresAt: readSafeInteger(record.expiresAt, 'Dash signing expiry', Number.MAX_SAFE_INTEGER)
  })
}

function parseSignedDashTransaction(value: unknown): SigningResult {
  const record = readRecord(value, 'Signed Dash transaction')
  assertExactKeys(record, ['kind', 'payload', 'transactionId'], [], 'Signed Dash transaction')
  readLiteral(record.kind, ['signed-payload'], 'signed Dash result kind')
  const payload = readRecord(record.payload, 'Signed Dash transaction payload')
  assertExactKeys(payload, ['encoding', 'value'], [], 'Signed Dash transaction payload')
  readLiteral(payload.encoding, ['base64'], 'signed Dash payload encoding')
  const transactionId = readString(record.transactionId, 'signed Dash transaction ID', 64)
  if (!/^[0-9a-f]{64}$/.test(transactionId)) {
    throw new Error('signed Dash transaction ID must be canonical lowercase hex')
  }
  return Object.freeze({
    kind: 'signed-payload' as const,
    payload: Object.freeze({
      encoding: 'base64' as const,
      value: parseCanonicalBase64(payload.value, 'signed Dash PSBT', 2 * 1024 * 1024)
    }),
    transactionId
  })
}

export class DashMultichainSigningClient {
  private readonly commandClient: MultichainCommandClient

  constructor(private readonly options: DashMultichainSigningClientOptions) {
    this.commandClient = new MultichainCommandClient(
      new BackgroundMultichainTransport(options.forward),
      {
        defaultTimeoutMs: 120_000,
        maxTimeoutMs: 120_000,
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.createCommandId === undefined
          ? {}
          : { createCommandId: options.createCommandId })
      }
    )
  }

  async prepare(
    keyDomainId: KeyDomainId,
    payload: DashSigningPreparePayload,
    signal?: AbortSignal
  ): Promise<PreparedSigningCommand> {
    if (payload.chainId !== DASH_CHAIN_IDS.mainnet && payload.chainId !== DASH_CHAIN_IDS.testnet) {
      throw new Error('Unsupported Dash chain ID')
    }
    const binding = await this.options.credentials.getCredentialBinding(keyDomainId)
    return this.commandClient.execute(
      {
        operation: 'signing.prepare',
        binding,
        payload: payload as unknown as KeyringCommandPayload,
        signal
      },
      value => parsePreparedDashSigning(value, payload)
    )
  }

  async confirm(
    keyDomainId: KeyDomainId,
    commandId: SigningCommandId,
    signal?: AbortSignal
  ): Promise<SigningResult> {
    const binding = await this.options.credentials.getCredentialBinding(keyDomainId)
    return this.commandClient.execute(
      {
        operation: 'signing.confirm',
        binding,
        payload: { signingCommandId: commandId },
        signal
      },
      parseSignedDashTransaction
    )
  }

  async cancel(
    keyDomainId: KeyDomainId,
    commandId: SigningCommandId,
    signal?: AbortSignal
  ): Promise<void> {
    const binding = await this.options.credentials.getCredentialBinding(keyDomainId)
    await this.commandClient.execute(
      {
        operation: 'signing.cancel',
        binding,
        payload: { signingCommandId: commandId },
        signal
      },
      value => {
        const record = readRecord(value, 'Cancelled Dash signing command')
        assertExactKeys(record, ['cancelled'], [], 'Cancelled Dash signing command')
        return readBoolean(record.cancelled, 'cancelled Dash signing state')
      }
    )
  }
}
