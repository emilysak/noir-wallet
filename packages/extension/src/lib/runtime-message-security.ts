import { transferMessages } from '@/core/chains/transfer-messages'
import {
  ADAPTER_FAMILIES,
  type AdapterFamily,
  CHAIN_FAMILY_POLICY,
  fastRecheckMode,
  privateKeyAdapterFamily
} from '@/config/multichain-feature-flags'
import { parseEvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { EVM_DAPP_RUNTIME_METHODS } from '@/core/dapp/eip1193'
import { parseDAppExecutionModeScope } from '@/core/dapp/dapp-execution-mode'
import { isDappPageUrl } from '@/core/dapp/site-scope'
import { BITCOIN_DAPP_RUNTIME_METHODS } from '@/core/dapp/bitcoin-provider'
import { parseGlobalUnlockEpoch } from '@/core/keyring/protocol/session'
import {
  NEAR_DAPP_RUNTIME_METHODS,
  SOLANA_DAPP_RUNTIME_METHODS
} from '@/core/dapp/native-transfer-provider'
import { CAIP25_RUNTIME_METHODS } from '@/core/dapp/caip25'
import { WORKBENCH_RUNTIME_METHODS } from '@/core/dapp/workbench'
import { SHIELD_DAPP_RUNTIME_METHODS } from '@/core/dapp/shield-provider'
import {
  isProviderEvent,
  type NoirRuntimeEventMessage,
  type ProviderChain
} from '@/core/dapp/provider-events'
import {
  RHEA_SWAP_CHAIN_CATALOG,
  parseOmniAccountAction,
  parseRheaSwapQuoteRequest
} from '@/core/swap/rhea-swap-request'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import { PRIVATE_KEY_IMPORT_MAX_CHARACTERS } from '@/core/keyring/application/private-key-import-detection'
import { isTransportRouteGroup } from '@/core/transport/protocol'
import { transportProvider } from '@/config/private-transport'
import {
  isTransportFailedDestination,
  isTransportTunnelStatusTime
} from '@/core/transport/tunnel-status'
import { parseRheaSwapTransactionBinding } from '@/core/transactions/domain'
import { isDiagnosticContextId } from './logger'
import type { ZcashTransactionContext } from '@/core/worker/types'
import { isBonsaiNativeZecIntentsSwap } from '@/core/transactions/native-zec-intents-swap'
import { parseSelectedNetworkFamilies } from '@/core/wallet/account-network-selection'
import { isSoftwareAccountIndex, SOFTWARE_ACCOUNT_PREVIEW_LIMIT } from '@/core/wallet/account-index'
import { isSoftwareAccountPathFamily } from '@/core/wallet/software-account-path'
import { isBalanceChannel } from '@/core/portfolio/balance-channel'
import {
  hasTransparentIncludingUnifiedEncoding,
  isFundingSource,
  isSupportedTransferFundingSource
} from '@/core/zcash/address'

import {
  getOwnExtensionSenderContext,
  getOwnExtensionSenderUrl,
  parseSenderUrl,
  type OwnExtensionSenderContext,
  type RuntimeMessageSenderLike
} from './runtime-sender'

export const ZCASH_DAPP_RUNTIME_METHODS = Object.freeze([
  'zcash_getAccounts',
  'zcash_requestAccounts',
  'zcash_getBalance',
  'zcash_getMaxTransfer',
  'zcash_getPublicKey',
  'zcash_getAddresses',
  'zcash_sendTransaction',
  'zcash_signMessage',
  'zcash_signBonsaiMessage',
  'zcash_exportViewingKey',
  'zcash_shieldFunds',
  'zcash_shieldBonsaiFunds',
  'zcash_switchNetwork',
  'zcash_checkLendingMcaAccount',
  'zcash_disconnect'
] as const)

const METHODS_BY_PROVIDER = {
  zcash: ZCASH_DAPP_RUNTIME_METHODS,
  evm: EVM_DAPP_RUNTIME_METHODS,
  bitcoin: BITCOIN_DAPP_RUNTIME_METHODS,
  solana: SOLANA_DAPP_RUNTIME_METHODS,
  near: NEAR_DAPP_RUNTIME_METHODS,
  multichain: [...CAIP25_RUNTIME_METHODS, ...WORKBENCH_RUNTIME_METHODS],
  shield: SHIELD_DAPP_RUNTIME_METHODS
} satisfies Record<ProviderChain, readonly string[]>

export const DAPP_RUNTIME_METHODS = Object.freeze(Object.values(METHODS_BY_PROVIDER).flat())

export type DAppRuntimeMethod = (typeof DAPP_RUNTIME_METHODS)[number]
export type { NoirRuntimeEventMessage }

export interface DAppRuntimeRequestMessage {
  readonly type: 'DAPP_REQUEST'
  readonly requestId: string
  readonly chainId: ProviderChain
  readonly siteMetadata?: {
    readonly faviconUrl: string
  }
  readonly request: {
    readonly method: DAppRuntimeMethod
    readonly params?: readonly unknown[] | Readonly<Record<string, unknown>>
  }
}

export interface WorkerRpcRuntimeMessage {
  readonly type: 'WORKER_RPC'
  readonly method: string
  readonly payload: Readonly<Record<string, unknown>>
}

export interface KeyringWorkerRpcRuntimeMessage {
  readonly type: 'KEYRING_WORKER_RPC'
  readonly method: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly transactionContext?: ZcashTransactionContext
}

export interface DAppApprovalResultMessage {
  readonly type: 'DAPP_APPROVAL_RESULT'
  readonly requestId: string
  readonly success: boolean
  readonly marginalFeeZats?: number
  readonly feeQuoteId?: string
  readonly feeTier?: 'standard' | 'fast'
  readonly feeZats?: number
  readonly selectedIds?: readonly string[]
  readonly selectedScopes?: Readonly<Record<string, readonly string[]>>
  readonly transferPrivacyRevision?: number
  readonly inlineSigning?: true
}

export type HardwareSignResultMessage =
  | {
      readonly type: 'HW_SIGN_RESULT'
      readonly requestId: string
      readonly success: true
      readonly txHash: string
    }
  | {
      readonly type: 'HW_SIGN_RESULT'
      readonly requestId: string
      readonly success: false
      readonly error?: string
    }

type CopyLimits = {
  readonly maxDepth: number
  readonly maxNodes: number
  readonly maxStringBytes: number
}

type CopyState = {
  nodes: number
  stringBytes: number
}

type RuntimeFieldValidator = (value: unknown) => boolean

type RuntimeMessageSchema = {
  readonly required?: Readonly<Record<string, RuntimeFieldValidator>>
  readonly optional?: Readonly<Record<string, RuntimeFieldValidator>>
}

const DAPP_LIMITS: CopyLimits = {
  maxDepth: 16,
  maxNodes: 4_096,
  maxStringBytes: 256 * 1024
}

const WORKER_LIMITS: CopyLimits = {
  maxDepth: 32,
  maxNodes: 100_000,
  maxStringBytes: 8 * 1024 * 1024
}

const isBoolean: RuntimeFieldValidator = value => typeof value === 'boolean'
const isFiniteNumber: RuntimeFieldValidator = value =>
  typeof value === 'number' && Number.isFinite(value)
const isShortString: RuntimeFieldValidator = value =>
  typeof value === 'string' && value.length > 0 && value.length <= 4_096
const isRemovalId: RuntimeFieldValidator = value =>
  typeof value === 'string' && value.length > 0 && value.length <= 512 && value.trim() === value
const isRemovalAccountIds: RuntimeFieldValidator = value => {
  if (!Array.isArray(value) || !value.length) return false
  const ids = new Set<string>()
  for (const id of value) {
    if (!isRemovalId(id) || ids.has(id)) return false
    ids.add(id)
  }
  return true
}
const isWalletBackupVerification: RuntimeFieldValidator = value => {
  if (!isRuntimeRecord(value) || !hasExactRuntimeKeys(value, ['wordIndices', 'words'])) return false
  const { wordIndices, words } = value
  return (
    Array.isArray(wordIndices) &&
    wordIndices.length === 2 &&
    wordIndices.every(index => Number.isInteger(index) && index >= 0 && index < 24) &&
    wordIndices[0] !== wordIndices[1] &&
    Array.isArray(words) &&
    words.length === 2 &&
    words.every(word => typeof word === 'string' && word.length > 0 && word.length <= 64)
  )
}
const isEvmAddress: RuntimeFieldValidator = value =>
  typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value)
const isNativeZecIntentsQuoteId: RuntimeFieldValidator = value =>
  typeof value === 'string' && /^[a-zA-Z0-9:_-]{1,160}$/.test(value)
const isNativeZecIntentsSwapRequest: RuntimeFieldValidator = value => {
  if (!isRuntimeRecord(value)) return false
  const fields = [
    'network',
    'walletId',
    'accountId',
    'amountZats',
    'destination',
    'refundAddress',
    'slippageBps',
    ...(value.recipientType === undefined ? [] : ['recipientType']),
    ...(value.userAction === undefined ? [] : ['userAction']),
    ...(value.fundingSource === undefined ? [] : ['fundingSource']),
    ...(value.fundingSource === 'bonsai' ? ['sourceAddress'] : []),
    ...(value.requestId === undefined ? [] : ['requestId'])
  ]
  if (!hasExactRuntimeKeys(value, fields) || !isRuntimeRecord(value.destination)) return false
  const destination = value.destination
  return (
    value.network === 'mainnet' &&
    isNativeZecIntentsQuoteId(value.walletId) &&
    isNativeZecIntentsQuoteId(value.accountId) &&
    typeof value.amountZats === 'string' &&
    /^[1-9][0-9]{0,77}$/.test(value.amountZats) &&
    (value.userAction === undefined ||
      (value.recipientType === 'CONFIDENTIAL_INTENTS' && value.userAction === 'swap')) &&
    hasExactRuntimeKeys(destination, [
      'chainId',
      'assetId',
      'protocolAssetId',
      ...(value.recipientType === 'CONFIDENTIAL_INTENTS' ? [] : ['recipient'])
    ]) &&
    [destination.chainId, destination.assetId, destination.protocolAssetId].every(
      field => typeof field === 'string' && field.length > 0 && field.length <= 256
    ) &&
    (value.recipientType === 'CONFIDENTIAL_INTENTS'
      ? destination.recipient === undefined &&
        (isSupportedTransferFundingSource(value.fundingSource) ||
          (value.fundingSource === 'bonsai' &&
            value.userAction === 'swap' &&
            typeof value.sourceAddress === 'string' &&
            value.sourceAddress === value.refundAddress &&
            hasTransparentIncludingUnifiedEncoding(value.sourceAddress, value.network)))
      : (value.recipientType === undefined || value.recipientType === 'DESTINATION_CHAIN') &&
        (value.fundingSource === undefined || value.fundingSource === 'shielded') &&
        typeof destination.recipient === 'string' &&
        destination.recipient.length > 0 &&
        destination.recipient.length <= 1024) &&
    typeof value.refundAddress === 'string' &&
    value.refundAddress.length > 0 &&
    value.refundAddress.length <= 512 &&
    typeof value.slippageBps === 'number' &&
    Number.isSafeInteger(value.slippageBps) &&
    value.slippageBps >= 0 &&
    value.slippageBps <= 10_000 &&
    (value.requestId === undefined || isNativeZecIntentsQuoteId(value.requestId))
  )
}
const isEvmWeiFeeCap: RuntimeFieldValidator = value =>
  typeof value === 'string' &&
  /^(?:0|[1-9][0-9]{0,77})$/.test(value) &&
  BigInt(value) <= (1n << 256n) - 1n
const isEvmChainId: RuntimeFieldValidator = value =>
  typeof value === 'string' && /^eip155:(0|[1-9][0-9]{0,19})$/.test(value)
const isBoundedString: RuntimeFieldValidator = value =>
  typeof value === 'string' && value.length <= 4_096
const isLegacyPasswordString: RuntimeFieldValidator = value =>
  typeof value === 'string' &&
  value.length > 0 &&
  new TextEncoder().encode(value).byteLength <= 1024 * 1024
const isNullableShortString: RuntimeFieldValidator = value => value === null || isShortString(value)
const isRecord: RuntimeFieldValidator = value => isRuntimeRecord(value)
const isArray: RuntimeFieldValidator = value => Array.isArray(value)
const isSelectedNetworkFamilies: RuntimeFieldValidator = value => {
  try {
    parseSelectedNetworkFamilies(value)
    return true
  } catch {
    return false
  }
}
const isChainIdArray: RuntimeFieldValidator = value =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= 64 &&
  value.every(
    chainId => typeof chainId === 'string' && /^[a-z0-9-]{3,16}:[A-Za-z0-9._-]{1,64}$/.test(chainId)
  ) &&
  new Set(value).size === value.length
const isPortfolioAction: RuntimeFieldValidator = value => value === 'read' || value === 'refresh'
const rheaSwapTokenListChainIds = new Set(
  RHEA_SWAP_CHAIN_CATALOG.map(chain => chain.tokenListChainId)
)
const isRheaSwapDirection: RuntimeFieldValidator = value =>
  value === 'from' || value === 'cross-chain-to'
