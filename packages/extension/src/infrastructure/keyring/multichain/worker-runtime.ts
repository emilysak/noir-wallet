import { hexToBytes } from '@noble/hashes/utils'
import {
  createTaskKeysFile,
  parseTaskKeysAccounts,
  TASK_KEYS_NETWORKS,
  taskKeyAddress
} from '@noir-wallet/bsc-trade'
import {
  KeyringError,
  KEYRING_COMMAND_PAYLOAD_LIMITS,
  KEYRING_MAX_UNLOCKED_CREDENTIALS,
  createKeyringCommandFailure,
  createKeyringCommandSuccess,
  isKeyringCommandExpired,
  parseKeyringCommand,
  type KeyringCommand,
  type KeyringCommandBinding,
  type KeyringCommandResult,
  type KeyringErrorCode
} from '@/core/keyring/ports'
import type { SigningCommandId } from '@/core/keyring/ports/signing'
import {
  adaptPreparedSigning,
  adaptSignedResult,
  parseSigningPreparePayload,
  type AdaptedPreparedSigning,
  type ParsedSigningPreparePayload,
  type PendingSigningKind
} from './signing-adapter'
import type { NearAttachedKeySigningMaterial, NearPeaSigningBinding } from './signing-adapter-near'
import type { SolanaPeaSigningPreparePayload } from './signing-adapter-solana'
import {
  assertExactKeys,
  assertRawBitcoinAccountMatches,
  assertRawDashAccountMatches,
  assertRawEd25519AccountMatches,
  assertRawEvmAccountMatches,
  globalPeaRequestJson,
  nearPeaRequestJson,
  MAX_BIP32_INDEX,
  MAX_TASK_PEA_LEGS,
  MAX_UINT64,
  parseRawBitcoinAccount,
  parseRawDashAccount,
  parseRawCreatedWallet,
  parseRawEncryptedVault,
  parseRawEd25519Account,
  parseRawEvmAccount,
  parseRawGlobalPeaAccount,
  parseRawNearPeaAccount,
  parseRawNearMlDsaAccessKey,
  parseRawExportedPrivateKey,
  parseRawSessionInfo,
  parseRawSolanaTaskPeaAccount,
  parseRawTaskPeaAccount,
  parseTaskPeaAppId,
  SOLANA_PEA_V2_CAPABILITIES,
  solanaTaskPeaRequestJson,
  taskPeaRequestJson,
  RAW_BITCOIN_ADDRESS_TYPES,
  readArray,
  readBoolean,
  readLiteral,
  readRecord,
  readSafeInteger,
  readString,
  type RawBitcoinAddressType,
  type RawBitcoinNetwork,
  type RawDerivedAccount,
  type RawDerivedBitcoinAccount,
  type RawDerivedDashAccount,
  type RawDerivedEd25519Account,
  type RawDerivedPeaAccount,
  type RawNearMlDsaAccessKey,
  type RawDerivedSolanaTaskPeaAccount,
  type RawPeaExecutionAccount,
  type RawPrivateKeyChainFamily,
  type RawWalletEngine
} from '@/core/keyring/protocol/raw-wallet-engine'
import { bindMultichainVaultPassword } from './password-binding'
import {
  createNearAttachedKeyMaterial as createAttachedKeyMaterial,
  importNearAttachedMnemonicMaterial as importAttachedMnemonicMaterial
} from '@/infrastructure/keyring/near-attached-keys/material'
import {
  openNearAttachedKeyVault,
  type NearAttachedKeyScheme
} from '@/infrastructure/keyring/near-attached-keys/slot'
import { deriveTaskPeaPrivateKey } from './task-pea-key'
import {
  deriveFourMemeAddress,
  fourMemeDerivationPath,
  signFourMemeMessage,
  signFourMemeTransaction,
  signFourMemeTypedData
} from './four-meme-key'
import { decryptMultichainVaultSeed } from './four-meme-vault'

const DEFAULT_MAX_PENDING_SIGNING = 64
const DEFAULT_SIGNING_TTL_MS = 5 * 60_000

export interface MultichainRuntimeCapabilities {
  readonly abiVersion: string
  readonly sourceCommit: string
  readonly capabilities: readonly string[]
}

export interface MultichainWorkerRuntimeOptions {
  readonly now?: () => number
  readonly createSigningCommandId?: () => string
  readonly maxSessions?: number
  readonly maxPendingSigning?: number
  readonly signingTtlMs?: number
}

interface CredentialSession {
  readonly keyDomainId: string
  readonly credentialGenerationId: string
  readonly globalUnlockEpoch: string
  readonly rawSessionId: number
  readonly kind: 'mnemonic' | 'private_key'
  readonly chainFamily?: RawPrivateKeyChainFamily
  readonly bitcoinNetwork?: RawBitcoinNetwork
}

interface PendingSigning {
  readonly commandId: SigningCommandId
  readonly keyDomainId: string
  readonly credentialGenerationId: string
  readonly globalUnlockEpoch: string
  readonly rawSessionId: number
  readonly rawRequestId: number
  readonly kind: PendingSigningKind
  readonly account:
    | RawDerivedAccount
    | RawDerivedBitcoinAccount
    | RawDerivedDashAccount
    | RawDerivedEd25519Account
    | RawDerivedPeaAccount
    | RawPeaExecutionAccount
    | RawNearMlDsaAccessKey
  readonly expiresAt: number
  readonly releaseSession: boolean
}

type SigningPayloads = {
  [Kind in PendingSigningKind]: Extract<ParsedSigningPreparePayload, { kind: Kind }>
}

type ConfirmSigningMethod = Extract<keyof RawWalletEngine, `confirm${string}`>

interface RawSigningPreparation {
  readonly raw: unknown
  readonly bitcoinAccount?: RawDerivedBitcoinAccount
  readonly dashAccount?: RawDerivedDashAccount
  readonly nearPeaBinding?: NearPeaSigningBinding
  readonly solanaPeaAccount?: RawDerivedSolanaTaskPeaAccount
}

interface SigningPrepareContext {
  readonly runtime: MultichainWorkerRuntime
  readonly engine: RawWalletEngine
  readonly command: KeyringCommand
  readonly session: CredentialSession
  readonly invoke: <Result>(prepare: () => Result) => Result
}

type SigningOperations = {
  readonly [Kind in PendingSigningKind]: {
    readonly prepare: (
      payload: SigningPayloads[Kind],
      context: SigningPrepareContext
    ) => RawSigningPreparation
    readonly confirm: ConfirmSigningMethod
  }
}

function readPositiveInteger(value: number | undefined, fallback: number, maximum: number): number {
  const resolved = value ?? fallback
  if (!Number.isSafeInteger(resolved) || resolved <= 0 || resolved > maximum) {
    throw new KeyringError('INVALID_COMMAND')
  }
  return resolved
}

function defaultSigningCommandId(): string {
  if (typeof crypto.randomUUID !== 'function') throw new KeyringError('INTERNAL_ERROR')
  return `signing-command:${crypto.randomUUID()}`
}

function parseSecret(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > KEYRING_COMMAND_PAYLOAD_LIMITS.maxStringBytes
  ) {
    throw new KeyringError('INVALID_CREDENTIAL')
  }
  return value
}

function parseInput<T>(parse: () => T, code: KeyringErrorCode = 'INVALID_COMMAND'): T {
  try {
    return parse()
  } catch (error) {
    if (error instanceof KeyringError) throw error
    throw new KeyringError(code)
  }
}

function parseMnemonic(value: unknown): string {
  const mnemonic = readString(value, 'mnemonic', 512)
  const words = mnemonic.split(' ')
  if ((words.length !== 12 && words.length !== 24) || words.some(word => word.length === 0)) {
    throw new KeyringError('INVALID_CREDENTIAL')
  }
  return mnemonic
}

function requireCredentialBinding(
  command: KeyringCommand
): Extract<KeyringCommandBinding, { kind: 'credential' }> {
  if (command.binding.kind !== 'credential') throw new KeyringError('INVALID_COMMAND')
  return command.binding
}

function matchesBinding(
  value: CredentialSession | PendingSigning,
  binding: Extract<KeyringCommandBinding, { kind: 'credential' }>
): boolean {
  return (
    value.keyDomainId === binding.keyDomainId &&
    value.credentialGenerationId === binding.credentialGenerationId &&
    value.globalUnlockEpoch === binding.globalUnlockEpoch
  )
}

function readSigningCommandId(value: unknown): SigningCommandId {
  const parsed = readString(value, 'signingCommandId', 128)
  if (!parsed.startsWith('signing-command:')) throw new KeyringError('INVALID_COMMAND')
  return parsed as SigningCommandId
}

function isRawError(value: unknown): value is { readonly code: string; readonly message: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    Object.keys(record).length === 2 &&
    typeof record.code === 'string' &&
    typeof record.message === 'string'
  )
}

function mapRawError(error: unknown, operation: KeyringCommand['operation']): KeyringError {
  if (!isRawError(error)) return new KeyringError('INTERNAL_ERROR')
  const inputCode: KeyringErrorCode =
    operation === 'signing.prepare' ? 'UNSUPPORTED_PAYLOAD' : 'INVALID_COMMAND'
  const mappings: Partial<Record<string, KeyringErrorCode>> = {
    invalid_mnemonic: 'INVALID_CREDENTIAL',
    invalid_private_key: 'INVALID_CREDENTIAL',
    invalid_word_count: 'INVALID_CREDENTIAL',
    invalid_chain_id: 'UNSUPPORTED_CHAIN',
    unsupported_chain: 'UNSUPPORTED_CHAIN',
    key_scope_mismatch: 'UNSUPPORTED_CHAIN',
    invalid_derivation_path: inputCode,
    invalid_input: inputCode,
    invalid_password_or_vault: 'INVALID_CREDENTIAL',
    unsupported_vault: 'INVALID_CREDENTIAL',
    session_not_found: 'CREDENTIAL_LOCKED',
    request_not_found: 'SIGNING_COMMAND_NOT_FOUND',
    wrong_request_type: 'SIGNING_COMMAND_CONFLICT',
    crypto_error: 'INTERNAL_ERROR',
    serialization_error: 'INTERNAL_ERROR',
    random_error: 'INTERNAL_ERROR'
  }
  const code: KeyringErrorCode = mappings[error.code] ?? 'INTERNAL_ERROR'
  return new KeyringError(code)
}

function callRaw<T>(
  command: KeyringCommand,
  operation: () => unknown,
  parse: (value: unknown) => T
): T {
  let raw: unknown
  try {
    raw = operation()
  } catch (error) {
    throw mapRawError(error, command.operation)
  }
  try {
    return parse(raw)
  } catch {
    throw new KeyringError('INVALID_RESPONSE')
  }
}

