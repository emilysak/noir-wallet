import { readRecord } from '@/lib/record'
import { parseChainId } from '@/core/chains/registry'
import { parseSigningSummary, type DashPsbtSummary } from '@/core/keyring/domain'
import {
  parseSigningCommandId,
  type SigningCommandId,
  type SigningExecution
} from '@/core/keyring/ports'
import type {
  TransactionAccountScope,
  TransactionGraph,
  TransactionId
} from '@/core/transactions/domain'
import {
  assertPendingTransferKeys as assertExactKeys,
  ChromeSessionPendingTransactionStore,
  parsePendingTransferBase,
  readPendingTransferTimestamp as readTimestamp,
  type PendingTransferBase,
  type SessionStorageArea
} from '../pending-transaction-store'
import type { PreparedDashPsbt } from './dash-psbt'

const STORAGE_KEY_PREFIX = 'dash_pending_transfer:'
const REVIEW_GRAPH_STORAGE_KEY_PREFIX = 'dash_pending_review_graph:'
const SCHEMA_VERSION = 1 as const
const MAX_PENDING_TRANSFERS = 256

export interface PreparedDashTransfer extends PreparedDashPsbt {
  readonly maximum: boolean
}

export interface AwaitingApprovalDashTransfer extends PendingTransferBase<typeof SCHEMA_VERSION> {
  readonly phase: 'awaiting-approval'
  readonly prepared: PreparedDashTransfer
  readonly signingSummary: DashPsbtSummary
  readonly signingCommandId: SigningCommandId
  readonly signingExecution?: SigningExecution
  readonly accountIndex: number
  readonly payloadFingerprint: string
  readonly expiresAt: number
}

export interface SignedPendingDashTransfer extends PendingTransferBase<typeof SCHEMA_VERSION> {
  readonly phase: 'signed'
  readonly rawTransactionHex: string
  readonly transactionHash: string
  readonly signedAt: number
}

export type PendingDashTransfer = AwaitingApprovalDashTransfer | SignedPendingDashTransfer

function parsePrepared(value: unknown): PreparedDashTransfer {
  const record = readRecord(value, 'Prepared Dash transfer')
  if (
    typeof record.chainId !== 'string' ||
    typeof record.psbtBase64 !== 'string' ||
    typeof record.unsignedTransactionId !== 'string' ||
    typeof record.amountDuffs !== 'string' ||
    typeof record.feeDuffs !== 'string'
  ) {
    throw new Error('Invalid prepared Dash transfer')
  }
  parseChainId(record.chainId)
  return Object.freeze(record as unknown as PreparedDashTransfer)
}

export function parsePendingDashTransfer(value: unknown): PendingDashTransfer {
  const record = readRecord(value, 'Pending Dash transfer')
  if (record.phase === 'awaiting-approval') {
    assertExactKeys(
      record,
      [
        'schemaVersion',
        'phase',
        'transactionId',
        'segmentId',
        'scope',
        'prepared',
        'signingSummary',
        'signingCommandId',
        ...(Object.prototype.hasOwnProperty.call(record, 'signingExecution')
          ? ['signingExecution']
          : []),
        'accountIndex',
        'payloadFingerprint',
        'expiresAt'
      ],
      'Pending Dash transfer'
    )
    const prepared = parsePrepared(record.prepared)
    const summary = parseSigningSummary(record.signingSummary, {
      family: 'dash',
      chainId: parseChainId(prepared.chainId).id,
      operation: 'transaction'
    })
    if (summary.schema !== 'dash.psbt.v1') throw new Error('Invalid Dash review summary')
    return Object.freeze({
      ...parsePendingTransferBase(record, SCHEMA_VERSION, 'Dash'),
      phase: 'awaiting-approval',
      prepared,
      signingSummary: summary,
      signingCommandId: parseSigningCommandId(String(record.signingCommandId)),
      ...(record.signingExecution === undefined
        ? {}
        : { signingExecution: record.signingExecution as SigningExecution }),
      accountIndex: Number(record.accountIndex),
      payloadFingerprint: String(record.payloadFingerprint),
      expiresAt: readTimestamp(record.expiresAt, 'Dash signing expiry')
    })
  }
  if (record.phase === 'signed') {
    assertExactKeys(
      record,
      [
        'schemaVersion',
        'phase',
        'transactionId',
        'segmentId',
        'scope',
        'rawTransactionHex',
        'transactionHash',
        'signedAt'
      ],
      'Pending Dash transfer'
    )
    if (
      typeof record.rawTransactionHex !== 'string' ||
      !/^[0-9a-f]+$/.test(record.rawTransactionHex) ||
      typeof record.transactionHash !== 'string' ||
      !/^[0-9a-f]{64}$/.test(record.transactionHash)
    ) {
      throw new Error('Invalid signed pending Dash transaction')
    }
    return Object.freeze({
      ...parsePendingTransferBase(record, SCHEMA_VERSION, 'Dash'),
      phase: 'signed',
      rawTransactionHex: record.rawTransactionHex,
      transactionHash: record.transactionHash,
      signedAt: readTimestamp(record.signedAt, 'Dash signing time')
    })
  }
  throw new Error('Invalid pending Dash transfer phase')
}

export interface DashPendingTransferStore {
  readonly get: (transactionId: TransactionId) => Promise<PendingDashTransfer | null>
  readonly getReviewGraph: (transactionId: TransactionId) => Promise<TransactionGraph | null>
  readonly list: () => Promise<readonly PendingDashTransfer[]>
  readonly clear: () => Promise<number>
  readonly put: (record: PendingDashTransfer, reviewGraph?: TransactionGraph) => Promise<void>
  readonly delete: (transactionId: TransactionId) => Promise<void>
  readonly deleteByAccountScope: (scope: TransactionAccountScope) => Promise<void>
}

export class ChromeSessionDashPendingTransferStore
  extends ChromeSessionPendingTransactionStore<PendingDashTransfer>
  implements DashPendingTransferStore
{
  constructor(storage: SessionStorageArea = chrome.storage.session) {
    super({
      storage,
      recordKeyPrefix: STORAGE_KEY_PREFIX,
      reviewGraphKeyPrefix: REVIEW_GRAPH_STORAGE_KEY_PREFIX,
      parseRecord: parsePendingDashTransfer,
      label: 'Dash',
      maximumRecords: MAX_PENDING_TRANSFERS
    })
  }

  async deleteByAccountScope(scope: TransactionAccountScope): Promise<void> {
    for (const record of await this.list()) {
      if (
        record.scope.keyDomainId === scope.keyDomainId &&
        record.scope.accountId === scope.accountId
      ) {
        await this.delete(record.transactionId)
      }
    }
  }
}