const isRheaSwapTokenListChainIdArray: RuntimeFieldValidator = value =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= RHEA_SWAP_CHAIN_CATALOG.length &&
  value.every(
    chainId => Number.isSafeInteger(chainId) && rheaSwapTokenListChainIds.has(chainId as number)
  ) &&
  new Set(value).size === value.length
const isRheaSwapQuoteRequest: RuntimeFieldValidator = value => {
  try {
    parseRheaSwapQuoteRequest(value)
    return true
  } catch {
    return false
  }
}
const isRheaSwapQuoteHandle: RuntimeFieldValidator = value =>
  typeof value === 'string' && /^rhea-quote:[0-9A-Za-z:_-]{1,128}$/.test(value)
const isNearWrapExchangeId: RuntimeFieldValidator = value =>
  typeof value === 'string' && /^near-wrap:[0-9A-Za-z:_-]{1,120}$/.test(value)
const isNearWrapExchangeKind: RuntimeFieldValidator = value =>
  value === 'direct-wrap' || value === 'direct-unwrap'
const isNearWrapAmount: RuntimeFieldValidator = value =>
  typeof value === 'string' && /^[1-9][0-9]{0,38}$/.test(value)
const isNearRuntimeAccountId: RuntimeFieldValidator = value => {
  try {
    parseNearAccountId(value)
    return true
  } catch {
    return false
  }
}
const isRheaSwapRouteIndex: RuntimeFieldValidator = value =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 12
const isRheaSwapSourceHash: RuntimeFieldValidator = value =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  value.trim() === value &&
  !/[\u0000-\u001f\u007f-\u009f]/.test(value)
const isRheaSwapBinding: RuntimeFieldValidator = value => {
  try {
    parseRheaSwapTransactionBinding(value)
    return true
  } catch {
    return false
  }
}
const isNetworkFeeTier: RuntimeFieldValidator = value =>
  value === 'low' || value === 'standard' || value === 'fast'
const isEvmFeeSelection: RuntimeFieldValidator = value => {
  if (!isRuntimeRecord(value)) return false
  try {
    parseEvmFeeSelection(value)
    return true
  } catch {
    return false
  }
}
const isAssetMarketHistoryRange: RuntimeFieldValidator = value =>
  value === '1d' ||
  value === '1w' ||
  value === '1m' ||
  value === '3m' ||
  value === '1y' ||
  value === 'all'
const isNetworkMode: RuntimeFieldValidator = value => value === 'mainnet' || value === 'testnet'
const isDAppExecutionMode: RuntimeFieldValidator = value => value === 'main' || value === 'private'
const isDAppExecutionModeScope: RuntimeFieldValidator = value => {
  try {
    parseDAppExecutionModeScope(value)
    return true
  } catch {
    return false
  }
}
const isPayloadFingerprint: RuntimeFieldValidator = value =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const isCanonicalBitcoinPsbtBase64: RuntimeFieldValidator = value =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 2 * 1024 * 1024 &&
  value.length % 4 === 0 &&
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
const isCanonicalKeystoneEvmSignatureBase64: RuntimeFieldValidator = value =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 * 1024 &&
  value.length % 4 === 0 &&
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
const isCanonicalHardwarePcztBase64: RuntimeFieldValidator = value =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 3 * 1024 * 1024 &&
  value.length % 4 === 0 &&
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
const isMnemonicWordCount: RuntimeFieldValidator = value => value === 12 || value === 24
const isNearImportAccountSelection: RuntimeFieldValidator = value =>
  value === 'implicit' || value === 'named' || value === 'bound-implicit'
const isNearChoiceSource: RuntimeFieldValidator = value =>
  value === 'enable' || value === 'add-account'
const isNearChoiceSelection: RuntimeFieldValidator = value =>
  value === 'implicit' ||
  value === 'named' ||
  value === 'bound-implicit' ||
  value === 'create-named'
const isDerivationIndex: RuntimeFieldValidator = value =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < 2 ** 31
const isSelectableAccountIndex: RuntimeFieldValidator = value => isSoftwareAccountIndex(value)
const isSoftwareAccountIndexList: RuntimeFieldValidator = value =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= SOFTWARE_ACCOUNT_PREVIEW_LIMIT &&
  value.every(isSoftwareAccountIndex)
const isSoftwareAccountFamily: RuntimeFieldValidator = value => isSoftwareAccountPathFamily(value)
const isSoftwareWalletProvisioningMode: RuntimeFieldValidator = value =>
  value === 'create' || value === 'import'
const isMnemonicPhrase: RuntimeFieldValidator = value =>
  typeof value === 'string' && value.length > 0 && new TextEncoder().encode(value).byteLength <= 512
const isPrivateKey: RuntimeFieldValidator = value =>
  typeof value === 'string' && value.length > 0 && value.length <= PRIVATE_KEY_IMPORT_MAX_CHARACTERS
const isNearAccessKeyScheme: RuntimeFieldValidator = value =>
  value === 'ed25519' || value === 'ml-dsa-65'
const isNearChainOpenKind: RuntimeFieldValidator = value =>
  value === 'named' || value === 'implicit'
const isNearAccessKeySource: RuntimeFieldValidator = value =>
  value === 'wallet-seed' || value === 'draft'
const isNearAccessKeyAnswers: RuntimeFieldValidator = value =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every(answer => typeof answer === 'string' && answer.length > 0 && answer.length <= 64)
const isNearAccessKeyIndexes: RuntimeFieldValidator = value =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every(index => Number.isInteger(index) && index >= 0 && index <= 23) &&
  value[0] !== value[1]
const isPrivateKeyChainFamily: RuntimeFieldValidator = value =>
  privateKeyAdapterFamily(value) !== undefined
const isBitcoinAddressType: RuntimeFieldValidator = value =>
  value === 'p2pkh' || value === 'p2sh-p2wpkh' || value === 'p2wpkh' || value === 'p2tr'
const isNonNegativeSafeInteger: RuntimeFieldValidator = value =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isBirthdayHeight = isNonNegativeSafeInteger
const isPositiveBirthdayHeight: RuntimeFieldValidator = value =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const isPositiveSafeInteger: RuntimeFieldValidator = value =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const isAccountReadyTimeout: RuntimeFieldValidator = value =>
  isPositiveSafeInteger(value) && (value as number) <= 60_000
const isLogLevel: RuntimeFieldValidator = value =>
  value === 'log' || value === 'info' || value === 'warn' || value === 'error'
const isForwardWalletLogPayload: RuntimeFieldValidator = value =>
  isRuntimeRecord(value) &&
  hasExactRuntimeKeys(value, ['level', 'walletId', 'message']) &&
  isLogLevel(value.level) &&
  isShortString(value.walletId) &&
  isShortString(value.message)
const isDiagnosticLogDraft: RuntimeFieldValidator = value =>
  isRuntimeRecord(value) &&
  hasExactRuntimeKeys(value, [
    'source',
    'level',
    'message',
    'timestamp',
    'sequence',
    ...(Object.prototype.hasOwnProperty.call(value, 'contextId') ? ['contextId'] : [])
  ]) &&
  (value.contextId === undefined || isDiagnosticContextId(value.contextId)) &&
  (value.source === 'background' ||
    value.source === 'popup' ||
    value.source === 'offscreen' ||
    value.source === 'worker') &&
  (value.level === 'debug' ||
    value.level === 'info' ||
    value.level === 'warn' ||
    value.level === 'error') &&
  isShortString(value.message) &&
  isFiniteNumber(value.timestamp) &&
  Number.isSafeInteger(value.sequence) &&
  (value.sequence as number) >= 0

function zcashTransferQuoteSchema(message: Record<string, unknown>): RuntimeMessageSchema {
  const required: Record<string, RuntimeFieldValidator> = {
    to: isShortString,
    fundingSource: isFundingSource
  }
  if (message.type === 'ESTIMATE_ZCASH_TRANSFER_FEE') required.amount = isShortString
  if (message.fundingSource === 'bonsai') {
    return {
      required: { ...required, sourceAddress: isShortString },
      optional: { debugRequestId: isShortString }
    }
  }
  return {
    required: { ...required, marginalFeeZats: isPositiveSafeInteger },
    optional: {
      memo: isBoundedString,
      debugRequestId: isShortString,
      feeQuoteId: isShortString,
      sourceAddress: isShortString,
      intent: value => value === 'payment' || value === 'migration'
    }
  }
}

const isNu8PaymentReview = (value: unknown): value is Record<string, unknown> =>
  isRuntimeRecord(value) &&
  hasExactRuntimeKeys(value, ['intent', 'sourceAddress', 'feeZats', 'quoteId', 'max']) &&
  (value.intent === 'payment' || value.intent === 'migration') &&
  isShortString(value.sourceAddress) &&
  typeof value.feeZats === 'string' &&
  /^[1-9]\d{0,19}$/.test(value.feeZats) &&
  typeof value.quoteId === 'string' &&
  /^[a-z0-9-]{1,128}$/i.test(value.quoteId) &&
  isBoolean(value.max)

function backgroundZcashTxSchema(message: Record<string, unknown>): RuntimeMessageSchema {
  const required = {
    action: isShortString,
    walletId: isShortString,
    accountId: isShortString,
    accountKey: isShortString,
    transactionId: isShortString
  }
  const optional = {
    marginalFeeZats: isFiniteNumber,
    feeQuoteId: isShortString,
    feeTier: (value: unknown) => value === 'standard' || value === 'fast'
  }
  if (message.nu8 !== undefined) {
    return {
      required: {
        ...required,
        action: value => value === 'send',
        txType: value =>
          value === 'send' ||
          (value === 'swap' &&
            isRuntimeRecord(message.sendParams) &&
            isRuntimeRecord(message.nu8) &&
            message.nu8.intent === 'payment' &&
            message.nu8.max === false &&
            (message.sendParams.fundingSource === 'bonsai'
              ? message.marginalFeeZats === undefined && message.feeQuoteId === undefined
              : isPositiveSafeInteger(message.marginalFeeZats) &&
                isShortString(message.feeQuoteId))),
        nu8: isNu8PaymentReview,
        sendParams: value =>
          isRuntimeRecord(value) &&
          hasExactRuntimeKeys(value, ['to', 'amount', 'fundingSource']) &&
          isShortString(value.to) &&
          isShortString(value.amount) &&
          isFundingSource(value.fundingSource)
      },
      optional
    }
  }
  return {
    required,
    optional: {
      ...optional,
      txType: isShortString,
      sendParams: value => isRuntimeRecord(value) && value.fundingSource !== 'bonsai',
      monitorParams: isRecord
    }
  }
}

const transferPrepareOptions: Partial<Record<AdapterFamily, RuntimeMessageSchema['optional']>> = {
  evm: {
    nearIntentsBinding: isRecord,
    rheaSwapBinding: isRecord,
    feeTier: isNetworkFeeTier,
    feeSelection: isEvmFeeSelection,
    executionMode: value => value === 'main' || value === 'private',
    debugRequestId: isShortString
  },
  solana: { nearIntentsBinding: isRecord },
  near: { nearIntentsBinding: isRecord, stationPaysGas: isBoolean },
  bitcoin: {
    nearIntentsBinding: isRecord,
    rheaSwapBinding: isRecord,
    feeTier: isNetworkFeeTier,
    bitcoinAddressType: isBitcoinAddressType
  },
  dash: { nearIntentsBinding: isRecord, maximum: isBoolean }
}

const transferSchemas: Record<string, RuntimeMessageSchema> = {}
for (const family of ADAPTER_FAMILIES) {
  if (!CHAIN_FAMILY_POLICY[family].multichainSend) continue
  const messages = transferMessages(family)
  for (const type of Object.values(messages)) {
    if (transferSchemas[type]) throw new Error('Duplicate transfer message type')
    if (type === messages.prepare) {
      transferSchemas[type] = {
        required: { intent: isRecord },
        optional: transferPrepareOptions[family]
      }
      continue
    }
    transferSchemas[type] = {
      required:
        type === messages.approve
          ? { transactionId: isShortString, payloadFingerprint: isPayloadFingerprint }
          : { transactionId: isShortString }
    }
  }
}

const TRUSTED_RUNTIME_SCHEMAS: Readonly<
  Record<
    string,
    RuntimeMessageSchema | ((message: Record<string, unknown>) => RuntimeMessageSchema)
  >