function peaSigningRequestJson(
  payload: Readonly<{ readonly addressIndex: number; readonly appId?: string }>
): string {
  return payload.appId === undefined
    ? globalPeaRequestJson(payload.addressIndex)
    : taskPeaRequestJson(payload.addressIndex, payload.appId)
}

function parseAccountDerivation(value: unknown):
  | {
      readonly family: 'pea'
      readonly addressIndex: number
    }
  | {
      readonly family: 'near-pea'
      readonly accountIndex: number
    }
  | {
      readonly family: 'task-pea'
      readonly addressIndex: number
      readonly appIds: readonly string[]
    }
  | {
      readonly family: 'solana-task-pea'
      readonly accountIndex: number
      readonly appIds: readonly string[]
    }
  | {
      readonly family: 'evm'
      readonly chainId: string
      readonly addressIndex: number
    }
  | {
      readonly family: 'bitcoin'
      readonly batch: false
      readonly chainId: string
      readonly addressType: RawBitcoinAddressType
      readonly accountIndex: number
      readonly change: boolean
      readonly addressIndex: number
    }
  | {
      readonly family: 'bitcoin'
      readonly batch: true
      readonly chainId: string
      readonly addressType: RawBitcoinAddressType
      readonly accountIndex: number
      readonly change: boolean
      readonly startAddressIndex: number
      readonly count: number
    }
  | {
      readonly family: 'solana'
      readonly chainId: string
      readonly accountIndex: number
    }
  | {
      readonly family: 'near'
      readonly chainId: string
      readonly accountIndex: number
    }
  | {
      readonly family: 'near-ml-dsa-65'
      readonly chainId: string
      readonly accountIndex: number
    }
  | {
      readonly family: 'dash'
      readonly batch: false
      readonly chainId: string
      readonly accountIndex: number
      readonly change: boolean
      readonly addressIndex: number
    }
  | {
      readonly family: 'dash'
      readonly batch: true
      readonly chainId: string
      readonly accountIndex: number
      readonly change: boolean
      readonly startAddressIndex: number
      readonly count: number
    } {
  const record = readRecord(value, 'account.derive-public payload')
  const family = readLiteral(
    record.family,
    [
      'evm',
      'pea',
      'near-pea',
      'task-pea',
      'solana-task-pea',
      'bitcoin',
      'dash',
      'solana',
      'near',
      'near-ml-dsa-65'
    ],
    'account family'
  )
  if (family === 'evm') {
    assertExactKeys(record, ['family', 'chainId', 'addressIndex'], [], 'derive payload')
    const chainId = readString(record.chainId, 'chainId', 64)
    if (!/^eip155:(?:0|[1-9][0-9]*)$/.test(chainId)) {
      throw new KeyringError('UNSUPPORTED_CHAIN')
    }
    if (BigInt(chainId.slice('eip155:'.length)) > MAX_UINT64) {
      throw new KeyringError('UNSUPPORTED_CHAIN')
    }
    return Object.freeze({
      family,
      chainId,
      addressIndex: readSafeInteger(record.addressIndex, 'addressIndex', MAX_BIP32_INDEX)
    })
  }
  if (family === 'solana') {
    assertExactKeys(record, ['family', 'chainId', 'accountIndex'], [], 'derive payload')
    const chainId = readString(record.chainId, 'chainId', 64)
    if (!/^solana:[1-9A-HJ-NP-Za-km-z]{32}$/.test(chainId)) {
      throw new KeyringError('UNSUPPORTED_CHAIN')
    }
    return Object.freeze({
      family,
      chainId,
      accountIndex: readSafeInteger(record.accountIndex, 'accountIndex', MAX_BIP32_INDEX)
    })
  }
  if (family === 'near') {
    assertExactKeys(record, ['family', 'chainId', 'accountIndex'], [], 'derive payload')
    const chainId = readString(record.chainId, 'chainId', 64)
    if (chainId !== 'near:mainnet' && chainId !== 'near:testnet') {
      throw new KeyringError('UNSUPPORTED_CHAIN')
    }
    return Object.freeze({
      family,
      chainId,
      accountIndex: readSafeInteger(record.accountIndex, 'accountIndex', MAX_BIP32_INDEX)
    })
  }
  if (family === 'dash') {
    const batch = !Object.prototype.hasOwnProperty.call(record, 'addressIndex')
    assertExactKeys(
      record,
      batch
        ? ['family', 'chainId', 'accountIndex', 'change', 'startAddressIndex', 'count']
        : ['family', 'chainId', 'accountIndex', 'change', 'addressIndex'],
      [],
      'derive payload'
    )
    const chainId = readString(record.chainId, 'chainId', 64)
    if (
      chainId !== 'bip122:00000ffd590b1485b3caadc19b22e637' &&
      chainId !== 'bip122:00000bafbc94add76cb75e2ec9289483'
    ) {
      throw new KeyringError('UNSUPPORTED_CHAIN')
    }
    const common = {
      family,
      chainId,
      accountIndex: readSafeInteger(record.accountIndex, 'accountIndex', MAX_BIP32_INDEX),
      change: readBoolean(record.change, 'change')
    } as const
    if (!batch) {
      return Object.freeze({
        ...common,
        batch: false as const,
        addressIndex: readSafeInteger(record.addressIndex, 'addressIndex', MAX_BIP32_INDEX)
      })
    }
    const startAddressIndex = readSafeInteger(
      record.startAddressIndex,
      'startAddressIndex',
      MAX_BIP32_INDEX
    )
    const count = readSafeInteger(record.count, 'count', 1_000)
    if (count === 0 || startAddressIndex > MAX_BIP32_INDEX - (count - 1)) {
      throw new Error('Invalid Dash derivation batch')
    }
    return Object.freeze({ ...common, batch: true as const, startAddressIndex, count })
  }
  if (family === 'near-ml-dsa-65') {
    assertExactKeys(record, ['family', 'chainId', 'accountIndex'], [], 'derive payload')
    const chainId = readString(record.chainId, 'chainId', 64)
    if (chainId !== 'near:mainnet' && chainId !== 'near:testnet') {
      throw new KeyringError('UNSUPPORTED_CHAIN')
    }
    return Object.freeze({
      family,
      chainId,
      accountIndex: readSafeInteger(record.accountIndex, 'accountIndex', MAX_BIP32_INDEX)
    })
  }
  if (family === 'pea') {
    assertExactKeys(record, ['family', 'addressIndex'], [], 'derive payload')
    return Object.freeze({
      family,
      addressIndex: readSafeInteger(record.addressIndex, 'addressIndex', MAX_BIP32_INDEX)
    })
  }
  if (family === 'near-pea') {
    assertExactKeys(record, ['family', 'accountIndex'], [], 'derive payload')
    return Object.freeze({
      family,
      accountIndex: readSafeInteger(record.accountIndex, 'accountIndex', MAX_BIP32_INDEX)
    })
  }
  if (family === 'task-pea' || family === 'solana-task-pea') {
    const parentKey = family === 'task-pea' ? 'addressIndex' : 'accountIndex'
    assertExactKeys(record, ['family', parentKey, 'appIds'], [], 'derive payload')
    const appIds = readArray(
      record.appIds,
      'appIds',
      (appId, index) => parseTaskPeaAppId(appId, `appIds[${index}]`),
      MAX_TASK_PEA_LEGS
    )
    if (appIds.length === 0 || new Set(appIds).size !== appIds.length) {
      throw new Error('Task PEA appIds must be non-empty and unique')
    }
    const parentIndex = readSafeInteger(record[parentKey], parentKey, MAX_BIP32_INDEX)
    return family === 'task-pea'
      ? Object.freeze({ family, addressIndex: parentIndex, appIds })
      : Object.freeze({ family, accountIndex: parentIndex, appIds })
  }
  const batch = !Object.prototype.hasOwnProperty.call(record, 'addressIndex')
  assertExactKeys(
    record,
    batch
      ? ['family', 'chainId', 'addressType', 'accountIndex', 'change', 'startAddressIndex', 'count']
      : ['family', 'chainId', 'addressType', 'accountIndex', 'change', 'addressIndex'],
    [],
    'derive payload'
  )
  const chainId = readString(record.chainId, 'chainId', 64)
  if (
    chainId !== 'bip122:000000000019d6689c085ae165831e93' &&
    chainId !== 'bip122:000000000933ea01ad0ee984209779ba'
  ) {
    throw new KeyringError('UNSUPPORTED_CHAIN')
  }
  const common = {
    family,
    chainId,
    addressType: readLiteral(record.addressType, RAW_BITCOIN_ADDRESS_TYPES, 'addressType'),
    accountIndex: readSafeInteger(record.accountIndex, 'accountIndex', MAX_BIP32_INDEX),
    change: readBoolean(record.change, 'change')
  } as const
  if (!batch) {
    return Object.freeze({
      ...common,
      batch: false as const,
      addressIndex: readSafeInteger(record.addressIndex, 'addressIndex', MAX_BIP32_INDEX)
    })
  }
  const startAddressIndex = readSafeInteger(
    record.startAddressIndex,
    'startAddressIndex',
    MAX_BIP32_INDEX
  )
  const count = readSafeInteger(record.count, 'count', 1_000)
  if (count === 0 || startAddressIndex > MAX_BIP32_INDEX - (count - 1)) {
    throw new Error('Invalid Bitcoin derivation batch')
  }
  return Object.freeze({ ...common, batch: true as const, startAddressIndex, count })
}

function publicAccount(
  chainId: string,
  account:
    | RawDerivedAccount
    | RawDerivedBitcoinAccount
    | RawDerivedDashAccount
    | RawDerivedEd25519Account,
  purpose: 'identity' | 'receive' | 'change'
) {
  const addressScheme =
    account.addressScheme === 'dash_p2pkh' ? 'dash-p2pkh' : account.addressScheme
  return Object.freeze({
    chainId,
    derivation: Object.freeze({
      scheme: account.derivationScheme,
      path: account.derivationPath
    }),
    identity: Object.freeze({ kind: 'account-identifier', value: account.address }),
    addresses: Object.freeze([
      Object.freeze({
        value: account.address,
        scheme: addressScheme,
        purpose,
        derivation: Object.freeze({
          scheme: account.derivationScheme,
          path: account.derivationPath
        })
      })
    ]),
    publicKey: account.publicKey,
    ...('masterFingerprint' in account
      ? {
          masterFingerprint: account.masterFingerprint,
          scriptPubKey: account.scriptPubKey,
          ...('redeemScript' in account && account.redeemScript !== undefined
            ? { redeemScript: account.redeemScript }
            : {})
        }
      : {})
  })
}

