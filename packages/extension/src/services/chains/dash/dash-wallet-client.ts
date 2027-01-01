import type { TransferIntent } from '@/core/chains/contracts/transaction'
import {
  DASH_WALLET_RUNTIME_ERROR_CODES,
  createDashWalletRuntimeError,
  type DashWalletRuntimeErrorCode
} from '@/core/chains/dash'
import { parseDashAddress } from '@/core/chains/dash/address'
import { parseAssetId, parseChainId } from '@/core/chains/registry'
import { parseSigningSummary, type DashPsbtSummary } from '@/core/keyring/domain'
import {
  parseTransactionGraph,
  type NearIntentsTransactionBinding,
  type TransactionGraph,
  type TransactionId
} from '@/core/transactions/domain'
import type { OnchainTransferActivity } from '@/services/activity/onchain-transfer-activity'
import {
  createWalletRuntimeClient,
  parseSigningExpiry,
  sendWalletRuntimeMessage,
  type TransferSubmission,
  type WalletRuntimeMessenger
} from '../wallet-runtime-client'

export interface DashTransferReview {
  readonly graph: TransactionGraph
  readonly review: {
    readonly chainId: string
    readonly operation: 'transaction'
    readonly summary: DashPsbtSummary
    readonly payloadFingerprint: {
      readonly algorithm: 'sha256'
      readonly digestHex: string
    }
    readonly expiresAt: number
  }
}

export type DashWalletClientErrorCode = DashWalletRuntimeErrorCode | 'invalid-response'

export class DashWalletClientError extends Error {
  readonly code: DashWalletClientErrorCode

  constructor(code: DashWalletClientErrorCode, message: string) {
    super(message)
    this.name = 'DashWalletClientError'
    this.code = code
  }
}

export interface DashTransferPrepareOptions {
  readonly maximum?: boolean
  readonly nearIntentsBinding?: NearIntentsTransactionBinding
}

export interface DashWalletClient {
  readonly prepareTransfer: (
    intent: TransferIntent,
    options?: DashTransferPrepareOptions
  ) => Promise<DashTransferReview>
  readonly getPendingTransfer: (transactionId: TransactionId) => Promise<DashTransferReview | null>
  readonly approveTransfer: (
    transactionId: TransactionId,
    payloadFingerprint: string
  ) => Promise<TransferSubmission>
  readonly rejectTransfer: (transactionId: TransactionId) => Promise<TransactionGraph>
  readonly resumeTransfer: (transactionId: TransactionId) => Promise<TransferSubmission>
  readonly getTransferActivity: (graph: TransactionGraph) => Promise<OnchainTransferActivity | null>
}

const MAXIMUM_DUFFS = 2_100_000_000_000_000n
const {
  readRecord,
  assertExactKeys,
  parseClientInput,
  parseReviewFingerprint,
  parseSubmission,
  bindMessenger
} = createWalletRuntimeClient('dash', DashWalletClientError, {
  codes: DASH_WALLET_RUNTIME_ERROR_CODES,
  create: createDashWalletRuntimeError
})

function parseIntent(value: TransferIntent): TransferIntent {
  const record = readRecord(value, 'Dash transfer intent')
  assertExactKeys(record, ['assetId', 'recipient', 'amountRaw'], 'Dash transfer intent')
  if (
    typeof record.assetId !== 'string' ||
    typeof record.amountRaw !== 'string' ||
    !/^[1-9][0-9]*$/.test(record.amountRaw) ||
    BigInt(record.amountRaw) > MAXIMUM_DUFFS
  ) {
    throw new Error('Invalid Dash transfer intent')
  }
  const asset = parseAssetId(record.assetId)
  const chain = parseChainId(asset.chainId)
  if (asset.namespace !== 'slip44' || asset.reference !== '5') {
    throw new Error('Invalid Dash transfer asset')
  }
  return Object.freeze({
    assetId: record.assetId,
    recipient: parseDashAddress(String(record.recipient), chain.id).address,
    amountRaw: record.amountRaw
  })
}

function parseReview(
  value: unknown,
  expectedTransactionId?: TransactionId,
  expectedIntent?: TransferIntent
): DashTransferReview {
  const record = readRecord(value, 'Dash transfer review')
  assertExactKeys(record, ['graph', 'review'], 'Dash transfer review')
  const graph = parseTransactionGraph(record.graph)
  if (graph.root.status !== 'prepared' || graph.root.kind !== 'transfer') {
    throw new Error('Dash transfer review requires a prepared transfer')
  }
  if (expectedTransactionId !== undefined && graph.root.id !== expectedTransactionId) {
    throw new Error('Dash transaction response does not match the request')
  }
  const review = readRecord(record.review, 'Dash signing review')
  assertExactKeys(
    review,
    ['chainId', 'operation', 'summary', 'payloadFingerprint', 'expiresAt'],
    'Dash signing review'
  )
  if (typeof review.chainId !== 'string' || review.operation !== 'transaction') {
    throw new Error('Invalid Dash signing context')
  }
  const chain = parseChainId(review.chainId)
  const payloadFingerprint = parseReviewFingerprint(review.payloadFingerprint)
  const summary = parseSigningSummary(review.summary, {
    family: 'dash',
    chainId: chain.id,
    operation: 'transaction'
  })
  if (summary.schema !== 'dash.psbt.v1') throw new Error('Invalid Dash review summary')
  if (
    expectedIntent &&
    (graph.root.intent?.primaryAmount?.assetId !== expectedIntent.assetId ||
      graph.root.intent.recipient?.address !== expectedIntent.recipient)
  ) {
    throw new Error('Dash transfer response does not match the requested intent')
  }
  return Object.freeze({
    graph,
    review: Object.freeze({
      chainId: chain.id,
      operation: 'transaction' as const,
      summary,
      payloadFingerprint,
      expiresAt: parseSigningExpiry(review.expiresAt, 'Dash')
    })
  })
}

export function createDashWalletClient(sendMessage: WalletRuntimeMessenger): DashWalletClient {
  const { send, prepareType, getTransferActivity, bindTransfer } = bindMessenger(sendMessage, {
    type: 'GET_ACTIVITY',
    errors: 'activity'
  })
  return Object.freeze({
    prepareTransfer: async (intentValue: TransferIntent, options?: DashTransferPrepareOptions) => {
      const intent = parseClientInput(() => parseIntent(intentValue))
      return send(
        {
          type: prepareType,
          intent,
          ...(options?.nearIntentsBinding === undefined
            ? {}
            : { nearIntentsBinding: options.nearIntentsBinding }),
          ...(options?.maximum === true ? { maximum: true } : {})
        },
        value => parseReview(value, undefined, options?.maximum === true ? undefined : intent)
      )
    },
    ...bindTransfer(parseReview, parseSubmission),
    getTransferActivity
  })
}

export const dashWalletClient = createDashWalletClient(sendWalletRuntimeMessage)