> = Object.freeze({
  ...transferSchemas,
  PORTFOLIO_UPDATED: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      network: isNetworkMode,
      channel: isBalanceChannel,
      epoch: value => isFiniteNumber(value) && Number(value) >= 0,
      revision: isPositiveSafeInteger
    }
  },
  WORKER_LOG: {
    required: { level: isLogLevel, message: isShortString },
    optional: { walletId: isShortString, rpcUrl: isShortString }
  },
  FORWARD_WALLET_LOG: { required: { payload: isForwardWalletLogPayload } },
  APPEND_DIAGNOSTIC_LOG: {
    required: { entry: isDiagnosticLogDraft },
    optional: { walletId: isShortString, accountId: isShortString }
  },
  EXPORT_DIAGNOSTIC_LOGS: {},
  WALLET_UNLOCK: { required: { password: isLegacyPasswordString } },
  CHANGE_WALLET_PASSWORD: {
    required: { currentPassword: isLegacyPasswordString, newPassword: isShortString }
  },
  GET_CONNECTED_DAPPS: {},
  GET_CURRENT_TAB_DAPP: {},
  GET_CURRENT_DAPP_EVM_NETWORKS: {},
  SET_CURRENT_DAPP_EVM_NETWORK: {
    required: {
      chainId: value => typeof value === 'string' && /^eip155:[1-9][0-9]*$/.test(value),
      selectionContext: value =>
        isRuntimeRecord(value) &&
        hasExactRuntimeKeys(value, [
          'origin',
          'walletId',
          'accountId',
          'networkMode',
          'activeChainId',
          'authorizationRevision',
          'authorizationSnapshot',
          'unlockEpoch',
          'runtimeKey'
        ]) &&
        isShortString(value.origin) &&
        isShortString(value.walletId) &&
        isShortString(value.accountId) &&
        (value.networkMode === 'mainnet' || value.networkMode === 'testnet') &&
        typeof value.activeChainId === 'string' &&
        /^eip155:[1-9][0-9]*$/.test(value.activeChainId) &&
        Number.isSafeInteger(value.authorizationRevision) &&
        Number(value.authorizationRevision) >= 0 &&
        isBoundedString(value.authorizationSnapshot) &&
        isShortString(value.unlockEpoch) &&
        isShortString(value.runtimeKey)
    }
  },
  GET_DAPP_EXECUTION_MODE: {},
  GET_ACCOUNT_INCOGNITO_SETUP: { required: { scope: isDAppExecutionModeScope } },
  COMPLETE_ACCOUNT_INCOGNITO_SETUP: {
    required: { scope: isDAppExecutionModeScope, confirmPrivateSetup: value => value === true }
  },
  SET_DAPP_EXECUTION_MODE: {
    required: { mode: isDAppExecutionMode },
    optional: { confirmPrivateSetup: isBoolean, confirmAffectedOperations: isBoolean }
  },
  CONNECT_CURRENT_ACCOUNT_TO_DAPP: { required: { origin: isShortString } },
  DISCONNECT_DAPP: { required: { origin: isShortString } },
  GET_TASK_AUTHORIZATIONS: {},
  HAS_TASKS: {},
  REVOKE_TASK_AUTHORIZATION: {
    required: {
      accountKey: isShortString,
      taskSequence: value => Number.isSafeInteger(value) && Number(value) >= 0
    }
  },
  TASK_FUNDING_LIST: {},
  TASK_FUNDING_TICK: {},
  TASK_FUNDING_WALLETS: {},
  TASK_FUNDING_GET: { required: { loopId: isShortString } },
  TASK_FUNDING_CREATE_REVIEW: { required: { request: isRecord } },
  TASK_FUNDING_APPROVE: {
    required: { loopId: isShortString, reviewFingerprint: isPayloadFingerprint }
  },
  TASK_FUNDING_DISCARD: { required: { loopId: isShortString } },
  TASK_FUNDING_START_WORK: {
    required: {
      loopId: isShortString,
      shareBps: value => Number.isSafeInteger(value) && Number(value) >= 0
    }
  },
  TASK_FUNDING_END: { required: { loopId: isShortString } },
  TASK_FUNDING_CONTINUE: { required: { loopId: isShortString } },
  TASK_FUNDING_RETRY_LEG: {
    required: {
      loopId: isShortString,
      legIndex: value => Number.isSafeInteger(value) && Number(value) >= 0
    }
  },
  GENERATE_PRIMARY_WALLET_MNEMONIC: {
    required: { wordCount: isMnemonicWordCount, password: isLegacyPasswordString }
  },
  PROVISION_PRIMARY_SOFTWARE_WALLET: {
    required: {
      mode: isSoftwareWalletProvisioningMode,
      mnemonic: isMnemonicPhrase,
      password: isLegacyPasswordString,
      accountName: isShortString
    },
    optional: {
      birthdayHeight: isBirthdayHeight,
      selectedNetworkFamilies: isSelectedNetworkFamilies
    }
  },
  GENERATE_ADD_WALLET_MNEMONIC: { required: { wordCount: isMnemonicWordCount } },
  ADD_SOFTWARE_WALLET: {
    required: {
      mode: isSoftwareWalletProvisioningMode,
      mnemonic: isMnemonicPhrase,
      accountName: isShortString
    },
    optional: {
      birthdayHeight: isBirthdayHeight,
      selectedNetworkFamilies: isSelectedNetworkFamilies
    }
  },
  PREVIEW_SOFTWARE_WALLET_ADDRESSES: {
    required: { mnemonic: isMnemonicPhrase, selectedNetworkFamilies: isSelectedNetworkFamilies }
  },
  PREVIEW_PRIVATE_KEY_WALLET: {
    required: {
      privateKey: isPrivateKey,
      chainFamily: isPrivateKeyChainFamily
    }
  },
  IMPORT_PRIVATE_KEY_WALLET: {
    required: {
      privateKey: isPrivateKey,
      chainFamily: isPrivateKeyChainFamily,
      displayName: isShortString
    }
  },
  EXPORT_PRIVATE_KEY: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      chainId: isShortString,
      password: isLegacyPasswordString
    },
    optional: { bitcoinAddressType: isBitcoinAddressType }
  },
  EXPORT_ZCASH_VIEWING_KEY: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      password: isLegacyPasswordString
    }
  },
  RESYNC_ZCASH_WALLET: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      birthdayHeight: isPositiveBirthdayHeight
    }
  },
  GET_ZCASH_SEED_PHRASE: {
    required: { password: isLegacyPasswordString },
    optional: { walletId: isShortString }
  },
  GET_ZCASH_BLOCK_BY_TIME: { required: { timestamp: isFiniteNumber } },
  GET_ZCASH_BLOCK_TIME: { required: { height: isBirthdayHeight } },
  RECOVER_ZCASH_BIRTHDAY: { required: { mnemonic: isMnemonicPhrase } },
  RECOVER_ZCASH_ACCOUNT_BIRTHDAY: {
    required: { walletId: isShortString, derivationIndex: isSelectableAccountIndex }
  },
  GET_ZCASH_BIRTHDAY_BACKUP: { required: { walletId: isShortString, accountId: isShortString } },
  ACK_ZCASH_BIRTHDAY_BACKUP: { required: { walletId: isShortString, accountId: isShortString } },
  SET_ZCASH_BIRTHDAY_BACKUP: {
    required: { walletId: isShortString, accountId: isShortString, enabled: isBoolean }
  },
  RESOLVE_ZCASH_BIRTHDAY_HEIGHT: {
    required: { walletId: isShortString, accountId: isShortString }
  },
  GET_ZCASH_FEE_QUOTE: {},
  ESTIMATE_ZCASH_TRANSFER_FEE: zcashTransferQuoteSchema,
  ESTIMATE_ZCASH_MAX_TRANSFER: zcashTransferQuoteSchema,
  ESTIMATE_ZCASH_SHIELD_FEE: {
    required: { marginalFeeZats: isPositiveSafeInteger },
    optional: { feeQuoteId: isShortString }
  },
  WAIT_FOR_ZCASH_ACCOUNT_READY: { required: { timeoutMs: isAccountReadyTimeout } },
  ROTATE_ZCASH_SHIELDED_ADDRESS: {
    required: { walletId: isShortString, accountId: isShortString }
  },
  SET_ZCASH_SHIELDED_ADDRESS: {
    required: { walletId: isShortString, accountId: isShortString, shielded: isShortString }
  },
  PROVISION_KEYSTONE_HARDWARE: {
    required: { credential: isRecord, displayName: isShortString },
    optional: { password: isLegacyPasswordString, birthdayHeight: isBirthdayHeight }
  },
  PROVISION_LEDGER_HARDWARE: {
    required: { credential: isRecord, displayName: isShortString },
    optional: {
      password: isLegacyPasswordString,
      birthdayHeight: isBirthdayHeight,
      existingKeyDomainId: isShortString,
      anchorProof: isRecord
    }
  },
  GET_LEDGER_PROVISIONING_CREDENTIAL: { required: { walletId: isShortString } },
  GET_LEDGER_SIGNING_REQUEST: { required: { requestId: isShortString } },
  SUBMIT_LEDGER_SIGNING_RESPONSE: { required: { requestId: isShortString, response: isRecord } },
  CANCEL_LEDGER_SIGNING_REQUEST: { required: { requestId: isShortString } },
  GET_LEDGER_INCOGNITO_REQUEST: { required: { requestId: isShortString } },
  SUBMIT_LEDGER_INCOGNITO_RESPONSE: { required: { requestId: isShortString, response: isRecord } },
  CANCEL_LEDGER_INCOGNITO_REQUEST: { required: { requestId: isShortString } },
  OPEN_LEDGER_SIGNING_TAB: { required: { requestId: isShortString } },
  OPEN_LEDGER_INCOGNITO_TAB: { required: { requestId: isShortString } },
  REGISTER_LEDGER_WALLET_HOST: {},
  UNREGISTER_LEDGER_WALLET_HOST: {},
  GET_HARDWARE_TRANSFER_VENDOR: {
    required: {
      transactionId: isShortString,
      family: value => value === 'evm' || value === 'bitcoin'
    }
  },
  GET_WALLET_SESSION_STATE: {},
  CHECK_WALLET_AUTO_LOCK: {},
  REFRESH_ACTIVE_WALLET: {},
  GET_BACKGROUND_INITIALIZATION_STATE: {},
  GET_NETWORK_MODE: {},
  GET_ZERO_INDEXER_OPTIONS: { required: { network: isNetworkMode } },
  GET_ZERO_INDEXER_ENABLED: {},
  SET_ZERO_INDEXER_ENABLED: { required: { enabled: isBoolean } },
  GET_TRANSPORT_PRIVATE_BROADCAST_ENABLED: {},
  SET_TRANSPORT_PROVIDER: { required: { providerId: value => !!transportProvider(value) } },
  SET_TRANSPORT_PRIVATE_BROADCAST_ENABLED: { required: { enabled: isBoolean } },
  SET_TRANSPORT_ROUTE_GROUP: { required: { group: isTransportRouteGroup, enabled: isBoolean } },
  GET_TRANSPORT_PREWARM_ORIGINS: {},
  GET_TRANSPORT_SESSION: {
    required: { providerId: value => !!transportProvider(value), reset: isBoolean }
  },
  TRANSPORT_TUNNEL_STATUS: {
    required: {
      connectingSince: isTransportTunnelStatusTime,
      failedAt: isTransportTunnelStatusTime,
      failedDestination: isTransportFailedDestination
    }
  },
  GET_ZERO_INDEXER_NODE_STATUS: { optional: { refresh: isBoolean } },
  SELECT_ZERO_INDEXER_NODE: { required: { endpointId: isNullableShortString } },
  ADD_CUSTOM_ZERO_INDEXER_NODE: {
    required: { label: isBoundedString, url: isShortString }
  },
  REMOVE_CUSTOM_ZERO_INDEXER_NODE: { required: { endpointId: isShortString } },
  GET_EXTENSION_DISPLAY_MODE: {},
  SET_EXTENSION_DISPLAY_MODE: { required: { sidePanelMode: isBoolean } },
  SWITCH_NETWORK_MODE: { required: { networkMode: isNetworkMode } },
  CLEAR_EVM_ACTIVITY: {
    required: {
      networkMode: isNetworkMode,
      chainId: isEvmChainId,
      walletId: isShortString,
      accountId: isShortString
    }
  },
  GET_ACTIVITY: {
    optional: {
      action: isPortfolioAction,
      executionMode: value => value === 'all' || isDAppExecutionMode(value),
      chainIds: isChainIdArray,
      protocolProvider: value => value === 'Confidential Intents',
      historyPageCount: value =>
        typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 10
    }
  },
  GET_BITCOIN_ACTIVITY: { optional: { action: isPortfolioAction } },
  GET_BITCOIN_WALLET_IDENTITY: {},
  REFRESH_ASSET_PRICES: {
    required: { network: value => value === 'mainnet' || value === 'testnet' },
    optional: {
      assetId: isShortString,
      swapTokenDecimals: value =>
        typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255
    }
  },
  GET_TOKEN_CONTRACT_ICON: {
    required: {
      identity: value =>
        typeof value === 'string' && /^eip155:[1-9][0-9]*\/erc20:0x[0-9a-f]{40}$/.test(value)
    }
  },
  GET_RHEA_SWAP_TOKENS: {
    required: {
      direction: isRheaSwapDirection,
      tokenListChainIds: isRheaSwapTokenListChainIdArray
    },
    optional: { refresh: isBoolean }
  },
  QUOTE_RHEA_SWAP: {
    required: { request: isRheaSwapQuoteRequest },
    optional: {
      purpose: (value: unknown) =>
        value === 'wallet-swap' ||
        value === 'public-cross-chain-send' ||
        value === 'confidential-funding' ||
        value === 'private-swap' ||
        value === 'private-transfer' ||
        value === 'private-cross-chain-send' ||
        value === 'private-cross-chain-withdraw' ||
        value === 'public-private-move' ||
        value === 'public-private-send',
      zcashFundingSource: isFundingSource
    }
  },
  SELECT_RHEA_SWAP_ROUTE: {
    required: { quoteHandle: isRheaSwapQuoteHandle, routeIndex: isRheaSwapRouteIndex }
  },
  PREPARE_RHEA_SWAP: { required: { quoteHandle: isRheaSwapQuoteHandle } },
  RESOLVE_RHEA_OMNI_ACCOUNT: {
    required: {
      quoteHandle: isRheaSwapQuoteHandle,
      action: value => {
        try {
          parseOmniAccountAction(value)
          return true
        } catch {
          return false
        }
      }
    }
  },
  CONFIRM_RHEA_OMNI_TRADE: {
    required: { quoteHandle: isRheaSwapQuoteHandle, payloadFingerprint: isPayloadFingerprint }
  },
  GET_RHEA_SWAP_EVM_PLAN: {
    required: { quoteHandle: isRheaSwapQuoteHandle },
    optional: {
      binding: isRheaSwapBinding,
      executionMode: value => value === 'main' || value === 'private'
    }
  },
  GET_RHEA_ORDER_AUTHORIZATION: { required: { transactionId: isShortString } },
  AUTHORIZE_RHEA_ORDER_STATUS: { required: { transactionId: isShortString } },
  GET_RHEA_SWAP_EVM_SIGNATURE_PLAN: { required: { quoteHandle: isRheaSwapQuoteHandle } },
  PREPARE_RHEA_SWAP_EXECUTION: (value): RuntimeMessageSchema =>
    'exchange' in value
      ? {
          required: {
            exchange: exchange =>
              isRuntimeRecord(exchange) &&
              hasExactRuntimeKeys(exchange, ['sender', 'kind', 'amountYocto']) &&
              isNearRuntimeAccountId(exchange.sender) &&
              isNearWrapExchangeKind(exchange.kind) &&
              isNearWrapAmount(exchange.amountYocto)
          }
        }
      : {
          required: { quoteHandle: isRheaSwapQuoteHandle, binding: isRheaSwapBinding },
          optional: {
            executionMode: mode => mode === 'main' || mode === 'private',
            stationPaysGas: isBoolean
          }
        },
  CONFIRM_RHEA_SWAP_EXECUTION: (value): RuntimeMessageSchema => ({
    required: {
      ...('exchangeId' in value
        ? { exchangeId: isNearWrapExchangeId }
        : { quoteHandle: isRheaSwapQuoteHandle }),
      payloadFingerprint: isPayloadFingerprint
    }
  }),
  CANCEL_RHEA_SWAP_EXECUTION: (value): RuntimeMessageSchema => ({
    required:
      'exchangeId' in value
        ? { exchangeId: isNearWrapExchangeId }
        : { quoteHandle: isRheaSwapQuoteHandle }
  }),
  READ_RHEA_SWAP_NEAR_NATIVE_HOLD: {
    required: { quoteHandle: isRheaSwapQuoteHandle, sender: isNearRuntimeAccountId }
  },
  READ_RHEA_SWAP_NEAR_NETWORK_FEE: {
    required: { quoteHandle: isRheaSwapQuoteHandle, sender: isNearRuntimeAccountId }
  },
  READ_NEAR_WRAP_EXCHANGE_SPENDABLE: {
    required: { sender: isNearRuntimeAccountId, kind: isNearWrapExchangeKind }
  },
  RECORD_RHEA_SWAP_SUBMISSION: {
    required: { quoteHandle: isRheaSwapQuoteHandle, sourceHash: isRheaSwapSourceHash }
  },
  REPORT_RHEA_SWAP_SUBMISSION: { required: { quoteHandle: isRheaSwapQuoteHandle } },
  START_RHEA_SWAP_MONITOR: { required: { transaction: isRecord } },
  DISCARD_RHEA_SWAP: { required: { quoteHandle: isRheaSwapQuoteHandle } },
  PREPARE_NATIVE_ZEC_INTENTS_SWAP: { required: { request: isNativeZecIntentsSwapRequest } },
  GET_NATIVE_ZEC_INTENTS_SWAP: { required: { quoteId: isNativeZecIntentsQuoteId } },
  GET_NATIVE_ZEC_INTENTS_SWAP_STATUS: { required: { quoteId: isNativeZecIntentsQuoteId } },
  CANCEL_NATIVE_ZEC_INTENTS_SWAP: { required: { quoteId: isNativeZecIntentsQuoteId } },
  PREPARE_CONFIDENTIAL_FUNDING: { required: { request: isRecord } },
  PREVIEW_CONFIDENTIAL_FUNDING: {
    required: { request: isRecord },
    optional: { clusterFeeOnly: isBoolean }
  },
  CREATE_EXTERNAL_SHIELD_DEPOSIT: { required: { request: isRecord } },
  GET_EXTERNAL_SHIELD_DEPOSIT: { required: { depositId: isShortString } },
  LIST_EXTERNAL_SHIELD_DEPOSITS: { required: { scope: isRecord } },
  REFRESH_EXTERNAL_SHIELD_DEPOSIT: {
    required: { depositId: isShortString },
    optional: { force: isBoolean }
  },
  CONFIRM_CONFIDENTIAL_FUNDING: {
    required: { planId: isShortString, payloadFingerprint: isPayloadFingerprint }
  },
  GET_CONFIDENTIAL_FUNDING: { required: { planId: isShortString } },
  CHECK_CONFIDENTIAL_FUNDING_SUBMISSION: { required: { planId: isShortString } },
  ENSURE_CONFIDENTIAL_DEPOSIT_ORDER_STATUS: { required: { planId: isShortString } },
  CANCEL_CONFIDENTIAL_FUNDING: { required: { planId: isShortString } },
  GET_ASSET_MARKET_HISTORY: {
    required: {
      assetId: isShortString,
      range: isAssetMarketHistoryRange,
      action: isPortfolioAction
    }
  },
  GET_ADDITIONAL_RECEIVE_TARGETS: {
    required: { walletId: isShortString, accountId: isShortString }
  },
  GET_ACCOUNT_NETWORKS: { optional: { deriveMissingAddresses: isBoolean } },
  GET_BITCOIN_ADDRESS_BALANCES: {},
  SET_ACTIVE_BITCOIN_ADDRESS_TYPE: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      addressType: isBitcoinAddressType
    }
  },
  GET_CHAIN_ENDPOINT_SETTINGS: {},
  APPLY_CHAIN_ENDPOINT_SETTINGS: {
    required: { settings: isRecord },
    optional: { expectedSettings: isRecord }
  },
  SAVE_CUSTOM_EVM_NETWORK: {
    required: { network: isRecord },
    optional: { expectedNetwork: isRecord }
  },
  REMOVE_CUSTOM_EVM_NETWORK: { required: { network: isRecord } },
  SELECT_ACTIVE_EVM_CHAIN: { required: { chainId: isShortString } },
  GET_USER_EVM_ASSETS: {},
  GET_MANAGED_TOKEN_ASSETS: {},
  INSPECT_USER_EVM_ASSET: {
    required: { chainId: isShortString, contractAddress: isShortString }
  },
  ADD_USER_EVM_ASSET: { required: { candidate: isRecord } },
  ENABLE_INTENTS_EVM_ASSETS: {
    required: { assets: isArray, show: isBoolean }
  },
  REMOVE_USER_EVM_ASSET: { required: { assetId: isShortString } },
  SET_TOKEN_HIDDEN: { required: { assetId: isShortString, hidden: isBoolean } },
  REFRESH_INTENTS_PROTOCOL_ASSETS: { optional: { force: isBoolean } },
  GET_SWAP_TOKEN_CATALOG: {},
  GET_PORTFOLIO: {
    required: { action: isPortfolioAction },
    optional: {
      channel: value => value === 'confidential',
      authorize: isBoolean,
      forceDiscovery: isBoolean,
      waitForTokenDiscovery: isBoolean,
      refreshConfidential: isBoolean,
      automatic: isBoolean,
      chainIds: isChainIdArray,
      detailAssetId: isShortString,
      expectedWalletId: isShortString,
      expectedAccountId: isShortString
    }
  },
  GET_EVM_PORTFOLIO: { required: { action: isPortfolioAction } },
  GET_EVM_CONFIRMATION_ESTIMATE: {
    required: {
      chainId: isShortString,
      maxFeePerGasWei: isEvmWeiFeeCap,
      maxPriorityFeePerGasWei: isEvmWeiFeeCap
    }
  },
  GET_EVM_TOKEN_ALLOWANCE: {
    required: {
      chainId: isShortString,
      token: isEvmAddress,
      spender: isEvmAddress,
      expectedOwner: isEvmAddress
    },
    optional: { executionMode: value => value === 'main' || value === 'private' }
  },
  ESTIMATE_EVM_TRANSFER_FEE: {
    required: { intent: isRecord },
    optional: {
      feeSelection: isEvmFeeSelection,
      executionMode: value => value === 'main' || value === 'private',
      stationPaysGas: isBoolean
    }
  },
  ESTIMATE_EVM_CONTRACT_CALL_FEE: {
    required: { intent: isRecord },
    optional: {
      feeSelection: isEvmFeeSelection,
      executionMode: value => value === 'main' || value === 'private',
      stationPaysGas: isBoolean
    }
  },
  PREPARE_EVM_CONTRACT_CALL: {
    required: { intent: isRecord },
    optional: {
      rheaSwapBinding: isRecord,
      feeTier: isNetworkFeeTier,
      feeSelection: isEvmFeeSelection,
      executionMode: value => value === 'main' || value === 'private',
      debugRequestId: isShortString
    }
  },
  PREPARE_EVM_CANCEL: {
    required: { chainId: isShortString, originalTransactionId: isShortString },
    optional: {
      executionMode: value => value === 'main' || value === 'private',
      feeSelection: isEvmFeeSelection
    }
  },
  PREPARE_EVM_SPEED_UP: {
    required: { chainId: isShortString, originalTransactionId: isShortString },
    optional: {
      executionMode: value => value === 'main' || value === 'private',
      feeSelection: isEvmFeeSelection
    }
  },
  ESTIMATE_EVM_REPLACEMENT_FEE: {
    required: {
      chainId: isShortString,
      originalTransactionId: isShortString,
      action: value => value === 'cancel' || value === 'speed-up',
      feeSelection: isEvmFeeSelection
    },
    optional: { executionMode: value => value === 'main' || value === 'private' }
  },
  GET_EVM_NONCE_RECOVERY: {
    required: { chainId: isShortString },
    optional: { executionMode: value => value === 'main' || value === 'private' }
  },
  PREPARE_EVM_NONCE_RECOVERY: {
    required: { chainId: isShortString },
    optional: {
      executionMode: value => value === 'main' || value === 'private',
      feeSelection: isEvmFeeSelection
    }
  },
  GET_KEYSTONE_EVM_SIGNING_REQUEST: { required: { transactionId: isShortString } },
  SUBMIT_KEYSTONE_EVM_SIGNATURE: {
    required: {
      transactionId: isShortString,
      payloadFingerprint: isPayloadFingerprint,
      signatureCborBase64: value =>
        isCanonicalKeystoneEvmSignatureBase64(value) ||
        (typeof value === 'string' && /^0x[0-9a-fA-F]{130}$/.test(value))
    }
  },
  NEAR_NAMED_ACCOUNT_CHECK: {
    required: { walletId: isShortString, accountId: isShortString, nearAccountId: isShortString }
  },
  NEAR_NAMED_ACCOUNT_CREATE: {
    required: { walletId: isShortString, accountId: isShortString, nearAccountId: isShortString }
  },
  NEAR_NAMED_ACCOUNT_STATUS: { required: { walletId: isShortString, accountId: isShortString } },
  NEAR_NAMED_ACCOUNT_ABANDON: { required: { walletId: isShortString, accountId: isShortString } },
  NEAR_NAMED_ML_DSA_DELETE: { required: { walletId: isShortString, accountId: isShortString } },
  NEAR_IMPLICIT_ACCOUNT_CREATE: { required: { walletId: isShortString, accountId: isShortString } },
  NEAR_CHAIN_OPEN_PHRASE: {
    required: { mnemonic: isMnemonicPhrase, kind: isNearChainOpenKind, accountId: isShortString }
  },
  NEAR_CHAIN_OPEN_ABORT: { required: {} },
  NEAR_CHAIN_OPEN_ACCOUNT: {
    required: {
      walletId: isShortString,
      derivationIndex: isDerivationIndex,
      kind: isNearChainOpenKind,
      nearAccountId: isShortString,
      wordCount: isMnemonicWordCount
    }
  },
  NEAR_NAMED_ACCOUNT_NAME_AVAILABLE: { required: { nearAccountId: isShortString } },
  NEAR_IMPORT_ACCOUNT_DISCOVER: {
    required: { walletId: isShortString, accountId: isShortString, wordCount: isMnemonicWordCount }
  },
  NEAR_IMPORT_ACCOUNT_DISCOVER_PHRASE: {
    required: { mnemonic: isMnemonicPhrase, wordCount: isMnemonicWordCount }
  },
  NEAR_IMPORT_ACCOUNT_COMMIT: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      wordCount: isMnemonicWordCount,
      selection: isNearImportAccountSelection,
      nearAccountId: isShortString,
      mlDsaFullAccess: isBoolean
    }
  },
  NEAR_ACCOUNT_CHOICE_DISCOVER: {
    required: { source: isNearChoiceSource, walletId: isShortString },
    optional: { accountId: isShortString, derivationIndex: isDerivationIndex }
  },
  NEAR_ACCOUNT_CHOICE_COMMIT: {
    required: {
      source: isNearChoiceSource,
      walletId: isShortString,
      selection: isNearChoiceSelection,
      nearAccountId: isShortString,
      mlDsaFullAccess: isBoolean
    },
    optional: { accountId: isShortString, derivationIndex: isDerivationIndex, nearOnly: isBoolean }
  },
  NEAR_ACCESS_KEYS_LIST: { required: { walletId: isShortString, accountId: isShortString } },
  NEAR_ACCESS_KEY_DRAFT_CREATE: {
    required: { walletId: isShortString, accountId: isShortString, scheme: isNearAccessKeyScheme }
  },
  NEAR_ACCESS_KEY_DRAFT_DISCARD: {
    required: { walletId: isShortString, accountId: isShortString, draftId: isShortString }
  },
  NEAR_ACCESS_KEY_ADD: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      password: isLegacyPasswordString,
      source: isNearAccessKeySource
    },
    optional: {
      draftId: isShortString,
      answers: isNearAccessKeyAnswers,
      confirmIndexes: isNearAccessKeyIndexes
    }
  },
  NEAR_ACCESS_KEY_IMPORT: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      privateKey: isPrivateKey,
      password: isLegacyPasswordString
    }
  },
  NEAR_ACCESS_KEY_VERIFY_PASSWORD: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      password: isLegacyPasswordString
    }
  },
  NEAR_ACCESS_KEY_IMPORT_HARDWARE: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      publicKey: isShortString,
      derivationPath: isShortString,
      password: isLegacyPasswordString
    }
  },
  NEAR_ACCESS_KEY_ADD_HARDWARE: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      publicKey: isShortString,
      derivationPath: isShortString,
      password: isLegacyPasswordString
    }
  },
  NEAR_ACCESS_KEY_EXPORT: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      publicKey: isShortString,
      password: isLegacyPasswordString
    }
  },
  NEAR_ACCESS_KEY_EXPORT_PHRASE: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      publicKey: isShortString,
      password: isLegacyPasswordString
    }
  },
  NEAR_ACCESS_KEY_WALLET_PHRASE: {
    required: { walletId: isShortString, accountId: isShortString }
  },
  NEAR_ACCESS_KEY_SET_PRIMARY: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      publicKey: isShortString,
      password: isLegacyPasswordString
    }
  },
  NEAR_ACCESS_KEY_REVOKE: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      publicKey: isShortString,
      password: isLegacyPasswordString
    }
  },
  NEAR_ACCESS_KEY_OP_STATUS: {
    required: { walletId: isShortString, accountId: isShortString, opId: isShortString }
  },
  GET_KEYSTONE_BITCOIN_SIGNING_REQUEST: { required: { transactionId: isShortString } },
  SUBMIT_KEYSTONE_BITCOIN_SIGNATURE: {
    required: {
      transactionId: isShortString,
      payloadFingerprint: isPayloadFingerprint,
      signedPsbtBase64: isCanonicalBitcoinPsbtBase64
    }
  },
  INSPECT_NEXT_ZCASH_ACCOUNT_HISTORY: {
    required: { walletId: isShortString },
    optional: { derivationIndex: isSelectableAccountIndex }
  },
  GET_SOFTWARE_ACCOUNT_DRAFT: {
    required: { walletId: isShortString }
  },
  PREVIEW_SOFTWARE_ACCOUNT_ADDRESSES: {
    required: {
      walletId: isShortString,
      family: isSoftwareAccountFamily,
      indexes: isSoftwareAccountIndexList
    }
  },
  ADD_ACCOUNT: {
    required: { walletId: isShortString },
    optional: {
      accountName: isShortString,
      birthdayHeight: isPositiveBirthdayHeight,
      expectedDerivationIndex: isSelectableAccountIndex,
      selectedNetworkFamilies: isSelectedNetworkFamilies
    }
  },
  SET_ACCOUNT_NETWORK_SELECTION: {
    required: {
      walletId: isShortString,
      accountId: isShortString,
      families: isSelectedNetworkFamilies,
      chainIds: isChainIdArray
    },
    optional: { birthdayHeight: isPositiveBirthdayHeight }
  },
  SWITCH_ACCOUNT: {
    required: { walletId: isShortString, accountId: isShortString }
  },
  REMOVE_ACCOUNT: {
    required: {
      walletId: isRemovalId,
      accountId: isRemovalId,
      derivationIndex: isNonNegativeSafeInteger
    }
  },
  GET_WALLET_BACKUP_WORD_INDICES: {
    required: { walletId: isShortString }
  },
  GET_WALLET_REMOVAL_NEAR_ACK: {
    required: { walletId: isShortString, accountId: isShortString }
  },
  CONFIRM_WALLET_BACKUP: {
    required: { walletId: isShortString, verification: isWalletBackupVerification }
  },
  RENAME_ACCOUNT: {
    required: { walletId: isShortString, accountId: isShortString, displayName: isShortString }
  },
  SET_ACCOUNT_PINNED: {
    required: { walletId: isShortString, accountId: isShortString, pinned: isBoolean }
  },
  SET_ACCOUNT_HIDDEN: {
    required: { walletId: isShortString, accountId: isShortString, hidden: isBoolean }
  },
  RENAME_WALLET: {
    required: { walletId: isShortString, displayName: isShortString }
  },
  REMOVE_WALLET: {
    required: { walletId: isRemovalId, accountIds: isRemovalAccountIds },
    optional: { verification: isWalletBackupVerification }
  },
  RESET_WALLET_DATA: {},
  WALLET_LOCKED: {},
  ACCOUNT_SWITCHED: {
    optional: { walletId: isShortString, accountId: isShortString }
  },
  RPC_ENDPOINT_CHANGED: { required: { preferences: isRecord } },
  GET_PENDING_REQUEST: { required: { requestId: isShortString } },
  ESTIMATE_APPROVAL_FEE: {
    required: { requestId: isShortString },
    optional: {
      feeTier: value => value === 'standard' || value === 'fast',
      marginalFeeZats: isPositiveSafeInteger,
      feeQuoteId: isShortString
    }
  },
  GET_SYNC_STATE: {
    optional: { walletId: isShortString, accountId: isShortString }
  },
  ABORT_SYNC: { optional: { walletId: isShortString } },
  BACKGROUND_SYNC: {},
  BACKGROUND_ZCASH_TX: backgroundZcashTxSchema,
  HW_PCZT_BUILD: {
    required: {
      requestId: isShortString,
      walletId: isShortString,
      accountId: isShortString,
      kind: isShortString
    },
    optional: {
      to: isShortString,
      amount: isShortString,
      memo: value => typeof value === 'string' && value.length <= 4_096,
      fundingSource: isSupportedTransferFundingSource,
      maxTransfer: value => typeof value === 'boolean',
      marginalFeeZats: isFiniteNumber,
      feeQuoteId: isShortString
    }
  },
  SUBMIT_HARDWARE_PCZT: {
    required: {
      requestId: isShortString,
      transactionId: isShortString,
      signedPcztBase64: isCanonicalHardwarePcztBase64
    }
  },
  SUBMIT_LEDGER_SIGNATURES: {
    required: { requestId: isShortString, transactionId: isShortString, signatures: isRecord }
  },
  START_TRANSACTION_MONITOR: { required: { swap: isRecord } },
  STOP_TRANSACTION_MONITOR: { required: { depositAddress: isShortString } },
  START_ZCASH_TX_MONITOR: { required: { tx: isRecord } },
  RECHECK_PENDING_TRANSACTIONS: { optional: { accountKey: isShortString } },
  RECHECK_FAST_PENDING_TRANSACTIONS: {
    optional: { family: value => fastRecheckMode(value) === 'scoped' }
  },
  GET_TRANSACTION_HISTORY: {
    required: { walletId: isShortString, accountId: isShortString }
  },
  ADD_TRANSACTION: {
    required: {
      accountKey: isShortString,
      transaction: value =>
        isRuntimeRecord(value) &&
        (value.nu8 === undefined ||
          (isNu8PaymentReview(value.nu8) &&
            (value.type === 'send'
              ? value.quoteBinding === undefined
              : value.type === 'swap' &&
                isFundingSource(value.fromType) &&
                value.nu8.intent === 'payment' &&
                value.nu8.max === false &&
                isRuntimeRecord(value.quoteBinding) &&
                (value.quoteBinding.provider === 'rhea-cross-chain-dex' ||
                  (isBonsaiNativeZecIntentsSwap(value.quoteBinding) &&
                    value.fromType === 'bonsai' &&
                    value.quoteBinding.sourceAddress === value.nu8.sourceAddress &&
                    value.from === value.nu8.sourceAddress))) &&
            value.status === 'pending' &&
            value.txHash === '' &&
            !('backgroundSendStarted' in value) &&
            !('submissionUnknown' in value)))
    }
  },
  UPDATE_TRANSACTION: {
    required: {
      accountKey: isShortString,
      transactionId: isShortString,
      updates: value =>
        isRuntimeRecord(value) &&
        !('fee' in value) &&
        !('nu8' in value) &&
        !('backgroundSendStarted' in value) &&
        !('submissionUnknown' in value)
    }
  },
  MARK_ZCASH_TRANSACTION_NOTIFIED: {
    required: {
      accountKey: isShortString,
      transactionId: isShortString,
      status: value => value === 'success' || value === 'failed'
    }
  }
})