export class MultichainWorkerRuntime {
  private static readonly signingOperations: SigningOperations = {
    'evm-transaction': {
      prepare: (payload, { engine, session, invoke }) => ({
        raw: invoke(() =>
          engine.prepareEvmTransaction(
            session.rawSessionId,
            payload.chainId,
            payload.addressIndex,
            payload.transaction
          )
        )
      }),
      confirm: 'confirmEvmTransaction'
    },
    'pea-evm-transaction': {
      prepare: (payload, { engine, session, invoke }) => ({
        raw: invoke(() =>
          engine.preparePeaEvmTransaction(
            session.rawSessionId,
            peaSigningRequestJson(payload),
            payload.chainId,
            payload.transaction
          )
        )
      }),
      confirm: 'confirmEvmTransaction'
    },
    'evm-personal-message': {
      prepare: (payload, { engine, session, invoke }) => ({
        raw: invoke(() =>
          engine.prepareEvmPersonalMessage(
            session.rawSessionId,
            payload.chainId,
            payload.addressIndex,
            payload.message
          )
        )
      }),
      confirm: 'confirmEvmPersonalMessage'
    },
    'pea-evm-personal-message': {
      prepare: (payload, { engine, session, invoke }) => ({
        raw: invoke(() =>
          engine.preparePeaEvmPersonalMessage(
            session.rawSessionId,
            peaSigningRequestJson(payload),
            payload.message
          )
        )
      }),
      confirm: 'confirmEvmPersonalMessage'
    },
    'evm-typed-data': {
      prepare: (payload, { engine, session, invoke }) => ({
        raw: invoke(() =>
          engine.prepareEvmTypedData(
            session.rawSessionId,
            payload.chainId,
            payload.addressIndex,
            payload.typedDataJson
          )
        )
      }),
      confirm: 'confirmEvmTypedData'
    },
    'pea-evm-typed-data': {
      prepare: (payload, { engine, session, invoke }) => ({
        raw: invoke(() =>
          engine.preparePeaEvmTypedData(
            session.rawSessionId,
            peaSigningRequestJson(payload),
            payload.chainId,
            payload.typedDataJson
          )
        )
      }),
      confirm: 'confirmEvmTypedData'
    },
    'bitcoin-psbt': {
      prepare: (payload, { engine, command, session, invoke }) =>
        invoke(() => {
          const bitcoinAccount = callRaw(
            command,
            () =>
              engine.deriveBitcoinAccount(
                session.rawSessionId,
                payload.chainId,
                payload.addressType,
                payload.accountIndex,
                false,
                0
              ),
            value => {
              const account = parseRawBitcoinAccount(value)
              assertRawBitcoinAccountMatches(
                account,
                payload.chainId,
                payload.addressType,
                payload.accountIndex,
                false,
                0,
                session.kind === 'private_key'
              )
              return account
            }
          )
          const raw = engine.prepareBitcoinPsbt(
            session.rawSessionId,
            payload.chainId,
            payload.addressType,
            payload.accountIndex,
            payload.psbt
          )
          return { raw, bitcoinAccount }
        }),
      confirm: 'confirmBitcoinPsbt'
    },
    'bitcoin-bip322-message': {
      prepare: (payload, { engine, session, invoke }) => ({
        raw: invoke(() =>
          engine.prepareBitcoinMessage(session.rawSessionId, {
            chainId: payload.chainId,
            addressType: payload.addressType,
            accountIndex: payload.accountIndex,
            change: payload.change,
            addressIndex: payload.addressIndex,
            message: payload.message
          })
        )
      }),
      confirm: 'confirmBitcoinMessage'
    },
    'dash-psbt': {
      prepare: (payload, { runtime, engine, command, session, invoke }) =>
        invoke(() => {
          runtime.requireCapabilities('dash.psbt-v0.sign')
          const dashAccount = callRaw(
            command,
            () =>
              engine.deriveDashAccount(
                session.rawSessionId,
                payload.chainId,
                payload.accountIndex,
                false,
                0
              ),
            value => {
              const account = parseRawDashAccount(value)
              assertRawDashAccountMatches(account, payload.chainId, payload.accountIndex, false, 0)
              return account
            }
          )
          const raw = engine.prepareDashPsbt(
            session.rawSessionId,
            payload.chainId,
            payload.accountIndex,
            payload.psbt
          )
          return { raw, dashAccount }
        }),
      confirm: 'confirmDashPsbt'
    },
    'solana-transaction': {
      prepare: (payload, { engine, session, invoke }) => ({
        raw: invoke(() =>
          engine.prepareSolanaTransaction(
            session.rawSessionId,
            payload.chainId,
            payload.accountIndex,
            payload.transaction
          )
        )
      }),
      confirm: 'confirmSolanaTransaction'
    },
    'solana-message': {
      prepare: (payload, { engine, session, invoke }) => ({
        raw: invoke(() =>
          engine.prepareSolanaMessage(
            session.rawSessionId,
            payload.chainId,
            payload.accountIndex,
            payload.message
          )
        )
      }),
      confirm: 'confirmSolanaMessage'
    },
    'pea-solana-transaction': {
      prepare: (payload, { runtime, command, session, invoke }) => {
        const solanaPea = runtime.prepareSolanaPeaSigning(command, session.rawSessionId, payload)
        return { raw: invoke(solanaPea.prepare), solanaPeaAccount: solanaPea.account }
      },
      confirm: 'confirmSolanaTransaction'
    },
    'pea-solana-message': {
      prepare: (payload, { runtime, command, session, invoke }) => {
        const solanaPea = runtime.prepareSolanaPeaSigning(command, session.rawSessionId, payload)
        return { raw: invoke(solanaPea.prepare), solanaPeaAccount: solanaPea.account }
      },
      confirm: 'confirmSolanaMessage'
    },
    'near-transaction': {
      prepare: (payload, { engine, session, invoke }) => ({
        raw: invoke(() =>
          payload.scheme === 'ml-dsa-65'
            ? engine.prepareNearMlDsa65Transaction(session.rawSessionId, payload.transaction)
            : engine.prepareNearTransaction(session.rawSessionId, payload.transaction)
        )
      }),
      confirm: 'confirmNearTransaction'
    },
    'near-nep413-message': {
      prepare: (payload, { engine, session, invoke }) => ({
        raw: invoke(() =>
          payload.scheme === 'ml-dsa-65'
            ? engine.prepareNearMlDsa65Message(session.rawSessionId, payload.request)
            : engine.prepareNearMessage(session.rawSessionId, payload.request)
        )
      }),
      confirm: 'confirmNearMessage'
    },
    'near-delegate-action': {
      prepare: (payload, { engine, session, invoke }) => ({
        raw: invoke(() =>
          payload.scheme === 'ml-dsa-65'
            ? engine.prepareNearMlDsa65DelegateAction(session.rawSessionId, payload.delegateAction)
            : engine.prepareNearDelegateAction(session.rawSessionId, payload.delegateAction)
        )
      }),
      confirm: 'confirmNearDelegateAction'
    },
    'pea-near-transaction': {
      prepare: (payload, { runtime, engine, command, session, invoke }) => {
        const nearPeaBinding = runtime.bindNearPeaSigning(command, session, payload)
        const raw = invoke(() =>
          engine.preparePeaNearTransaction(
            session.rawSessionId,
            nearPeaRequestJson(payload.accountIndex),
            payload.transaction
          )
        )
        return { raw, nearPeaBinding }
      },
      confirm: 'confirmNearTransaction'
    },
    'pea-near-message': {
      prepare: (payload, { runtime, engine, command, session, invoke }) => {
        const nearPeaBinding = runtime.bindNearPeaSigning(command, session, payload)
        const raw = invoke(() =>
          engine.preparePeaNearMessage(
            session.rawSessionId,
            nearPeaRequestJson(payload.accountIndex),
            payload.request
          )
        )
        return { raw, nearPeaBinding }
      },
      confirm: 'confirmNearMessage'
    }
  }

  private readonly now: () => number
  private readonly createSigningCommandId: () => string
  private readonly maxSessions: number
  private readonly maxPendingSigning: number
  private readonly signingTtlMs: number
  private readonly sessions = new Map<string, CredentialSession>()
  private readonly pending = new Map<SigningCommandId, PendingSigning>()
  private disposed = false

  constructor(
    private readonly engine: RawWalletEngine,
    private readonly runtimeCapabilities: MultichainRuntimeCapabilities,
    options: MultichainWorkerRuntimeOptions = {}
  ) {
    this.now = options.now ?? Date.now
    this.createSigningCommandId = options.createSigningCommandId ?? defaultSigningCommandId
    this.maxSessions = readPositiveInteger(
      options.maxSessions,
      KEYRING_MAX_UNLOCKED_CREDENTIALS,
      KEYRING_MAX_UNLOCKED_CREDENTIALS
    )
    this.maxPendingSigning = readPositiveInteger(
      options.maxPendingSigning,
      DEFAULT_MAX_PENDING_SIGNING,
      1_024
    )
    this.signingTtlMs = readPositiveInteger(
      options.signingTtlMs,
      DEFAULT_SIGNING_TTL_MS,
      30 * 60_000
    )
  }

  async execute(input: unknown): Promise<KeyringCommandResult> {
    const command = parseKeyringCommand(input)
    if (this.disposed) return createKeyringCommandFailure(command.commandId, 'WORKER_UNAVAILABLE')
    if (isKeyringCommandExpired(command, this.now())) {
      return createKeyringCommandFailure(command.commandId, 'COMMAND_TIMEOUT')
    }
    if (command.operation !== 'signing.confirm') this.purgeExpiredSigning()

    try {
      const value = await this.executeCommand(command)
      if (isKeyringCommandExpired(command, this.now())) {
        return createKeyringCommandFailure(command.commandId, 'COMMAND_TIMEOUT')
      }
      return createKeyringCommandSuccess(command.commandId, value)
    } catch (error) {
      const code = error instanceof KeyringError ? error.code : 'INTERNAL_ERROR'
      return createKeyringCommandFailure(command.commandId, code)
    }
  }

  createNearAttachedKeyMaterial(input: {
    readonly password: string
    readonly scheme: NearAttachedKeyScheme
    readonly chainId: 'near:mainnet' | 'near:testnet'
  }) {
    if (this.disposed) throw new KeyringError('WORKER_UNAVAILABLE')
    return createAttachedKeyMaterial(this.engine, input)
  }

  importNearAttachedMnemonicMaterial(input: {
    readonly password: string
    readonly mnemonic: string
    readonly chainId: 'near:mainnet' | 'near:testnet'
  }) {
    if (this.disposed) throw new KeyringError('WORKER_UNAVAILABLE')
    return importAttachedMnemonicMaterial(this.engine, input)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.lockAll()
    this.engine.free()
  }

  private async executeCommand(command: KeyringCommand): Promise<unknown> {
    switch (command.operation) {
      case 'capabilities.get':
        parseInput(() => assertExactKeys(readRecord(command.payload, 'payload'), [], [], 'payload'))
        return Object.freeze({
          abiVersion: this.runtimeCapabilities.abiVersion,
          sourceCommit: this.runtimeCapabilities.sourceCommit,
          capabilities: Object.freeze([...this.runtimeCapabilities.capabilities])
        })
      case 'credential.create':
        return this.createCredential(command)
      case 'credential.import':
        return this.importCredential(command)
      case 'credential.import-private-key':
        return this.importPrivateKey(command)
      case 'credential.export-private-key':
        return this.exportPrivateKey(command)
      case 'credential.export-task-keys':
        return this.exportTaskKeys(command)
      case 'credential.rewrap-private-key':
        return this.rewrapPrivateKey(command)
      case 'credential.unlock':
        return this.unlockCredential(command)
      case 'credential.lock':
        return this.lockCredential(command)
      case 'credential.lock-all':
        parseInput(() => assertExactKeys(readRecord(command.payload, 'payload'), [], [], 'payload'))
        this.lockAll()
        return Object.freeze({ state: 'locked' })
      case 'credential.get-state':
        return this.getCredentialState(command)
      case 'account.derive-public':
        return this.derivePublicAccount(command)
      case 'near.attached-key.create':
        return this.createAttachedNearKey(command)
      case 'account.derive-four-meme':
        return this.deriveFourMemeAccount(command)
      case 'signing.prepare':
        return this.prepareSigning(command)
      case 'signing.confirm':
        return this.confirmSigning(command)
      case 'signing.sign-four-meme':
        return this.signFourMeme(command)
      case 'signing.verify':
        return this.verifySigning(command)
      case 'signing.cancel':
        return this.cancelSigning(command)
      case 'signing.cancel-all':
        return this.cancelAllSigning(command)
      case 'command.cancel':
        return this.cancelProductCommand(command)
      case 'identity.get-public':
        throw new KeyringError('UNSUPPORTED_OPERATION')
    }
  }

  private async createCredential(command: KeyringCommand) {
    requireCredentialBinding(command)
    const { wordCount, password } = parseInput(() => {
      const payload = readRecord(command.payload, 'credential.create payload')
      assertExactKeys(payload, ['wordCount', 'password'], [], 'credential.create payload')
      return {
        wordCount: readLiteral(payload.wordCount, [12, 24], 'wordCount'),
        password: parseSecret(payload.password)
      }
    })
    const vaultPassword = await bindMultichainVaultPassword(password)
    return callRaw(
      command,
      () => this.engine.createWallet(wordCount, vaultPassword, ''),
      parseRawCreatedWallet
    )
  }

  private async importCredential(command: KeyringCommand) {
    requireCredentialBinding(command)
    const { mnemonic, password } = parseInput(() => {
      const payload = readRecord(command.payload, 'credential.import payload')
      assertExactKeys(payload, ['mnemonic', 'password'], [], 'credential.import payload')
      return {
        mnemonic: parseMnemonic(payload.mnemonic),
        password: parseSecret(payload.password)
      }
    }, 'INVALID_CREDENTIAL')
    const vaultPassword = await bindMultichainVaultPassword(password)
    return callRaw(
      command,
      () => this.engine.importWallet(mnemonic, vaultPassword, ''),
      parseRawEncryptedVault
    )
  }

  private async importPrivateKey(command: KeyringCommand) {
    requireCredentialBinding(command)
    const payload = parseInput(() => {
      const value = readRecord(command.payload, 'credential.import-private-key payload')
      assertExactKeys(
        value,
        ['privateKey', 'password', 'chainFamily'],
        ['bitcoinNetwork', 'chainId', 'returnPublicKey'],
        'credential.import-private-key payload'
      )
      const chainFamily = readLiteral(
        value.chainFamily,
        ['eip155', 'bip122', 'solana', 'near'],
        'chainFamily'
      )
      const bitcoinNetwork =
        value.bitcoinNetwork === undefined
          ? undefined
          : readLiteral(value.bitcoinNetwork, ['mainnet', 'testnet'], 'bitcoinNetwork')
      if (
        (chainFamily !== 'bip122' && bitcoinNetwork !== undefined) ||
        (chainFamily === 'bip122' && bitcoinNetwork === undefined)
      ) {
        throw new KeyringError('INVALID_CREDENTIAL')
      }
      const returnPublicKey = value.returnPublicKey === true
      const chainId =
        value.chainId === undefined
          ? undefined
          : readLiteral(value.chainId, ['near:mainnet', 'near:testnet'], 'chainId')
      if (
        returnPublicKey !== (chainId !== undefined) ||
        (returnPublicKey && chainFamily !== 'near')
      ) {
        throw new KeyringError('INVALID_CREDENTIAL')
      }
      return Object.freeze({
        privateKey: parseSecret(value.privateKey),
        password: parseSecret(value.password),
        chainFamily,
        ...(bitcoinNetwork === undefined ? {} : { bitcoinNetwork }),
        ...(chainId === undefined ? {} : { chainId })
      })
    }, 'INVALID_CREDENTIAL')
    const vaultPassword = await bindMultichainVaultPassword(payload.password)
    const vault = callRaw(
      command,
      () =>
        this.engine.importPrivateKey(
          {
            privateKey: payload.privateKey,
            chainFamily: payload.chainFamily,
            ...(payload.bitcoinNetwork === undefined
              ? {}
              : { bitcoinNetwork: payload.bitcoinNetwork })
          },
          vaultPassword
        ),
      parseRawEncryptedVault
    )
    if (payload.chainId === undefined) return vault
    return this.publicKeyForImportedVault(
      command,
      vault,
      vaultPassword,
      payload.chainId,
      payload.privateKey
    )
  }

  private async createAttachedNearKey(command: KeyringCommand) {
    if (command.binding.kind !== 'unbound') throw new KeyringError('INVALID_COMMAND')
    const input = parseInput(() => {
      const payload = readRecord(command.payload, 'near.attached-key.create payload')
      assertExactKeys(
        payload,
        ['password', 'chainId'],
        ['scheme', 'mnemonic'],
        'near.attached-key.create payload'
      )
      const chainId = readLiteral(payload.chainId, ['near:mainnet', 'near:testnet'], 'chainId')
      const password = parseSecret(payload.password)
      if (payload.mnemonic !== undefined) {
        return {
          password,
          chainId,
          mnemonic: parseMnemonic(payload.mnemonic)
        }
      }
      return {
        password,
        chainId,
        scheme: readLiteral(payload.scheme, ['ed25519', 'ml-dsa-65'], 'scheme')
      }
    }, 'INVALID_CREDENTIAL')
    try {
      if (input.mnemonic !== undefined) {
        const keys = await this.importNearAttachedMnemonicMaterial({
          password: input.password,
          chainId: input.chainId,
          mnemonic: input.mnemonic
        })
        return Object.freeze({ keys })
      }
      const created = await this.createNearAttachedKeyMaterial(input)
      return Object.freeze({
        words: created.words,
        publicKey: created.publicKey,
        vault: created.vault
      })
    } catch (error) {
      if (error instanceof KeyringError) throw error
      throw new KeyringError('INTERNAL_ERROR')
    }
  }

  private publicKeyForImportedVault(
    command: KeyringCommand,
    vault: ReturnType<typeof parseRawEncryptedVault>,
    vaultPassword: string,
    chainId: 'near:mainnet' | 'near:testnet',
    privateKey: string
  ) {
    const rawSession = callRaw(
      command,
      () => this.engine.unlock(vault, vaultPassword),
      parseRawSessionInfo
    )
    try {
      if (rawSession.kind !== 'private_key' || rawSession.chainFamily !== 'near') {
        throw new KeyringError('INVALID_CREDENTIAL')
      }
      if (privateKey.startsWith('ml-dsa-65:')) {
        const accessKey = callRaw(
          command,
          () => this.engine.deriveNearMlDsa65Key(rawSession.sessionId, chainId, 0),
          parseRawNearMlDsaAccessKey
        )
        return Object.freeze({
          vault,
          scheme: 'ml-dsa-65' as const,
          publicKey: accessKey.publicKey,
          publicKeyHash: accessKey.publicKeyHash
        })
      }
      const account = callRaw(
        command,
        () => this.engine.deriveNearAccount(rawSession.sessionId, chainId, 0),
        value => {
          const derived = parseRawEd25519Account(value, 'near')
          assertRawEd25519AccountMatches(derived, 'near', chainId, 0, true)
          return derived
        }
      )
      return Object.freeze({
        vault,
        scheme: 'ed25519' as const,
        publicKey: account.publicKey
      })
    } finally {
      this.releaseRawSession(rawSession.sessionId)
    }
  }

  private exportUnlockedVault(
    command: KeyringCommand,
    vault: ReturnType<typeof parseRawEncryptedVault>,
    vaultPassword: string,
    request: unknown
  ) {
    const rawSession = callRaw(
      command,
      () => this.engine.unlock(vault, vaultPassword),
      parseRawSessionInfo
    )
    try {
      if (rawSession.kind !== 'private_key' || rawSession.chainFamily !== 'near') {
        throw new KeyringError('INVALID_CREDENTIAL')
      }
      return callRaw(
        command,
        () => this.engine.exportPrivateKey(rawSession.sessionId, vault, vaultPassword, request),
        parseRawExportedPrivateKey
      )
    } finally {
      this.releaseRawSession(rawSession.sessionId)
    }
  }

  private verifyNearMessage(payload: ReturnType<typeof readRecord>) {
    const request = parseInput(() => {
      assertExactKeys(
        payload,
        [
          'kind',
          'chainId',
          'accountId',
          'publicKey',
          'message',
          'recipient',
          'nonce',
          'callbackUrl',
          'signature'
        ],
        [],
        'signing.verify payload'
      )
      if (payload.callbackUrl !== null) throw new KeyringError('UNSUPPORTED_PAYLOAD')
      const nonce = readArray(
        payload.nonce,
        'nonce',
        byte => {
          if (!Number.isInteger(byte) || (byte as number) < 0 || (byte as number) > 255) {
            throw new Error('nonce')
          }
          return byte as number
        },
        32
      )
      if (nonce.length !== 32) throw new KeyringError('UNSUPPORTED_PAYLOAD')
      return Object.freeze({
        chainId: readLiteral(payload.chainId, ['near:mainnet', 'near:testnet'], 'chainId'),
        accountId: readString(payload.accountId, 'accountId', 64),
        publicKey: readString(payload.publicKey, 'publicKey', 4_096),
        message: readString(payload.message, 'message', 256),
        recipient: readString(payload.recipient, 'recipient', 128),
        nonce,
        callbackUrl: null,
        signature: readString(payload.signature, 'signature', 8_192)
      })
    }, 'UNSUPPORTED_PAYLOAD')
    let raw: unknown
    try {
      raw = this.engine.verifyNearMessage(request)
    } catch (error) {
      throw mapRawError(error, 'signing.verify')
    }
    const verified = parseInput(
      () => readRecord(raw, 'NEAR message verification'),
      'INVALID_RESPONSE'
    )
    if (typeof verified.signatureValid !== 'boolean') throw new KeyringError('INVALID_RESPONSE')
    return Object.freeze({ signatureValid: verified.signatureValid })
  }