const TRUSTED_RUNTIME_CONTEXTS: Readonly<Record<string, readonly OwnExtensionSenderContext[]>> =
  Object.freeze({
    ...Object.fromEntries(
      Object.keys(transferSchemas).map(type => [type, ['extension-page'] as const])
    ),
    PORTFOLIO_UPDATED: ['service-worker'],
    WORKER_LOG: ['offscreen-document'],
    FORWARD_WALLET_LOG: ['offscreen-document'],
    APPEND_DIAGNOSTIC_LOG: ['extension-page', 'offscreen-document'],
    EXPORT_DIAGNOSTIC_LOGS: ['extension-page'],
    WALLET_UNLOCK: ['extension-page'],
    CHANGE_WALLET_PASSWORD: ['extension-page'],
    GET_CONNECTED_DAPPS: ['extension-page'],
    GET_CURRENT_TAB_DAPP: ['extension-page'],
    GET_CURRENT_DAPP_EVM_NETWORKS: ['extension-page'],
    SET_CURRENT_DAPP_EVM_NETWORK: ['extension-page'],
    CONNECT_CURRENT_ACCOUNT_TO_DAPP: ['extension-page'],
    DISCONNECT_DAPP: ['extension-page'],
    GET_TASK_AUTHORIZATIONS: ['extension-page'],
    HAS_TASKS: ['extension-page'],
    REVOKE_TASK_AUTHORIZATION: ['extension-page'],
    TASK_FUNDING_LIST: ['extension-page'],
    TASK_FUNDING_TICK: ['extension-page'],
    TASK_FUNDING_WALLETS: ['extension-page'],
    TASK_FUNDING_GET: ['extension-page'],
    TASK_FUNDING_CREATE_REVIEW: ['extension-page'],
    TASK_FUNDING_APPROVE: ['extension-page'],
    TASK_FUNDING_DISCARD: ['extension-page'],
    TASK_FUNDING_START_WORK: ['extension-page'],
    TASK_FUNDING_END: ['extension-page'],
    TASK_FUNDING_CONTINUE: ['extension-page'],
    TASK_FUNDING_RETRY_LEG: ['extension-page'],
    GENERATE_PRIMARY_WALLET_MNEMONIC: ['extension-page'],
    PROVISION_PRIMARY_SOFTWARE_WALLET: ['extension-page'],
    GENERATE_ADD_WALLET_MNEMONIC: ['extension-page'],
    ADD_SOFTWARE_WALLET: ['extension-page'],
    PREVIEW_SOFTWARE_WALLET_ADDRESSES: ['extension-page'],
    PREVIEW_PRIVATE_KEY_WALLET: ['extension-page'],
    IMPORT_PRIVATE_KEY_WALLET: ['extension-page'],
    EXPORT_PRIVATE_KEY: ['extension-page'],
    EXPORT_ZCASH_VIEWING_KEY: ['extension-page'],
    RESYNC_ZCASH_WALLET: ['extension-page'],
    GET_ZCASH_SEED_PHRASE: ['extension-page'],
    GET_ZCASH_BLOCK_BY_TIME: ['extension-page'],
    GET_ZCASH_BLOCK_TIME: ['extension-page'],
    RESOLVE_ZCASH_BIRTHDAY_HEIGHT: ['extension-page'],
    RECOVER_ZCASH_BIRTHDAY: ['extension-page'],
    RECOVER_ZCASH_ACCOUNT_BIRTHDAY: ['extension-page'],
    GET_ZCASH_BIRTHDAY_BACKUP: ['extension-page'],
    ACK_ZCASH_BIRTHDAY_BACKUP: ['extension-page'],
    SET_ZCASH_BIRTHDAY_BACKUP: ['extension-page'],
    GET_ZCASH_FEE_QUOTE: ['extension-page'],
    ESTIMATE_ZCASH_TRANSFER_FEE: ['extension-page'],
    ESTIMATE_ZCASH_MAX_TRANSFER: ['extension-page'],
    ESTIMATE_ZCASH_SHIELD_FEE: ['extension-page'],
    WAIT_FOR_ZCASH_ACCOUNT_READY: ['extension-page'],
    ROTATE_ZCASH_SHIELDED_ADDRESS: ['extension-page'],
    SET_ZCASH_SHIELDED_ADDRESS: ['extension-page'],
    PROVISION_KEYSTONE_HARDWARE: ['extension-page'],
    PROVISION_LEDGER_HARDWARE: ['extension-page'],
    GET_LEDGER_PROVISIONING_CREDENTIAL: ['extension-page'],
    GET_LEDGER_SIGNING_REQUEST: ['extension-page'],
    SUBMIT_LEDGER_SIGNING_RESPONSE: ['extension-page'],
    CANCEL_LEDGER_SIGNING_REQUEST: ['extension-page'],
    GET_LEDGER_INCOGNITO_REQUEST: ['extension-page'],
    SUBMIT_LEDGER_INCOGNITO_RESPONSE: ['extension-page'],
    CANCEL_LEDGER_INCOGNITO_REQUEST: ['extension-page'],
    OPEN_LEDGER_SIGNING_TAB: ['extension-page'],
    OPEN_LEDGER_INCOGNITO_TAB: ['extension-page'],
    REGISTER_LEDGER_WALLET_HOST: ['extension-page'],
    UNREGISTER_LEDGER_WALLET_HOST: ['extension-page'],
    GET_HARDWARE_TRANSFER_VENDOR: ['extension-page'],
    GET_WALLET_SESSION_STATE: ['extension-page'],
    CHECK_WALLET_AUTO_LOCK: ['extension-page'],
    REFRESH_ACTIVE_WALLET: ['extension-page'],
    GET_BACKGROUND_INITIALIZATION_STATE: ['extension-page'],
    GET_NETWORK_MODE: ['extension-page'],
    GET_ZERO_INDEXER_OPTIONS: ['offscreen-document'],
    GET_ZERO_INDEXER_ENABLED: ['extension-page'],
    SET_ZERO_INDEXER_ENABLED: ['extension-page'],
    GET_TRANSPORT_PRIVATE_BROADCAST_ENABLED: ['extension-page', 'offscreen-document'],
    SET_TRANSPORT_PROVIDER: ['extension-page'],
    SET_TRANSPORT_PRIVATE_BROADCAST_ENABLED: ['extension-page'],
    SET_TRANSPORT_ROUTE_GROUP: ['extension-page'],
    GET_TRANSPORT_PREWARM_ORIGINS: ['offscreen-document'],
    GET_TRANSPORT_SESSION: ['offscreen-document'],
    TRANSPORT_TUNNEL_STATUS: ['offscreen-document'],
    GET_ZERO_INDEXER_NODE_STATUS: ['extension-page'],
    SELECT_ZERO_INDEXER_NODE: ['extension-page'],
    ADD_CUSTOM_ZERO_INDEXER_NODE: ['extension-page'],
    REMOVE_CUSTOM_ZERO_INDEXER_NODE: ['extension-page'],
    GET_EXTENSION_DISPLAY_MODE: ['extension-page'],
    SET_EXTENSION_DISPLAY_MODE: ['extension-page'],
    GET_DAPP_EXECUTION_MODE: ['extension-page'],
    GET_ACCOUNT_INCOGNITO_SETUP: ['extension-page'],
    COMPLETE_ACCOUNT_INCOGNITO_SETUP: ['extension-page'],
    SET_DAPP_EXECUTION_MODE: ['extension-page'],
    SWITCH_NETWORK_MODE: ['extension-page'],
    CLEAR_EVM_ACTIVITY: ['extension-page'],
    GET_ACTIVITY: ['extension-page'],
    GET_BITCOIN_ACTIVITY: ['extension-page'],
    GET_BITCOIN_WALLET_IDENTITY: ['extension-page'],
    REFRESH_ASSET_PRICES: ['extension-page'],
    GET_TOKEN_CONTRACT_ICON: ['extension-page'],
    GET_RHEA_SWAP_TOKENS: ['extension-page'],
    QUOTE_RHEA_SWAP: ['extension-page'],
    SELECT_RHEA_SWAP_ROUTE: ['extension-page'],
    PREPARE_RHEA_SWAP: ['extension-page'],
    RESOLVE_RHEA_OMNI_ACCOUNT: ['extension-page'],
    CONFIRM_RHEA_OMNI_TRADE: ['extension-page'],
    GET_RHEA_SWAP_EVM_PLAN: ['extension-page'],
    GET_RHEA_ORDER_AUTHORIZATION: ['extension-page'],
    AUTHORIZE_RHEA_ORDER_STATUS: ['extension-page'],
    GET_RHEA_SWAP_EVM_SIGNATURE_PLAN: ['extension-page'],
    PREPARE_RHEA_SWAP_EXECUTION: ['extension-page'],
    CONFIRM_RHEA_SWAP_EXECUTION: ['extension-page'],
    CANCEL_RHEA_SWAP_EXECUTION: ['extension-page'],
    READ_RHEA_SWAP_NEAR_NATIVE_HOLD: ['extension-page'],
    READ_RHEA_SWAP_NEAR_NETWORK_FEE: ['extension-page'],
    READ_NEAR_WRAP_EXCHANGE_SPENDABLE: ['extension-page'],
    RECORD_RHEA_SWAP_SUBMISSION: ['extension-page'],
    REPORT_RHEA_SWAP_SUBMISSION: ['extension-page'],
    START_RHEA_SWAP_MONITOR: ['extension-page'],
    DISCARD_RHEA_SWAP: ['extension-page'],
    PREPARE_NATIVE_ZEC_INTENTS_SWAP: ['extension-page'],
    GET_NATIVE_ZEC_INTENTS_SWAP: ['extension-page'],
    GET_NATIVE_ZEC_INTENTS_SWAP_STATUS: ['extension-page'],
    CANCEL_NATIVE_ZEC_INTENTS_SWAP: ['extension-page'],
    PREPARE_CONFIDENTIAL_FUNDING: ['extension-page'],
    PREVIEW_CONFIDENTIAL_FUNDING: ['extension-page'],
    CREATE_EXTERNAL_SHIELD_DEPOSIT: ['extension-page'],
    GET_EXTERNAL_SHIELD_DEPOSIT: ['extension-page'],
    LIST_EXTERNAL_SHIELD_DEPOSITS: ['extension-page'],
    REFRESH_EXTERNAL_SHIELD_DEPOSIT: ['extension-page'],
    CONFIRM_CONFIDENTIAL_FUNDING: ['extension-page'],
    GET_CONFIDENTIAL_FUNDING: ['extension-page'],
    CHECK_CONFIDENTIAL_FUNDING_SUBMISSION: ['extension-page'],
    ENSURE_CONFIDENTIAL_DEPOSIT_ORDER_STATUS: ['extension-page'],
    CANCEL_CONFIDENTIAL_FUNDING: ['extension-page'],
    GET_ASSET_MARKET_HISTORY: ['extension-page'],
    GET_ADDITIONAL_RECEIVE_TARGETS: ['extension-page'],
    GET_ACCOUNT_NETWORKS: ['extension-page'],
    GET_BITCOIN_ADDRESS_BALANCES: ['extension-page'],
    SET_ACTIVE_BITCOIN_ADDRESS_TYPE: ['extension-page'],
    GET_CHAIN_ENDPOINT_SETTINGS: ['extension-page'],
    APPLY_CHAIN_ENDPOINT_SETTINGS: ['extension-page'],
    SAVE_CUSTOM_EVM_NETWORK: ['extension-page'],
    REMOVE_CUSTOM_EVM_NETWORK: ['extension-page'],
    SELECT_ACTIVE_EVM_CHAIN: ['extension-page'],
    GET_USER_EVM_ASSETS: ['extension-page'],
    GET_MANAGED_TOKEN_ASSETS: ['extension-page'],
    INSPECT_USER_EVM_ASSET: ['extension-page'],
    ADD_USER_EVM_ASSET: ['extension-page'],
    ENABLE_INTENTS_EVM_ASSETS: ['extension-page'],
    REMOVE_USER_EVM_ASSET: ['extension-page'],
    SET_TOKEN_HIDDEN: ['extension-page'],
    REFRESH_INTENTS_PROTOCOL_ASSETS: ['extension-page'],
    GET_SWAP_TOKEN_CATALOG: ['extension-page'],
    GET_PORTFOLIO: ['extension-page'],
    GET_EVM_PORTFOLIO: ['extension-page'],
    GET_EVM_CONFIRMATION_ESTIMATE: ['extension-page'],
    GET_EVM_TOKEN_ALLOWANCE: ['extension-page'],
    ESTIMATE_EVM_TRANSFER_FEE: ['extension-page'],
    ESTIMATE_EVM_CONTRACT_CALL_FEE: ['extension-page'],
    PREPARE_EVM_CONTRACT_CALL: ['extension-page'],
    PREPARE_EVM_CANCEL: ['extension-page'],
    PREPARE_EVM_SPEED_UP: ['extension-page'],
    ESTIMATE_EVM_REPLACEMENT_FEE: ['extension-page'],
    GET_EVM_NONCE_RECOVERY: ['extension-page'],
    PREPARE_EVM_NONCE_RECOVERY: ['extension-page'],
    GET_KEYSTONE_EVM_SIGNING_REQUEST: ['extension-page'],
    SUBMIT_KEYSTONE_EVM_SIGNATURE: ['extension-page'],
    NEAR_NAMED_ACCOUNT_CHECK: ['extension-page'],
    NEAR_NAMED_ACCOUNT_CREATE: ['extension-page'],
    NEAR_NAMED_ACCOUNT_STATUS: ['extension-page'],
    NEAR_NAMED_ACCOUNT_ABANDON: ['extension-page'],
    NEAR_NAMED_ML_DSA_DELETE: ['extension-page'],
    NEAR_IMPLICIT_ACCOUNT_CREATE: ['extension-page'],
    NEAR_CHAIN_OPEN_PHRASE: ['extension-page'],
    NEAR_CHAIN_OPEN_ABORT: ['extension-page'],
    NEAR_CHAIN_OPEN_ACCOUNT: ['extension-page'],
    NEAR_NAMED_ACCOUNT_NAME_AVAILABLE: ['extension-page'],
    NEAR_IMPORT_ACCOUNT_DISCOVER: ['extension-page'],
    NEAR_IMPORT_ACCOUNT_DISCOVER_PHRASE: ['extension-page'],
    NEAR_IMPORT_ACCOUNT_COMMIT: ['extension-page'],
    NEAR_ACCOUNT_CHOICE_DISCOVER: ['extension-page'],
    NEAR_ACCOUNT_CHOICE_COMMIT: ['extension-page'],
    NEAR_ACCESS_KEYS_LIST: ['extension-page'],
    NEAR_ACCESS_KEY_DRAFT_CREATE: ['extension-page'],
    NEAR_ACCESS_KEY_DRAFT_DISCARD: ['extension-page'],
    NEAR_ACCESS_KEY_ADD: ['extension-page'],
    NEAR_ACCESS_KEY_IMPORT: ['extension-page'],
    NEAR_ACCESS_KEY_VERIFY_PASSWORD: ['extension-page'],
    NEAR_ACCESS_KEY_IMPORT_HARDWARE: ['extension-page'],
    NEAR_ACCESS_KEY_ADD_HARDWARE: ['extension-page'],
    NEAR_ACCESS_KEY_EXPORT: ['extension-page'],
    NEAR_ACCESS_KEY_EXPORT_PHRASE: ['extension-page'],
    NEAR_ACCESS_KEY_WALLET_PHRASE: ['extension-page'],
    NEAR_ACCESS_KEY_SET_PRIMARY: ['extension-page'],
    NEAR_ACCESS_KEY_REVOKE: ['extension-page'],
    NEAR_ACCESS_KEY_OP_STATUS: ['extension-page'],
    GET_KEYSTONE_BITCOIN_SIGNING_REQUEST: ['extension-page'],
    SUBMIT_KEYSTONE_BITCOIN_SIGNATURE: ['extension-page'],
    INSPECT_NEXT_ZCASH_ACCOUNT_HISTORY: ['extension-page'],
    GET_SOFTWARE_ACCOUNT_DRAFT: ['extension-page'],
    PREVIEW_SOFTWARE_ACCOUNT_ADDRESSES: ['extension-page'],
    ADD_ACCOUNT: ['extension-page'],
    SET_ACCOUNT_NETWORK_SELECTION: ['extension-page'],
    SWITCH_ACCOUNT: ['extension-page'],
    REMOVE_ACCOUNT: ['extension-page'],
    GET_WALLET_BACKUP_WORD_INDICES: ['extension-page'],
    GET_WALLET_REMOVAL_NEAR_ACK: ['extension-page'],
    CONFIRM_WALLET_BACKUP: ['extension-page'],
    RENAME_ACCOUNT: ['extension-page'],
    SET_ACCOUNT_PINNED: ['extension-page'],
    SET_ACCOUNT_HIDDEN: ['extension-page'],
    RENAME_WALLET: ['extension-page'],
    REMOVE_WALLET: ['extension-page'],
    RESET_WALLET_DATA: ['extension-page'],
    WALLET_LOCKED: ['extension-page'],
    ACCOUNT_SWITCHED: ['extension-page'],
    RPC_ENDPOINT_CHANGED: ['extension-page'],
    GET_PENDING_REQUEST: ['extension-page'],
    ESTIMATE_APPROVAL_FEE: ['extension-page'],
    GET_SYNC_STATE: ['extension-page'],
    ABORT_SYNC: ['extension-page'],
    BACKGROUND_SYNC: ['extension-page'],
    BACKGROUND_ZCASH_TX: ['extension-page'],
    HW_PCZT_BUILD: ['extension-page'],
    SUBMIT_HARDWARE_PCZT: ['extension-page'],
    SUBMIT_LEDGER_SIGNATURES: ['extension-page'],
    START_TRANSACTION_MONITOR: ['extension-page'],
    STOP_TRANSACTION_MONITOR: ['extension-page'],
    START_ZCASH_TX_MONITOR: ['extension-page'],
    RECHECK_PENDING_TRANSACTIONS: ['extension-page'],
    RECHECK_FAST_PENDING_TRANSACTIONS: ['extension-page'],
    GET_TRANSACTION_HISTORY: ['extension-page'],
    ADD_TRANSACTION: ['extension-page'],
    UPDATE_TRANSACTION: ['extension-page'],
    MARK_ZCASH_TRANSACTION_NOTIFIED: ['extension-page']
  })