  private async exportPrivateKey(command: KeyringCommand) {
    const binding = requireCredentialBinding(command)
    const session = this.requireSession(binding)
    const payload = parseInput(() => {
      const value = readRecord(command.payload, 'credential.export-private-key payload')
      assertExactKeys(
        value,
        ['vault', 'password', 'chainId', 'addressIndex'],
        ['addressType', 'accountIndex', 'change', 'nearKeyType', 'nearAttached'],
        'credential.export-private-key payload'
      )
      if (
        value.nearAttached === true &&
        !readString(value.chainId, 'chainId', 64).startsWith('near:')
      ) {
        throw new KeyringError('INVALID_COMMAND')
      }
      const chainId = readString(value.chainId, 'chainId', 64)
      const addressIndex = readSafeInteger(value.addressIndex, 'addressIndex', MAX_BIP32_INDEX)
      if (chainId.startsWith('eip155:')) {
        if (
          value.addressType !== undefined ||
          value.accountIndex !== undefined ||
          value.change !== undefined ||
          value.nearKeyType !== undefined
        ) {
          throw new KeyringError('INVALID_COMMAND')
        }
        return Object.freeze({
          vault: parseRawEncryptedVault(value.vault),
          password: parseSecret(value.password),
          request: Object.freeze({ chainId, addressIndex })
        })
      }
      if (chainId.startsWith('solana:') || chainId.startsWith('near:')) {
        if (value.addressType !== undefined || value.change !== undefined || addressIndex !== 0) {
          throw new KeyringError('INVALID_COMMAND')
        }
        if (value.nearKeyType !== undefined && !chainId.startsWith('near:')) {
          throw new KeyringError('INVALID_COMMAND')
        }
        const nearKeyType =
          value.nearKeyType === undefined
            ? undefined
            : readLiteral(value.nearKeyType, ['ml-dsa-65'], 'nearKeyType')
        return Object.freeze({
          vault: parseRawEncryptedVault(value.vault),
          password: parseSecret(value.password),
          nearAttached: value.nearAttached === true,
          request: Object.freeze({
            chainId,
            accountIndex: readSafeInteger(value.accountIndex, 'accountIndex', MAX_BIP32_INDEX),
            ...(nearKeyType === undefined ? {} : { nearKeyType })
          })
        })
      }
      if (!chainId.startsWith('bip122:')) throw new KeyringError('UNSUPPORTED_CHAIN')
      if (value.nearKeyType !== undefined) throw new KeyringError('INVALID_COMMAND')
      return Object.freeze({
        vault: parseRawEncryptedVault(value.vault),
        password: parseSecret(value.password),
        request: Object.freeze({
          chainId,
          addressType: readLiteral(value.addressType, RAW_BITCOIN_ADDRESS_TYPES, 'addressType'),
          accountIndex: readSafeInteger(value.accountIndex, 'accountIndex', MAX_BIP32_INDEX),
          change: readBoolean(value.change, 'change'),
          addressIndex
        })
      })
    }, 'INVALID_CREDENTIAL')
    const vaultPassword = await bindMultichainVaultPassword(payload.password)
    if ('nearAttached' in payload && payload.nearAttached) {
      return this.exportUnlockedVault(command, payload.vault, vaultPassword, payload.request)
    }
    return callRaw(
      command,
      () =>
        this.engine.exportPrivateKey(
          session.rawSessionId,
          payload.vault,
          vaultPassword,
          payload.request
        ),
      parseRawExportedPrivateKey
    )
  }

  // Exports one task's BSC leg keys as a key file. The engine never exports a PEA key, so the
  // Worker exports the account's EVM key with the same vault and password check as
  // export-private-key, derives each leg key from it, and writes only keys whose address is the
  // engine's own address for that leg. With a file password the file is encrypted here, so
  // readable keys leave this Worker only when the user chose not to encrypt it.
  private async exportTaskKeys(command: KeyringCommand) {
    const binding = requireCredentialBinding(command)
    const session = this.requireSession(binding)
    this.requireCapabilities('account.pea-v1.derive', 'credential.export-private-key')
    const label = 'credential.export-task-keys payload'
    const request = parseInput(() => {
      const value = readRecord(command.payload, label)
      assertExactKeys(
        value,
        [
          'vault',
          'password',
          'addressIndex',
          'network',
          'taskSequence',
          'accounts',
          'filePassword'
        ],
        [],
        label
      )
      const addressIndex = readSafeInteger(value.addressIndex, 'addressIndex', MAX_BIP32_INDEX)
      const taskSequence = readSafeInteger(value.taskSequence, 'taskSequence', MAX_BIP32_INDEX)
      return Object.freeze({
        addressIndex,
        network: readLiteral(value.network, TASK_KEYS_NETWORKS, 'network'),
        taskSequence,
        // Legs of this one task only, each once and in leg order.
        accounts: parseTaskKeysAccounts(value.accounts, taskSequence).map(account =>
          Object.freeze({ ...account, request: taskPeaRequestJson(addressIndex, account.appId) })
        )
      })
    })
    const credential = parseInput(() => {
      const value = readRecord(command.payload, label)
      return Object.freeze({
        vault: parseRawEncryptedVault(value.vault),
        password: parseSecret(value.password),
        filePassword: value.filePassword === null ? null : parseSecret(value.filePassword)
      })
    }, 'INVALID_CREDENTIAL')
    // Refuse any address the engine does not derive for its leg before touching the account key.
    const accounts = request.accounts.map(account => {
      const derived = callRaw(
        command,
        () => this.engine.derivePeaAccount(session.rawSessionId, account.request),
        value => parseRawTaskPeaAccount(value, request.addressIndex, account.appId)
      )
      if (derived.address.toLowerCase() !== account.address.toLowerCase()) {
        throw new KeyringError('SIGNER_MISMATCH')
      }
      return Object.freeze({ appId: account.appId, address: derived.address })
    })
    const vaultPassword = await bindMultichainVaultPassword(credential.password)
    const parent = hexToBytes(
      callRaw(
        command,
        () =>
          this.engine.exportPrivateKey(session.rawSessionId, credential.vault, vaultPassword, {
            chainId: 'eip155:56',
            addressIndex: request.addressIndex
          }),
        parseRawExportedPrivateKey
      ).hex.slice(2)
    )
    const privateKeys: Uint8Array[] = []
    try {
      for (const account of accounts) {
        const privateKey = deriveTaskPeaPrivateKey(parent, account.appId)
        privateKeys.push(privateKey)
        if (taskKeyAddress(privateKey).toLowerCase() !== account.address.toLowerCase()) {
          throw new KeyringError('INTEGRITY_FAILURE')
        }
      }
      return Object.freeze({
        file: createTaskKeysFile({
          network: request.network,
          taskSequence: request.taskSequence,
          accounts,
          privateKeys,
          password: credential.filePassword
        })
      })
    } finally {
      parent.fill(0)
      privateKeys.forEach(privateKey => privateKey.fill(0))
    }
  }

  private async rewrapPrivateKey(command: KeyringCommand) {
    requireCredentialBinding(command)
    const payload = parseInput(() => {
      const value = readRecord(command.payload, 'credential.rewrap-private-key payload')
      assertExactKeys(
        value,
        ['vault', 'currentPassword', 'newPassword', 'chainFamily'],
        ['bitcoinNetwork'],
        'credential.rewrap-private-key payload'
      )
      const chainFamily = readLiteral(
        value.chainFamily,
        ['eip155', 'bip122', 'solana', 'near'],
        'chainFamily'
      )
      const bitcoinNetwork =
        value.bitcoinNetwork === undefined
          ? undefined
          : readLiteral(value.bitcoinNetwork, ['mainnet', 'testnet'], 'bitcoinNetwork')
      if (
        (chainFamily !== 'bip122' && bitcoinNetwork !== undefined) ||
        (chainFamily === 'bip122' && bitcoinNetwork === undefined)
      ) {
        throw new KeyringError('INVALID_CREDENTIAL')
      }
      return Object.freeze({
        vault: parseRawEncryptedVault(value.vault),
        currentPassword: parseSecret(value.currentPassword),
        newPassword: parseSecret(value.newPassword),
        chainFamily,
        ...(bitcoinNetwork === undefined ? {} : { bitcoinNetwork })
      })
    }, 'INVALID_CREDENTIAL')
    const currentVaultPassword = await bindMultichainVaultPassword(payload.currentPassword)
    const newVaultPassword = await bindMultichainVaultPassword(payload.newPassword)
    let rawSessionId: number | null = null
    try {
      const session = callRaw(
        command,
        () => this.engine.unlock(payload.vault, currentVaultPassword),
        parseRawSessionInfo
      )
      rawSessionId = session.sessionId
      if (
        session.kind !== 'private_key' ||
        session.chainFamily !== payload.chainFamily ||
        session.bitcoinNetwork !== payload.bitcoinNetwork
      ) {
        throw new KeyringError('INVALID_CREDENTIAL')
      }
      const chainId =
        payload.chainFamily === 'eip155'
          ? 'eip155:1'
          : payload.chainFamily === 'solana'
            ? 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
            : payload.chainFamily === 'near'
              ? 'near:mainnet'
              : payload.bitcoinNetwork === 'mainnet'
                ? 'bip122:000000000019d6689c085ae165831e93'
                : 'bip122:000000000933ea01ad0ee984209779ba'
      const exported = callRaw(
        command,
        () =>
          this.engine.exportPrivateKey(
            session.sessionId,
            payload.vault,
            currentVaultPassword,
            payload.chainFamily === 'eip155'
              ? { chainId, addressIndex: 0 }
              : payload.chainFamily === 'solana' || payload.chainFamily === 'near'
                ? { chainId, accountIndex: 0 }
                : {
                    chainId,
                    addressType: 'p2wpkh',
                    accountIndex: 0,
                    change: false,
                    addressIndex: 0
                  }
          ),
        parseRawExportedPrivateKey
      )
      return callRaw(
        command,
        () =>
          this.engine.importPrivateKey(
            {
              privateKey: exported.privateKey,
              chainFamily: payload.chainFamily,
              ...(payload.bitcoinNetwork === undefined
                ? {}
                : { bitcoinNetwork: payload.bitcoinNetwork })
            },
            newVaultPassword
          ),
        parseRawEncryptedVault
      )
    } finally {
      if (rawSessionId !== null) {
        try {
          this.engine.lock(rawSessionId)
        } catch {
          // The temporary rewrap session may already have been released by the engine.
        }
      }
    }
  }

  private async unlockCredential(command: KeyringCommand) {
    const binding = requireCredentialBinding(command)
    const { vault, password } = parseInput(() => {
      const payload = readRecord(command.payload, 'credential.unlock payload')
      assertExactKeys(payload, ['vault', 'password'], [], 'credential.unlock payload')
      return {
        vault: parseRawEncryptedVault(payload.vault),
        password: parseSecret(payload.password)
      }
    }, 'INVALID_CREDENTIAL')
    const existing = this.sessions.get(binding.keyDomainId)
    if (!existing && this.sessions.size >= this.maxSessions) {
      throw new KeyringError('CAPACITY_EXCEEDED')
    }
    if (existing) this.lockSession(existing)
    const vaultPassword = await bindMultichainVaultPassword(password)
    const rawSession = callRaw(
      command,
      () => this.engine.unlock(vault, vaultPassword),
      parseRawSessionInfo
    )
    this.sessions.set(
      binding.keyDomainId,
      Object.freeze({
        keyDomainId: binding.keyDomainId,
        credentialGenerationId: binding.credentialGenerationId,
        globalUnlockEpoch: binding.globalUnlockEpoch,
        rawSessionId: rawSession.sessionId,
        kind: rawSession.kind,
        ...(rawSession.chainFamily === undefined ? {} : { chainFamily: rawSession.chainFamily }),
        ...(rawSession.bitcoinNetwork === undefined
          ? {}
          : { bitcoinNetwork: rawSession.bitcoinNetwork })
      })
    )
    return Object.freeze({ state: 'unlocked' })
  }

  private lockCredential(command: KeyringCommand) {
    const binding = requireCredentialBinding(command)
    parseInput(() => {
      const payload = readRecord(command.payload, 'credential.lock payload')
      assertExactKeys(payload, [], [], 'credential.lock payload')
    })
    const session = this.sessions.get(binding.keyDomainId)
    if (session && matchesBinding(session, binding)) this.lockSession(session)
    return Object.freeze({ state: 'locked' })
  }

  private getCredentialState(command: KeyringCommand) {
    const binding = requireCredentialBinding(command)
    parseInput(() => {
      const payload = readRecord(command.payload, 'credential.get-state payload')
      assertExactKeys(payload, [], [], 'credential.get-state payload')
    })
    const session = this.sessions.get(binding.keyDomainId)
    return Object.freeze({
      state: session && matchesBinding(session, binding) ? 'unlocked' : 'locked'
    })
  }

  private requireNearPeaParent(session: CredentialSession, accountIndex: number): void {
    if (session.kind !== 'private_key') return
    if (session.chainFamily !== 'near') throw new KeyringError('UNSUPPORTED_CHAIN')
    // Imported NEAR keys have one parent. A nonzero wallet index must not be rewritten to 0.
    if (accountIndex !== 0) throw new KeyringError('INVALID_COMMAND')
  }

  private async withFourMemeSeed<T>(
    command: KeyringCommand,
    run: (seed: Uint8Array) => Promise<T> | T
  ): Promise<T> {
    const binding = requireCredentialBinding(command)
    const session = this.requireSession(binding)
    if (session.kind !== 'mnemonic') throw new KeyringError('UNSUPPORTED_OPERATION')
    const credential = parseInput(() => {
      const value = readRecord(command.payload, `${command.operation} payload`)
      return Object.freeze({
        vault: parseRawEncryptedVault(value.vault),
        password: parseSecret(value.password)
      })
    }, 'INVALID_CREDENTIAL')
    const vaultPassword = await bindMultichainVaultPassword(credential.password)
    let seed: Uint8Array | undefined
    try {
      seed = await decryptMultichainVaultSeed(credential.vault, vaultPassword)
      return await run(seed)
    } catch (error) {
      if (error instanceof KeyringError) throw error
      throw new KeyringError('INVALID_CREDENTIAL')
    } finally {
      seed?.fill(0)
    }
  }

  private deriveFourMemeAccount(command: KeyringCommand) {
    const request = parseInput(() => {
      const value = readRecord(command.payload, 'account.derive-four-meme payload')
      assertExactKeys(
        value,
        ['vault', 'password', 'accountIndex', 'addressIndex'],
        [],
        'account.derive-four-meme payload'
      )
      return Object.freeze({
        accountIndex: readSafeInteger(value.accountIndex, 'accountIndex', MAX_BIP32_INDEX),
        addressIndex: readSafeInteger(value.addressIndex, 'addressIndex', MAX_BIP32_INDEX)
      })
    })
    return this.withFourMemeSeed(command, seed =>
      Object.freeze({
        address: deriveFourMemeAddress(seed, request.accountIndex, request.addressIndex),
        derivationPath: fourMemeDerivationPath(request.accountIndex, request.addressIndex)
      })
    )
  }

  private signFourMeme(command: KeyringCommand) {
    const request = parseInput(() => {
      const value = readRecord(command.payload, 'signing.sign-four-meme payload')
      const kind = readLiteral(value.kind, ['transaction', 'message', 'typed-data'], 'kind')
      const required =
        kind === 'transaction'
          ? ['vault', 'password', 'accountIndex', 'addressIndex', 'kind', 'transaction']
          : kind === 'message'
            ? ['vault', 'password', 'accountIndex', 'addressIndex', 'kind', 'message']
            : ['vault', 'password', 'accountIndex', 'addressIndex', 'kind', 'typedDataJson']
      assertExactKeys(value, required, [], 'signing.sign-four-meme payload')
      return Object.freeze({
        accountIndex: readSafeInteger(value.accountIndex, 'accountIndex', MAX_BIP32_INDEX),
        addressIndex: readSafeInteger(value.addressIndex, 'addressIndex', MAX_BIP32_INDEX),
        kind,
        transaction: kind === 'transaction' ? readRecord(value.transaction, 'transaction') : null,
        message: kind === 'message' ? readString(value.message, 'message', 8_192) : null,
        typedDataJson:
          kind === 'typed-data' ? readString(value.typedDataJson, 'typedDataJson', 65_536) : null
      })
    })
    return this.withFourMemeSeed(command, async seed => {
      const address = deriveFourMemeAddress(seed, request.accountIndex, request.addressIndex)
      if (request.kind === 'transaction' && request.transaction) {
        const signed = await signFourMemeTransaction(
          seed,
          request.accountIndex,
          request.addressIndex,
          request.transaction as never
        )
        return Object.freeze({ address, signedTransaction: signed })
      }
      if (request.kind === 'message' && request.message) {
        const signature = await signFourMemeMessage(
          seed,
          request.accountIndex,
          request.addressIndex,
          request.message
        )
        return Object.freeze({ address, signature })
      }
      if (request.kind === 'typed-data' && request.typedDataJson) {
        const signature = await signFourMemeTypedData(
          seed,
          request.accountIndex,
          request.addressIndex,
          JSON.parse(request.typedDataJson) as never
        )
        return Object.freeze({ address, signature })
      }
      throw new KeyringError('INVALID_COMMAND')
    })
  }