const trustedRuntimeSchemaTypes = Object.keys(TRUSTED_RUNTIME_SCHEMAS).sort()
const trustedRuntimeContextTypes = Object.keys(TRUSTED_RUNTIME_CONTEXTS).sort()
if (
  trustedRuntimeSchemaTypes.length !== trustedRuntimeContextTypes.length ||
  trustedRuntimeSchemaTypes.some((type, index) => type !== trustedRuntimeContextTypes[index])
) {
  throw new Error('Trusted runtime message schemas and sender contexts are inconsistent')
}

const textEncoder = new TextEncoder()
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function isRuntimeRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function hasExactRuntimeKeys(
  value: Record<string, unknown>,
  expected: readonly string[]
): boolean {
  const actual = Object.keys(value)
  return (
    actual.length === expected.length &&
    expected.every(key => Object.prototype.hasOwnProperty.call(value, key))
  )
}

function copyBoundedRuntimeValue(
  value: unknown,
  limits: CopyLimits,
  state: CopyState,
  depth: number
): unknown {
  state.nodes += 1
  if (state.nodes > limits.maxNodes || depth > limits.maxDepth) {
    throw new Error('Runtime message exceeds structural limits')
  }

  if (value === null || typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Runtime message contains a non-finite number')
    }
    return value
  }
  if (typeof value === 'string') {
    state.stringBytes += textEncoder.encode(value).byteLength
    if (state.stringBytes > limits.maxStringBytes) {
      throw new Error('Runtime message exceeds string limits')
    }
    return value
  }
  if (value instanceof Uint8Array) {
    if (value.byteLength > limits.maxStringBytes) {
      throw new Error('Runtime message binary payload is too large')
    }
    return new Uint8Array(value)
  }
  if (Array.isArray(value)) {
    return value.map(item => copyBoundedRuntimeValue(item, limits, state, depth + 1))
  }
  if (!isRuntimeRecord(value)) {
    throw new Error('Runtime message contains an unsupported value')
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        throw new Error('Runtime message contains a forbidden key')
      }
      return [key, copyBoundedRuntimeValue(item, limits, state, depth + 1)]
    })
  )
}