  private derivePublicAccount(command: KeyringCommand) {
    const binding = requireCredentialBinding(command)
    const session = this.requireSession(binding)
    let derivation
    try {
      derivation = parseAccountDerivation(command.payload)
    } catch (error) {
      if (error instanceof KeyringError) throw error
      throw new KeyringError('INVALID_COMMAND')
    }
    if (derivation.family === 'evm') {
      const account = callRaw(
        command,
        () =>
          this.engine.deriveEvmAccount(
            session.rawSessionId,
            derivation.chainId,
            derivation.addressIndex
          ),
        value => {
          const account = parseRawEvmAccount(value)
          assertRawEvmAccountMatches(
            account,
            derivation.chainId,
            derivation.addressIndex,
            session.kind === 'private_key'
          )
          return account
        }
      )
      return publicAccount(derivation.chainId, account, 'identity')
    }
    if (derivation.family === 'near-ml-dsa-65') {
      return callRaw(
        command,
        () =>
          this.engine.deriveNearMlDsa65Key(
            session.rawSessionId,
            derivation.chainId,
            derivation.accountIndex
          ),
        parseRawNearMlDsaAccessKey
      )
    }
    if (derivation.family === 'dash') {
      this.requireCapabilities(
        derivation.batch ? 'account.dash.batch-derive' : 'account.dash.derive'
      )
      if (derivation.batch) {
        const accounts = callRaw(
          command,
          () =>
            this.engine.deriveDashAccounts(
              session.rawSessionId,
              derivation.chainId,
              derivation.accountIndex,
              derivation.change,
              derivation.startAddressIndex,
              derivation.count
            ),
          value =>
            readArray(
              value,
              'DerivedDashAccounts',
              (candidate, offset) => {
                const account = parseRawDashAccount(candidate)
                assertRawDashAccountMatches(
                  account,
                  derivation.chainId,
                  derivation.accountIndex,
                  derivation.change,
                  derivation.startAddressIndex + offset
                )
                return account
              },
              1_000
            )
        )
        if (accounts.length !== derivation.count) throw new KeyringError('INVALID_RESPONSE')
        return Object.freeze(
          accounts.map(account =>
            publicAccount(derivation.chainId, account, derivation.change ? 'change' : 'receive')
          )
        )
      }
      const account = callRaw(
        command,
        () =>
          this.engine.deriveDashAccount(
            session.rawSessionId,
            derivation.chainId,
            derivation.accountIndex,
            derivation.change,
            derivation.addressIndex
          ),
        value => {
          const account = parseRawDashAccount(value)
          assertRawDashAccountMatches(
            account,
            derivation.chainId,
            derivation.accountIndex,
            derivation.change,
            derivation.addressIndex
          )
          return account
        }
      )
      return publicAccount(derivation.chainId, account, derivation.change ? 'change' : 'receive')
    }
    if (derivation.family === 'solana' || derivation.family === 'near') {
      const account = callRaw(
        command,
        () =>
          derivation.family === 'solana'
            ? this.engine.deriveSolanaAccount(
                session.rawSessionId,
                derivation.chainId,
                derivation.accountIndex
              )
            : this.engine.deriveNearAccount(
                session.rawSessionId,
                derivation.chainId,
                derivation.accountIndex
              ),
        value => {
          const account = parseRawEd25519Account(value, derivation.family)
          assertRawEd25519AccountMatches(
            account,
            derivation.family,
            derivation.chainId,
            derivation.accountIndex,
            session.kind === 'private_key'
          )
          return account
        }
      )
      return publicAccount(derivation.chainId, account, 'identity')
    }
    if (derivation.family === 'pea') {
      return callRaw(
        command,
        () =>
          this.engine.derivePeaAccount(
            session.rawSessionId,
            globalPeaRequestJson(derivation.addressIndex)
          ),
        value => parseRawGlobalPeaAccount(value, derivation.addressIndex)
      )
    }
    if (derivation.family === 'near-pea') {
      this.requireNearPeaParent(session, derivation.accountIndex)
      return callRaw(
        command,
        () =>
          this.engine.derivePeaAccount(
            session.rawSessionId,
            nearPeaRequestJson(derivation.accountIndex)
          ),
        value => parseRawNearPeaAccount(value, derivation.accountIndex)
      )
    }
    if (derivation.family === 'task-pea') {
      return Object.freeze(
        derivation.appIds.map(appId =>
          callRaw(
            command,
            () =>
              this.engine.derivePeaAccount(
                session.rawSessionId,
                taskPeaRequestJson(derivation.addressIndex, appId)
              ),
            value => parseRawTaskPeaAccount(value, derivation.addressIndex, appId)
          )
        )
      )
    }
    if (derivation.family === 'solana-task-pea') {
      this.requireCapabilities(SOLANA_PEA_V2_CAPABILITIES.derive)
      return Object.freeze(
        derivation.appIds.map(appId =>
          this.deriveSolanaTaskPea(command, session.rawSessionId, derivation.accountIndex, appId)
        )
      )
    }
    if (derivation.batch) {
      const accounts = callRaw(
        command,
        () =>
          this.engine.deriveBitcoinAccounts(
            session.rawSessionId,
            derivation.chainId,
            derivation.addressType,
            derivation.accountIndex,
            derivation.change,
            derivation.startAddressIndex,
            derivation.count
          ),
        value =>
          readArray(
            value,
            'DerivedBitcoinAccounts',
            (candidate, offset) => {
              const account = parseRawBitcoinAccount(candidate)
              assertRawBitcoinAccountMatches(
                account,
                derivation.chainId,
                derivation.addressType,
                derivation.accountIndex,
                derivation.change,
                derivation.startAddressIndex + offset,
                session.kind === 'private_key'
              )
              return account
            },
            1_000
          )
      )
      if (accounts.length !== derivation.count) throw new KeyringError('INVALID_RESPONSE')
      return Object.freeze(
        accounts.map(account =>
          publicAccount(derivation.chainId, account, derivation.change ? 'change' : 'receive')
        )
      )
    }
    const account = callRaw(
      command,
      () =>
        this.engine.deriveBitcoinAccount(
          session.rawSessionId,
          derivation.chainId,
          derivation.addressType,
          derivation.accountIndex,
          derivation.change,
          derivation.addressIndex
        ),
      value => {
        const account = parseRawBitcoinAccount(value)
        assertRawBitcoinAccountMatches(
          account,
          derivation.chainId,
          derivation.addressType,
          derivation.accountIndex,
          derivation.change,
          derivation.addressIndex,
          session.kind === 'private_key'
        )
        return account
      }
    )
    return publicAccount(derivation.chainId, account, derivation.change ? 'change' : 'receive')
  }

  private async prepareSigning(command: KeyringCommand) {
    const binding = requireCredentialBinding(command)
    if (commandHasAttachedKey(command.payload)) {
      return this.prepareAttachedKeySigning(command, binding)
    }
    const session = this.requireSession(binding)
    if (this.pending.size >= this.maxPendingSigning) throw new KeyringError('CAPACITY_EXCEEDED')
    let payload: ParsedSigningPreparePayload
    try {
      payload = parseSigningPreparePayload(command.payload)
    } catch {
      throw new KeyringError('UNSUPPORTED_PAYLOAD')
    }
    const signingCommandId = readSigningCommandId(this.createSigningCommandId())
    if (this.pending.has(signingCommandId)) throw new KeyringError('SIGNING_COMMAND_CONFLICT')
    const expiresAt = this.now() + this.signingTtlMs
    if (!Number.isSafeInteger(expiresAt)) throw new KeyringError('INTERNAL_ERROR')
    const { raw, bitcoinAccount, dashAccount, nearPeaBinding, solanaPeaAccount } =
      this.prepareRegisteredSigning(payload, command, session)

    let adapted: AdaptedPreparedSigning
    try {
      adapted = await adaptPreparedSigning(
        raw,
        payload,
        signingCommandId,
        expiresAt,
        bitcoinAccount,
        session.kind === 'private_key',
        nearPeaBinding,
        solanaPeaAccount,
        dashAccount
      )
    } catch {
      this.rejectRawRequest(session.rawSessionId, raw)
      throw new KeyringError('INVALID_RESPONSE')
    }
    if (isKeyringCommandExpired(command, this.now())) {
      this.engine.rejectSigningRequest(session.rawSessionId, adapted.rawRequestId)
      throw new KeyringError('COMMAND_TIMEOUT')
    }
    this.pending.set(
      signingCommandId,
      Object.freeze({
        commandId: signingCommandId,
        keyDomainId: binding.keyDomainId,
        credentialGenerationId: binding.credentialGenerationId,
        globalUnlockEpoch: binding.globalUnlockEpoch,
        rawSessionId: session.rawSessionId,
        rawRequestId: adapted.rawRequestId,
        kind: adapted.kind,
        account: adapted.account,
        expiresAt,
        releaseSession: false
      })
    )
    return adapted.prepared
  }

  private prepareRegisteredSigning<Kind extends PendingSigningKind>(
    payload: SigningPayloads[Kind] & { readonly kind: Kind },
    command: KeyringCommand,
    session: CredentialSession
  ): RawSigningPreparation {
    const operations = MultichainWorkerRuntime.signingOperations
    if (!Object.prototype.hasOwnProperty.call(operations, payload.kind)) {
      throw new KeyringError('UNSUPPORTED_PAYLOAD')
    }
    return operations[payload.kind].prepare(payload, {
      runtime: this,
      engine: this.engine,
      command,
      session,
      invoke: prepare => {
        try {
          return prepare()
        } catch (error) {
          throw mapRawError(error, command.operation)
        }
      }
    })
  }

  private bindNearPeaSigning(
    command: KeyringCommand,
    session: CredentialSession,
    payload: SigningPayloads['pea-near-transaction' | 'pea-near-message']
  ): NearPeaSigningBinding {
    this.requireNearPeaParent(session, payload.accountIndex)
    const pea = callRaw(
      command,
      () =>
        this.engine.derivePeaAccount(
          session.rawSessionId,
          nearPeaRequestJson(payload.accountIndex)
        ),
      value => parseRawNearPeaAccount(value, payload.accountIndex)
    )
    const main = callRaw(
      command,
      () =>
        this.engine.deriveNearAccount(session.rawSessionId, payload.chainId, payload.accountIndex),
      value => {
        const account = parseRawEd25519Account(value, 'near')
        assertRawEd25519AccountMatches(
          account,
          'near',
          payload.chainId,
          payload.accountIndex,
          session.kind === 'private_key'
        )
        return account
      }
    )
    if (pea.address === main.address || pea.parent.accountIndex !== payload.accountIndex) {
      throw new KeyringError('SIGNER_MISMATCH')
    }
    return Object.freeze({
      expectedAddress: pea.address,
      expectedPublicKey: pea.publicKey,
      mainAddress: main.address
    })
  }

  private async prepareAttachedKeySigning(
    command: KeyringCommand,
    binding: Extract<KeyringCommandBinding, { kind: 'credential' }>
  ) {
    if (this.pending.size >= this.maxPendingSigning) throw new KeyringError('CAPACITY_EXCEEDED')
    let payload: ParsedSigningPreparePayload
    try {
      payload = parseSigningPreparePayload(command.payload)
    } catch {
      throw new KeyringError('UNSUPPORTED_PAYLOAD')
    }
    if (
      (payload.kind !== 'near-transaction' &&
        payload.kind !== 'near-nep413-message' &&
        payload.kind !== 'near-delegate-action') ||
      payload.attachedKey === undefined
    ) {
      throw new KeyringError('UNSUPPORTED_PAYLOAD')
    }
    if (payload.accountIndex !== 0) throw new KeyringError('INVALID_COMMAND')
    const material = payload.attachedKey
    if (material.keyDomainId !== binding.keyDomainId) {
      throw new KeyringError('INVALID_CREDENTIAL')
    }
    const signingCommandId = readSigningCommandId(this.createSigningCommandId())
    if (this.pending.has(signingCommandId)) throw new KeyringError('SIGNING_COMMAND_CONFLICT')
    const expiresAt = this.now() + this.signingTtlMs
    if (!Number.isSafeInteger(expiresAt)) throw new KeyringError('INTERNAL_ERROR')
    let session: CredentialSession | null = null
    try {
      session = await this.openAttachedKeySession(command, binding, material)
      const { raw } = this.prepareRegisteredSigning(payload, command, session)
      let adapted: AdaptedPreparedSigning
      try {
        adapted = await adaptPreparedSigning(
          raw,
          payload,
          signingCommandId,
          expiresAt,
          undefined,
          true
        )
      } catch {
        this.rejectRawRequest(session.rawSessionId, raw)
        throw new KeyringError('INVALID_RESPONSE')
      }
      if (isKeyringCommandExpired(command, this.now())) {
        this.engine.rejectSigningRequest(session.rawSessionId, adapted.rawRequestId)
        throw new KeyringError('COMMAND_TIMEOUT')
      }
      this.pending.set(
        signingCommandId,
        Object.freeze({
          commandId: signingCommandId,
          keyDomainId: binding.keyDomainId,
          credentialGenerationId: binding.credentialGenerationId,
          globalUnlockEpoch: binding.globalUnlockEpoch,
          rawSessionId: session.rawSessionId,
          rawRequestId: adapted.rawRequestId,
          kind: adapted.kind,
          account: adapted.account,
          expiresAt,
          releaseSession: true
        })
      )
      session = null
      return adapted.prepared
    } finally {
      if (session) this.releaseRawSession(session.rawSessionId)
    }
  }

  private async openAttachedKeySession(
    command: KeyringCommand,
    binding: Extract<KeyringCommandBinding, { kind: 'credential' }>,
    material: NearAttachedKeySigningMaterial
  ): Promise<CredentialSession> {
    let vault: Awaited<ReturnType<typeof openNearAttachedKeyVault>>
    try {
      vault = await openNearAttachedKeyVault({
        keyDomainId: material.keyDomainId,
        accountId: material.accountId,
        attachmentId: material.attachmentId,
        credentialGenerationId: binding.credentialGenerationId,
        authenticatedVault: material.authenticatedVault,
        password: material.password
      })
    } catch {
      throw new KeyringError('INVALID_CREDENTIAL')
    }
    const vaultPassword = await bindMultichainVaultPassword(material.password)
    const rawSession = callRaw(
      command,
      () => this.engine.unlock(vault, vaultPassword),
      parseRawSessionInfo
    )
    if (rawSession.kind !== 'private_key' || rawSession.chainFamily !== 'near') {
      this.releaseRawSession(rawSession.sessionId)
      throw new KeyringError('INVALID_CREDENTIAL')
    }
    return Object.freeze({
      keyDomainId: binding.keyDomainId,
      credentialGenerationId: binding.credentialGenerationId,
      globalUnlockEpoch: binding.globalUnlockEpoch,
      rawSessionId: rawSession.sessionId,
      kind: rawSession.kind,
      chainFamily: rawSession.chainFamily
    })
  }

  // Capability-gated operations fail closed when the loaded WASM build does not report them.
  private requireCapabilities(...capabilities: readonly string[]): void {
    if (
      !capabilities.every(capability => this.runtimeCapabilities.capabilities.includes(capability))
    ) {
      throw new KeyringError('UNSUPPORTED_OPERATION')
    }
  }

  private deriveSolanaTaskPea(
    command: KeyringCommand,
    rawSessionId: number,
    accountIndex: number,
    appId: string
  ): RawDerivedSolanaTaskPeaAccount {
    return callRaw(
      command,
      () =>
        this.engine.derivePeaAccount(rawSessionId, solanaTaskPeaRequestJson(accountIndex, appId)),
      value => parseRawSolanaTaskPeaAccount(value, accountIndex, appId)
    )
  }

  // The task PEA is derived first so the prepared signer can be checked against it: the PEA
  // prepare response names the signer only as an imported-style key.
  private prepareSolanaPeaSigning(
    command: KeyringCommand,
    rawSessionId: number,
    payload: SolanaPeaSigningPreparePayload
  ): Readonly<{ account: RawDerivedSolanaTaskPeaAccount; prepare: () => unknown }> {
    const engine = this.engine
    const requestJson = solanaTaskPeaRequestJson(payload.accountIndex, payload.appId)
    if (payload.kind === 'pea-solana-transaction') {
      this.requireCapabilities(
        SOLANA_PEA_V2_CAPABILITIES.derive,
        SOLANA_PEA_V2_CAPABILITIES.transaction
      )
      if (typeof engine.preparePeaSolanaTransaction !== 'function') {
        throw new KeyringError('UNSUPPORTED_OPERATION')
      }
      return Object.freeze({
        account: this.deriveSolanaTaskPea(
          command,
          rawSessionId,
          payload.accountIndex,
          payload.appId
        ),
        prepare: () =>
          engine.preparePeaSolanaTransaction?.(
            rawSessionId,
            requestJson,
            payload.chainId,
            payload.transaction
          )
      })
    }
    this.requireCapabilities(SOLANA_PEA_V2_CAPABILITIES.derive, SOLANA_PEA_V2_CAPABILITIES.message)
    if (typeof engine.preparePeaSolanaMessage !== 'function') {
      throw new KeyringError('UNSUPPORTED_OPERATION')
    }
    return Object.freeze({
      account: this.deriveSolanaTaskPea(command, rawSessionId, payload.accountIndex, payload.appId),
      prepare: () =>
        engine.preparePeaSolanaMessage?.(
          rawSessionId,
          requestJson,
          payload.chainId,
          payload.message
        )
    })
  }

  private confirmSigning(command: KeyringCommand) {
    const binding = requireCredentialBinding(command)
    const signingCommandId = parseInput(() => {
      const payload = readRecord(command.payload, 'signing.confirm payload')
      assertExactKeys(payload, ['signingCommandId'], [], 'signing.confirm payload')
      return readSigningCommandId(payload.signingCommandId)
    })
    const pending = this.pending.get(signingCommandId)
    if (!pending || !matchesBinding(pending, binding)) {
      throw new KeyringError('SIGNING_COMMAND_NOT_FOUND')
    }
    this.pending.delete(signingCommandId)
    try {
      if (this.now() >= pending.expiresAt) {
        this.engine.rejectSigningRequest(pending.rawSessionId, pending.rawRequestId)
        throw new KeyringError('SIGNING_COMMAND_EXPIRED')
      }
      const operations = MultichainWorkerRuntime.signingOperations
      if (!Object.prototype.hasOwnProperty.call(operations, pending.kind)) {
        throw new KeyringError('SIGNING_COMMAND_CONFLICT')
      }
      const { confirm } = operations[pending.kind]
      let raw: unknown
      try {
        raw = this.engine[confirm](pending.rawSessionId, pending.rawRequestId)
      } catch (error) {
        throw mapRawError(error, command.operation)
      }
      try {
        return adaptSignedResult(pending.kind, raw, pending.account)
      } catch {
        throw new KeyringError('INVALID_RESPONSE')
      }
    } finally {
      this.releaseAttachedSession(pending)
    }
  }

  private cancelSigning(command: KeyringCommand) {
    const binding = requireCredentialBinding(command)
    const signingCommandId = parseInput(() => {
      const payload = readRecord(command.payload, 'signing.cancel payload')
      assertExactKeys(payload, ['signingCommandId'], [], 'signing.cancel payload')
      return readSigningCommandId(payload.signingCommandId)
    })
    const pending = this.pending.get(signingCommandId)
    if (!pending || !matchesBinding(pending, binding)) return Object.freeze({ cancelled: false })
    this.pending.delete(signingCommandId)
    const cancelled = this.engine.rejectSigningRequest(pending.rawSessionId, pending.rawRequestId)
    this.releaseAttachedSession(pending)
    return Object.freeze({ cancelled })
  }

  private verifySigning(command: KeyringCommand) {
    const payload = readRecord(command.payload, 'signing.verify payload')
    if (payload.kind === 'near-nep413-message') return this.verifyNearMessage(payload)
    const bitcoin = parseInput(() => {
      assertExactKeys(
        payload,
        ['kind', 'chainId', 'address', 'message', 'signature'],
        [],
        'signing.verify payload'
      )
      return payload
    }, 'UNSUPPORTED_PAYLOAD')
    if (bitcoin.kind !== 'bitcoin-bip322-message') {
      throw new KeyringError('UNSUPPORTED_PAYLOAD')
    }
    const chainId = readString(bitcoin.chainId, 'chainId', 64)
    if (
      chainId !== 'bip122:000000000019d6689c085ae165831e93' &&
      chainId !== 'bip122:000000000933ea01ad0ee984209779ba'
    ) {
      throw new KeyringError('UNSUPPORTED_CHAIN')
    }
    if (
      !(bitcoin.message instanceof Uint8Array) ||
      bitcoin.message.byteLength === 0 ||
      bitcoin.message.byteLength > 4 * 1024
    ) {
      throw new KeyringError('UNSUPPORTED_PAYLOAD')
    }
    const address = readString(bitcoin.address, 'address', 128)
    const signature = readString(bitcoin.signature, 'signature', 16_384)
    let verified: boolean
    try {
      verified = this.engine.verifyBitcoinMessage(
        chainId,
        address,
        new Uint8Array(bitcoin.message),
        signature
      )
    } catch (error) {
      throw mapRawError(error, command.operation)
    }
    return Object.freeze({ verified })
  }

  private cancelAllSigning(command: KeyringCommand) {
    const binding = requireCredentialBinding(command)
    parseInput(() => {
      const payload = readRecord(command.payload, 'signing.cancel-all payload')
      assertExactKeys(payload, [], [], 'signing.cancel-all payload')
    })
    let cancelled = 0
    for (const pending of [...this.pending.values()]) {
      if (!matchesBinding(pending, binding)) continue
      this.pending.delete(pending.commandId)
      if (this.engine.rejectSigningRequest(pending.rawSessionId, pending.rawRequestId)) {
        cancelled += 1
      }
      this.releaseAttachedSession(pending)
    }
    return Object.freeze({ cancelled })
  }

  private cancelProductCommand(command: KeyringCommand) {
    parseInput(() => {
      const payload = readRecord(command.payload, 'command.cancel payload')
      assertExactKeys(payload, ['commandId'], [], 'command.cancel payload')
      readString(payload.commandId, 'commandId', 128)
    })
    return Object.freeze({ cancelled: false })
  }

  private requireSession(
    binding: Extract<KeyringCommandBinding, { kind: 'credential' }>
  ): CredentialSession {
    const session = this.sessions.get(binding.keyDomainId)
    if (!session || !matchesBinding(session, binding)) throw new KeyringError('CREDENTIAL_LOCKED')
    return session
  }

  private rejectRawRequest(rawSessionId: number, raw: unknown): void {
    try {
      const record = readRecord(raw, 'prepared signing response')
      const requestId = readSafeInteger(record.requestId, 'prepared signing response.requestId')
      this.engine.rejectSigningRequest(rawSessionId, requestId)
    } catch {
      // A malformed raw response has no trusted request identifier to cancel.
    }
  }

  private purgeExpiredSigning(): void {
    const now = this.now()
    for (const pending of [...this.pending.values()]) {
      if (now < pending.expiresAt) continue
      this.pending.delete(pending.commandId)
      this.engine.rejectSigningRequest(pending.rawSessionId, pending.rawRequestId)
      this.releaseAttachedSession(pending)
    }
  }

  private lockSession(session: CredentialSession): void {
    for (const pending of [...this.pending.values()]) {
      if (pending.keyDomainId !== session.keyDomainId) continue
      this.pending.delete(pending.commandId)
      this.engine.rejectSigningRequest(pending.rawSessionId, pending.rawRequestId)
      this.releaseAttachedSession(pending)
    }
    this.engine.lock(session.rawSessionId)
    this.sessions.delete(session.keyDomainId)
  }

  private lockAll(): void {
    this.pending.clear()
    this.sessions.clear()
    this.engine.lockAll()
  }

  private releaseAttachedSession(pending: PendingSigning): void {
    if (!pending.releaseSession) return
    this.releaseRawSession(pending.rawSessionId)
  }

  private releaseRawSession(rawSessionId: number): void {
    try {
      this.engine.lock(rawSessionId)
    } catch {
      // The temporary attached-key session may already have been released.
    }
  }
}

function commandHasAttachedKey(payload: unknown): boolean {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    !Array.isArray(payload) &&
    Object.prototype.hasOwnProperty.call(payload, 'attachedKey')
  )
}