function copyRuntimeRecord(
  value: Record<string, unknown>,
  limits: CopyLimits
): Record<string, unknown> {
  const copied = copyBoundedRuntimeValue(value, limits, { nodes: 0, stringBytes: 0 }, 0)
  if (!isRuntimeRecord(copied)) {
    throw new Error('Runtime message payload must be an object')
  }
  return copied
}

export function isTrustedRuntimeMessageSender(
  messageType: string,
  sender: RuntimeMessageSenderLike,
  extensionId: string
): boolean {
  const context = getOwnExtensionSenderContext(sender, extensionId)
  if (context !== null) return TRUSTED_RUNTIME_CONTEXTS[messageType]?.includes(context) ?? false
  return (
    messageType === 'GET_NETWORK_MODE' &&
    sender.documentLifecycle === 'active' &&
    (sender.frameId === 0
      ? getContentScriptSenderOrigin(sender, extensionId) !== null
      : getEmbeddedDappSender(sender, extensionId) !== null)
  )
}

export function getEmbeddedDappSender(sender: RuntimeMessageSenderLike, extensionId: string) {
  const { frameId, documentId, tab } = sender
  const tabId = tab?.id
  if (
    sender.id !== extensionId ||
    !Number.isInteger(tabId) ||
    tabId === undefined ||
    tabId < 0 ||
    !Number.isInteger(frameId) ||
    frameId === undefined ||
    frameId <= 0 ||
    !documentId ||
    sender.documentLifecycle !== 'active'
  )
    return null

  const child = parseSenderUrl(sender.url)
  const top = parseSenderUrl(tab?.url)
  const document = sender.documentUrl === undefined ? child : parseSenderUrl(sender.documentUrl)
  if (
    !isDappPageUrl(child) ||
    !isDappPageUrl(top) ||
    !isDappPageUrl(document) ||
    sender.origin !== child.origin ||
    document.origin !== child.origin
  )
    return null
  return { origin: child.origin, topOrigin: top.origin, tabId, frameId, documentId }
}

export function getContentScriptSenderOrigin(
  sender: RuntimeMessageSenderLike,
  extensionId: string
): string | null {
  if (
    sender.id !== extensionId ||
    !Number.isInteger(sender.tab?.id) ||
    (sender.frameId !== undefined && sender.frameId !== 0)
  ) {
    return null
  }

  const candidates = [sender.url, sender.documentUrl, sender.tab?.url, sender.origin].filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  )
  if (candidates.length === 0) return null

  const origins = candidates.map(value => {
    const url = parseSenderUrl(value)
    return isDappPageUrl(url) ? url.origin : null
  })
  if (origins.some(origin => origin === null)) return null

  const origin = origins[0]
  return origin && origins.every(candidate => candidate === origin) ? origin : null
}

export function isOwnExtensionRouteSender(
  sender: RuntimeMessageSenderLike,
  extensionId: string,
  route: string,
  expected?: { readonly tabId?: number; readonly windowId?: number }
): boolean {
  const url = getOwnExtensionSenderUrl(sender, extensionId)
  if (!url || url.pathname !== '/index.html') return false

  let routeUrl = url
  // Chrome omits fragments from MessageSender.url. The top-level tab URL
  // supplies the route only when it describes this exact extension document.
  if (!url.hash && sender.frameId === 0 && Number.isInteger(sender.tab?.id)) {
    const tabUrl = parseSenderUrl(sender.tab?.url)
    if (tabUrl && tabUrl.href.split('#')[0] === url.href) routeUrl = tabUrl
  }
  const hashRoute = routeUrl.hash.slice(1).split('?')[0]
  const normalizedRoute = hashRoute.startsWith('/') ? hashRoute : `/${hashRoute}`
  if (normalizedRoute !== route) return false
  if (expected?.tabId !== undefined && sender.tab?.id !== expected.tabId) return false
  if (expected?.windowId !== undefined && sender.tab?.windowId !== expected.windowId) return false
  return true
}

export function isOwnExtensionServiceWorkerSender(
  sender: RuntimeMessageSenderLike,
  extensionId: string,
  serviceWorkerPath: string | undefined
): boolean {
  if (!serviceWorkerPath || sender.tab !== undefined) return false
  const url = getOwnExtensionSenderUrl(sender, extensionId)
  if (!url) return false

  const normalizedPath = serviceWorkerPath.startsWith('/')
    ? serviceWorkerPath
    : `/${serviceWorkerPath}`
  return url.pathname === normalizedPath
}

function isProviderChain(chainId: string): chainId is ProviderChain {
  return Object.prototype.hasOwnProperty.call(METHODS_BY_PROVIDER, chainId)
}

function isProviderMethod(chainId: ProviderChain, method: string): method is DAppRuntimeMethod {
  const methods: readonly string[] = METHODS_BY_PROVIDER[chainId]
  return methods.includes(method)
}

function normalizeAddEthereumChainParams(params: unknown): unknown {
  if (!Array.isArray(params) || params.length > 2 || !isRuntimeRecord(params[0])) return params

  const network = { ...params[0] }
  if (network.iconUrls === undefined) delete network.iconUrls
  if (network.blockExplorerUrls === undefined) delete network.blockExplorerUrls
  return params[1] === undefined ? [network] : [network, params[1]]
}

export function parseDAppRuntimeRequestMessage(value: unknown): DAppRuntimeRequestMessage {
  const messageKeys =
    isRuntimeRecord(value) && Object.prototype.hasOwnProperty.call(value, 'siteMetadata')
      ? ['type', 'requestId', 'chainId', 'request', 'siteMetadata']
      : ['type', 'requestId', 'chainId', 'request']
  if (
    !isRuntimeRecord(value) ||
    !hasExactRuntimeKeys(value, messageKeys) ||
    value.type !== 'DAPP_REQUEST' ||
    typeof value.requestId !== 'string' ||
    value.requestId.length === 0 ||
    value.requestId.length > 128 ||
    typeof value.chainId !== 'string' ||
    value.chainId.length === 0 ||
    value.chainId.length > 128 ||
    !isRuntimeRecord(value.request)
  ) {
    throw new Error('Invalid dApp runtime request')
  }

  let siteMetadata: DAppRuntimeRequestMessage['siteMetadata']
  if (value.siteMetadata !== undefined) {
    if (
      !isRuntimeRecord(value.siteMetadata) ||
      !hasExactRuntimeKeys(value.siteMetadata, ['faviconUrl']) ||
      typeof value.siteMetadata.faviconUrl !== 'string' ||
      value.siteMetadata.faviconUrl.length === 0 ||
      value.siteMetadata.faviconUrl.length > 128 * 1024
    ) {
      throw new Error('Invalid dApp site metadata')
    }
    const faviconUrl = value.siteMetadata.faviconUrl
    if (!faviconUrl.startsWith('data:image/')) {
      if (faviconUrl.length > 4_096) {
        throw new Error('Invalid dApp favicon URL')
      }
      let parsed: URL
      try {
        parsed = new URL(faviconUrl)
      } catch {
        throw new Error('Invalid dApp favicon URL')
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Invalid dApp favicon URL')
      }
    }
    siteMetadata = Object.freeze({ faviconUrl })
  }

  const requestKeys = Object.prototype.hasOwnProperty.call(value.request, 'params')
    ? ['method', 'params']
    : ['method']
  const { method } = value.request
  if (!hasExactRuntimeKeys(value.request, requestKeys) || typeof method !== 'string') {
    throw new Error('Invalid dApp runtime method')
  }
  if (!isProviderChain(value.chainId) || !isProviderMethod(value.chainId, method)) {
    throw new Error('dApp runtime method does not match its provider')
  }
  const paramsAreArray = Array.isArray(value.request.params)
  const paramsAreEvmRecord = value.chainId === 'evm' && isRuntimeRecord(value.request.params)
  const paramsAreMultichainRecord =
    value.chainId === 'multichain' && isRuntimeRecord(value.request.params)
  const paramsAreShieldRecord = value.chainId === 'shield' && isRuntimeRecord(value.request.params)
  if (
    value.request.params !== undefined &&
    ((!paramsAreArray &&
      !paramsAreEvmRecord &&
      !paramsAreMultichainRecord &&
      !paramsAreShieldRecord) ||
      (paramsAreArray && (value.request.params as unknown[]).length > 16))
  ) {
    throw new Error('Invalid dApp runtime params')
  }
  if (
    method === 'zcash_exportViewingKey' &&
    value.request.params !== undefined &&
    (!Array.isArray(value.request.params) || value.request.params.length !== 0)
  ) {
    throw new Error('Zcash viewing key export does not accept parameters')
  }

  const rawParams =
    method === 'wallet_addEthereumChain'
      ? normalizeAddEthereumChainParams(value.request.params)
      : value.request.params
  const params =
    rawParams === undefined
      ? undefined
      : (copyBoundedRuntimeValue(rawParams, DAPP_LIMITS, { nodes: 0, stringBytes: 0 }, 0) as
          | readonly unknown[]
          | Readonly<Record<string, unknown>>)
  return {
    type: 'DAPP_REQUEST',
    requestId: value.requestId,
    chainId: value.chainId,
    ...(siteMetadata === undefined ? {} : { siteMetadata }),
    request: {
      method,
      ...(params === undefined ? {} : { params })
    }
  }
}

export function parseWorkerRpcRuntimeMessage(value: unknown): WorkerRpcRuntimeMessage {
  const parsed = parseWorkerRpcMessage(value, 'WORKER_RPC')
  if ('nu8' in parsed.payload) throw new Error('NU8 payment RPC is Background-only')
  return { ...parsed, type: 'WORKER_RPC' }
}

export function parseKeyringWorkerRpcRuntimeMessage(
  value: unknown
): KeyringWorkerRpcRuntimeMessage {
  const parsed = parseWorkerRpcMessage(value, 'KEYRING_WORKER_RPC')
  return { ...parsed, type: 'KEYRING_WORKER_RPC' }
}

export function parseNoirRuntimeEventMessage(value: unknown): NoirRuntimeEventMessage {
  if (
    !isRuntimeRecord(value) ||
    !hasExactRuntimeKeys(value, ['type', 'chainId', 'eventName', 'data']) ||
    !isProviderEvent(value)
  ) {
    throw new Error('Invalid Noir runtime event')
  }

  return {
    type: 'NOIR_EVENT',
    chainId: value.chainId,
    eventName: value.eventName,
    data: copyBoundedRuntimeValue(value.data, DAPP_LIMITS, { nodes: 0, stringBytes: 0 }, 0)
  }
}

export function parseTrustedExtensionRuntimeMessage(
  value: unknown
): Readonly<Record<string, unknown>> {
  if (!isRuntimeRecord(value) || typeof value.type !== 'string') {
    throw new Error('Invalid trusted runtime message')
  }
  if (!Object.prototype.hasOwnProperty.call(TRUSTED_RUNTIME_SCHEMAS, value.type)) {
    throw new Error('Unsupported trusted runtime message')
  }
  const definition = TRUSTED_RUNTIME_SCHEMAS[value.type]
  const schema = typeof definition === 'function' ? definition(value) : definition
  const required = schema.required ?? {}
  const optional = schema.optional ?? {}
  const allowedKeys = new Set(['type', ...Object.keys(required), ...Object.keys(optional)])
  if (
    Object.keys(value).some(key => !allowedKeys.has(key)) ||
    Object.entries(required).some(
      ([key, validator]) =>
        !Object.prototype.hasOwnProperty.call(value, key) || !validator(value[key])
    ) ||
    Object.entries(optional).some(
      ([key, validator]) =>
        Object.prototype.hasOwnProperty.call(value, key) && !validator(value[key])
    )
  ) {
    throw new Error('Invalid trusted runtime message schema')
  }

  return copyRuntimeRecord(value, WORKER_LIMITS)
}

function parseWorkerRpcMessage(
  value: unknown,
  expectedType: WorkerRpcRuntimeMessage['type'] | KeyringWorkerRpcRuntimeMessage['type']
): Omit<KeyringWorkerRpcRuntimeMessage, 'type'> {
  const hasTransactionContext =
    isRuntimeRecord(value) && Object.prototype.hasOwnProperty.call(value, 'transactionContext')
  if (
    !isRuntimeRecord(value) ||
    !hasExactRuntimeKeys(
      value,
      hasTransactionContext
        ? ['type', 'method', 'payload', 'transactionContext']
        : ['type', 'method', 'payload']
    ) ||
    value.type !== expectedType ||
    typeof value.method !== 'string' ||
    value.method.length === 0 ||
    value.method.length > 128 ||
    value.method.trim() !== value.method ||
    !isRuntimeRecord(value.payload)
  ) {
    throw new Error('Invalid Worker RPC message')
  }

  if (value.method.startsWith('credential.birthday')) {
    const {
      network,
      accountIndex,
      mnemonic,
      walletId,
      globalUnlockEpoch,
      credentialGenerationId,
      record
    } = value.payload
    const query = value.method === 'credential.birthdayQuery'
    const open = value.method === 'credential.birthdayOpen'
    const register = value.method === 'credential.birthdayRegister'
    const importing = 'mnemonic' in value.payload
    const identity = importing
      ? ['mnemonic']
      : ['walletId', 'globalUnlockEpoch', 'credentialGenerationId']
    const fields = open ? ['record'] : register ? ['timestamp', 'height'] : ['timestamp']
    if (
      expectedType !== 'KEYRING_WORKER_RPC' ||
      !(query || open || register) ||
      !hasExactRuntimeKeys(value.payload, ['network', 'accountIndex', ...identity, ...fields]) ||
      !isNetworkMode(network) ||
      !isSoftwareAccountIndex(accountIndex) ||
      (importing
        ? register || accountIndex !== 0 || !isMnemonicPhrase(mnemonic)
        : !isShortString(walletId) ||
          !isShortString(globalUnlockEpoch) ||
          !isShortString(credentialGenerationId)) ||
      (!open && !isPositiveSafeInteger(value.payload.timestamp)) ||
      (register && !isPositiveBirthdayHeight(value.payload.height)) ||
      (open &&
        (!isRuntimeRecord(record) ||
          !hasExactRuntimeKeys(record, ['address', 'timestamp', 'signature', 'ciphertext']) ||
          !isShortString(record.address) ||
          !isPositiveSafeInteger(record.timestamp) ||
          !isShortString(record.signature) ||
          !isShortString(record.ciphertext)))
    ) {
      throw new Error('Invalid Birthday Registry request')
    }
  }

  if (
    value.method === 'credential.getBonsaiReceiveAddresses' ||
    value.method === 'credential.cancelBonsaiReceiveAddresses'
  ) {
    const probe = value.method === 'credential.getBonsaiReceiveAddresses'
    const { walletId, requestId, network, globalUnlockEpoch } = value.payload
    if (
      expectedType !== 'KEYRING_WORKER_RPC' ||
      !hasExactRuntimeKeys(
        value.payload,
        probe
          ? ['walletId', 'requestId', 'network', 'globalUnlockEpoch']
          : ['walletId', 'requestId']
      ) ||
      typeof walletId !== 'string' ||
      !/^[^\s\x00-\x1f\x7f]{1,256}$/.test(walletId) ||
      typeof requestId !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId) ||
      (probe &&
        (!isNetworkMode(network) ||
          !/^global-unlock:[^\s\x00-\x1f\x7f]+$/.test(parseGlobalUnlockEpoch(globalUnlockEpoch))))
    ) {
      throw new Error('Invalid Bonsai receive request')
    }
  }

  let transactionContext: ZcashTransactionContext | undefined
  if (hasTransactionContext) {
    const context = value.transactionContext
    if (
      expectedType !== 'KEYRING_WORKER_RPC' ||
      (value.method !== 'transaction.send' && value.method !== 'transaction.oneclick_shield') ||
      !isRuntimeRecord(context) ||
      !hasExactRuntimeKeys(context, ['accountKey', 'transactionId']) ||
      typeof context.accountKey !== 'string' ||
      context.accountKey.length === 0 ||
      context.accountKey.length > 256 ||
      typeof context.transactionId !== 'string' ||
      context.transactionId.length === 0 ||
      context.transactionId.length > 256
    ) {
      throw new Error('Invalid Worker RPC transaction context')
    }
    transactionContext = {
      accountKey: context.accountKey,
      transactionId: context.transactionId
    }
  }

  return {
    method: value.method,
    payload: copyRuntimeRecord(value.payload, WORKER_LIMITS),
    ...(transactionContext ? { transactionContext } : {})
  }
}

export function parseDAppApprovalResultMessage(
  value: unknown,
  expectedRequestId: string
): DAppApprovalResultMessage {
  if (!isRuntimeRecord(value)) throw new Error('Invalid approval result')

  const allowedKeys = new Set([
    'type',
    'requestId',
    'success',
    'marginalFeeZats',
    'feeQuoteId',
    'feeTier',
    'feeZats',
    'selectedIds',
    'selectedScopes',
    'transferPrivacyRevision',
    'inlineSigning'
  ])
  if (
    Object.keys(value).some(key => !allowedKeys.has(key)) ||
    value.type !== 'DAPP_APPROVAL_RESULT' ||
    value.requestId !== expectedRequestId ||
    typeof value.success !== 'boolean'
  ) {
    throw new Error('Invalid approval result')
  }
  if (
    value.marginalFeeZats !== undefined &&
    (!Number.isSafeInteger(value.marginalFeeZats) || (value.marginalFeeZats as number) <= 0)
  ) {
    throw new Error('Invalid approval fee')
  }
  if (
    (value.feeQuoteId !== undefined &&
      (typeof value.feeQuoteId !== 'string' ||
        value.feeQuoteId.length === 0 ||
        value.feeQuoteId.length > 256)) ||
    (value.feeTier !== undefined && value.feeTier !== 'standard' && value.feeTier !== 'fast')
  ) {
    throw new Error('Invalid approval fee quote')
  }
  if (
    value.feeZats !== undefined &&
    (!Number.isSafeInteger(value.feeZats) || (value.feeZats as number) <= 0)
  ) {
    throw new Error('Invalid approval fee')
  }
  if (
    value.transferPrivacyRevision !== undefined &&
    (!Number.isSafeInteger(value.transferPrivacyRevision) ||
      (value.transferPrivacyRevision as number) < 0)
  ) {
    throw new Error('Invalid transfer privacy revision')
  }
  if (
    value.selectedIds !== undefined &&
    (!Array.isArray(value.selectedIds) ||
      value.selectedIds.length > 100 ||
      value.selectedIds.some(id => typeof id !== 'string' || id.length === 0 || id.length > 256))
  ) {
    throw new Error('Invalid approval account selection')
  }
  let selectedScopes: Readonly<Record<string, readonly string[]>> | undefined
  if (value.selectedScopes !== undefined) {
    if (!isRuntimeRecord(value.selectedScopes) || Object.keys(value.selectedScopes).length > 16) {
      throw new Error('Invalid approval scope selection')
    }
    const parsed: Record<string, readonly string[]> = Object.create(null)
    for (const [scope, ids] of Object.entries(value.selectedScopes)) {
      if (
        FORBIDDEN_OBJECT_KEYS.has(scope) ||
        scope.length === 0 ||
        scope.length > 128 ||
        !Array.isArray(ids) ||
        ids.length > 100 ||
        ids.some(id => typeof id !== 'string' || id.length === 0 || id.length > 256) ||
        new Set(ids).size !== ids.length
      ) {
        throw new Error('Invalid approval scope selection')
      }
      parsed[scope] = Object.freeze([...(ids as string[])])
    }
    selectedScopes = Object.freeze(parsed)
  }
  if (
    value.inlineSigning !== undefined &&
    (value.success !== true || value.inlineSigning !== true)
  ) {
    throw new Error('Invalid approval result')
  }
  if (
    value.success === false &&
    (value.marginalFeeZats !== undefined ||
      value.feeQuoteId !== undefined ||
      value.feeTier !== undefined ||
      value.feeZats !== undefined ||
      value.selectedIds !== undefined ||
      value.selectedScopes !== undefined ||
      value.transferPrivacyRevision !== undefined ||
      value.inlineSigning !== undefined)
  ) {
    throw new Error('Rejected approval cannot include approval data')
  }

  return {
    type: 'DAPP_APPROVAL_RESULT',
    requestId: expectedRequestId,
    success: value.success,
    ...(value.marginalFeeZats === undefined
      ? {}
      : { marginalFeeZats: value.marginalFeeZats as number }),
    ...(value.feeQuoteId === undefined ? {} : { feeQuoteId: value.feeQuoteId as string }),
    ...(value.feeTier === undefined ? {} : { feeTier: value.feeTier as 'standard' | 'fast' }),
    ...(value.feeZats === undefined ? {} : { feeZats: value.feeZats as number }),
    ...(value.selectedIds === undefined
      ? {}
      : { selectedIds: Object.freeze([...(value.selectedIds as string[])]) }),
    ...(selectedScopes === undefined ? {} : { selectedScopes }),
    ...(value.transferPrivacyRevision === undefined
      ? {}
      : { transferPrivacyRevision: value.transferPrivacyRevision as number }),
    ...(value.inlineSigning === true ? { inlineSigning: true as const } : {})
  }
}

export function parseHardwareSignResultMessage(
  value: unknown,
  expectedRequestId: string
): HardwareSignResultMessage {
  if (!isRuntimeRecord(value)) throw new Error('Invalid hardware sign result')

  const allowedKeys = new Set(['type', 'requestId', 'success', 'txHash', 'error'])
  if (
    Object.keys(value).some(key => !allowedKeys.has(key)) ||
    value.type !== 'HW_SIGN_RESULT' ||
    value.requestId !== expectedRequestId ||
    typeof value.success !== 'boolean'
  ) {
    throw new Error('Invalid hardware sign result')
  }
  if (value.success) {
    if (
      typeof value.txHash !== 'string' ||
      value.txHash.length === 0 ||
      value.txHash.length > 256 ||
      value.error !== undefined
    ) {
      throw new Error('Invalid successful hardware sign result')
    }
    return {
      type: 'HW_SIGN_RESULT',
      requestId: expectedRequestId,
      success: true,
      txHash: value.txHash
    }
  }
  if (
    value.txHash !== undefined ||
    (value.error !== undefined && (typeof value.error !== 'string' || value.error.length > 1_024))
  ) {
    throw new Error('Invalid failed hardware sign result')
  }
  return {
    type: 'HW_SIGN_RESULT',
    requestId: expectedRequestId,
    success: false,
    ...(value.error === undefined ? {} : { error: value.error as string })
  }
}
