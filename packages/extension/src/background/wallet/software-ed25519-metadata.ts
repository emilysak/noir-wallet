import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import { getNearNetworkConfig } from '@/config/networks'
import {
  nearImplicitAccountIdFromPublicKey,
  parseNearAccountId,
  parseNearPublicKey
} from '@/core/chains/near'
import { parseSolanaPublicKey } from '@/core/chains/solana'
import type { Network } from '@/types'
import type {
  DerivedEd25519NetworkAccount,
  DerivedSoftwareNetworkAccount
} from '@/infrastructure/keyring/network-account-metadata-coordinator'
import {
  softwareNetworkAccounts,
  type SoftwareNetworkAccountFamily
} from '@/core/wallet/software-network-accounts'
import {
  applyNearNamedAccountDiscovery,
  applyPinnedNearIdentity,
  createConfiguredNearRpcClient,
  discoverNearAccounts,
  type DiscoverNearAccountsInput,
  type NearAccountDiscoveryResult
} from '@/infrastructure/chains/near'
import { BackgroundMultichainTransport } from '@/infrastructure/keyring/multichain/background-transport'
import { formatWalletLogPrefix } from '@/lib/logger'
import {
  assertExactKeys,
  readLiteral,
  readRecord,
  readString
} from '@/core/keyring/protocol/raw-wallet-engine'
import type { KeyringCommandPayload } from '@/core/keyring/ports'
import { credentialSession } from './credential-session'

export interface SoftwareEd25519NetworkMetadata {
  readonly publicAccounts?: readonly DerivedSoftwareNetworkAccount[]
  readonly near?: DerivedEd25519NetworkAccount
}

export interface DeriveSoftwareEd25519MetadataInput {
  readonly keyDomainId: string
  readonly accountIndex: number
  readonly network: Network
  readonly publicFamilies?: readonly SoftwareNetworkAccountFamily[]
  readonly nearEnabled: boolean
  readonly nearAccountPresence?: SoftwareNearAccountPresence
  readonly nearIdentityPin?: PinnedNearIdentity | null
  readonly nearIdentity?: PinnedNearIdentity
}

export type SoftwareNearAccountPresence = 'new' | 'current' | 'other-network'

export interface PinnedNearIdentity {
  readonly address: string
  readonly implicitAddress: string | null
}

export function softwareNearAccountPresence(
  nearChainIds: readonly string[],
  targetChainId: string
): SoftwareNearAccountPresence {
  if (nearChainIds.includes(targetChainId)) return 'current'
  if (nearChainIds.length > 0) return 'other-network'
  return 'new'
}

export async function resolveSoftwareNearAccount(input: {
  readonly network: Network
  readonly chainId: string
  readonly presence: SoftwareNearAccountPresence
  readonly derived: DerivedEd25519NetworkAccount
  readonly pin: PinnedNearIdentity | null
  readonly keyDomainId?: string
  readonly fetchImpl?: typeof fetch
  readonly rpc?: DiscoverNearAccountsInput['rpc']
}): Promise<DerivedEd25519NetworkAccount | undefined> {
  if (input.network === 'mainnet' && input.pin) {
    return applyPinnedNearIdentity(input.derived, input.pin)
  }
  if (input.presence === 'current') return undefined
  if (input.presence === 'other-network') {
    return Object.freeze({
      ...input.derived,
      implicitAddress: input.derived.address,
      accountIds: Object.freeze([input.derived.address]),
      namedAccountDiscovery: 'unavailable'
    })
  }
  let discovered: NearAccountDiscoveryResult | null = null
  try {
    discovered = await discoverNearAccounts({
      network: input.network,
      publicKey: input.derived.publicKey,
      rpc:
        input.rpc ??
        createConfiguredNearRpcClient({
          chainId: input.chainId,
          rpcUrl: getNearNetworkConfig(input.network).rpcUrl
        }),
      ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl })
    })
  } catch (error) {
    const prefix =
      input.keyDomainId === undefined
        ? ''
        : `${formatWalletLogPrefix('Wallet', input.keyDomainId)} `
    console.warn(`${prefix}NEAR named account discovery failed; using the implicit account`, error)
  }
  return applyNearNamedAccountDiscovery(input.derived, discovered)
}

function toMetadata(
  chainId: string,
  raw: Readonly<{ address: string; publicKey: string; derivationPath: string }>
): DerivedEd25519NetworkAccount {
  return Object.freeze({
    chainId,
    address: raw.address,
    publicKey: raw.publicKey,
    derivationPath: raw.derivationPath
  })
}

function parseDerivedEd25519PublicAccount(
  value: unknown,
  family: 'solana' | 'near',
  chainId: string,
  accountIndex: number
): DerivedEd25519NetworkAccount {
  const label = family === 'solana' ? 'Solana public account' : 'NEAR public account'
  const record = readRecord(value, label)
  assertExactKeys(
    record,
    ['chainId', 'derivation', 'identity', 'addresses', 'publicKey'],
    [],
    label
  )
  if (
    record.chainId !== chainId ||
    !Array.isArray(record.addresses) ||
    record.addresses.length !== 1
  ) {
    throw new Error(`${label} does not match its request`)
  }

  const derivation = readRecord(record.derivation, `${label} derivation`)
  const identity = readRecord(record.identity, `${label} identity`)
  const address = readRecord(record.addresses[0], `${label} address`)
  const addressDerivation = readRecord(address.derivation, `${label} address derivation`)
  assertExactKeys(derivation, ['scheme', 'path'], [], `${label} derivation`)
  assertExactKeys(identity, ['kind', 'value'], [], `${label} identity`)
  assertExactKeys(address, ['value', 'scheme', 'purpose', 'derivation'], [], `${label} address`)
  assertExactKeys(addressDerivation, ['scheme', 'path'], [], `${label} address derivation`)

  readLiteral(derivation.scheme, ['slip10'], `${label} derivation scheme`)
  readLiteral(addressDerivation.scheme, ['slip10'], `${label} address derivation scheme`)
  readLiteral(identity.kind, ['account-identifier'], `${label} identity kind`)
  readLiteral(address.scheme, [family], `${label} address scheme`)
  readLiteral(address.purpose, ['identity'], `${label} address purpose`)
  const derivationPath =
    family === 'solana' ? `m/44'/501'/${accountIndex}'/0'` : `m/44'/397'/${accountIndex}'`
  if (derivation.path !== derivationPath || addressDerivation.path !== derivationPath) {
    throw new Error(`${label} derivation path does not match its request`)
  }

  const addressValue = readString(address.value, `${label} address`, 128)
  if (identity.value !== addressValue)
    throw new Error(`${label} identity does not match its address`)
  const publicKey = readString(record.publicKey, `${label} public key`, 128)
  if (family === 'solana') {
    if (
      parseSolanaPublicKey(addressValue) !== parseSolanaPublicKey(publicKey) ||
      addressValue !== publicKey
    ) {
      throw new Error('Solana public account identity is invalid')
    }
  } else {
    const nearAddress = parseNearAccountId(addressValue)
    const nearPublicKey = parseNearPublicKey(publicKey)
    if (nearAddress !== nearImplicitAccountIdFromPublicKey(nearPublicKey)) {
      throw new Error('NEAR public account identity is invalid')
    }
  }
  return toMetadata(chainId, { address: addressValue, publicKey, derivationPath })
}

type AccountDerivationClient = (request: {
  payload: KeyringCommandPayload
  parse: (value: unknown) => Omit<DerivedSoftwareNetworkAccount, 'family'>
}) => Promise<Omit<DerivedSoftwareNetworkAccount, 'family'>>

const accountDerivers = {
  solana(input, execute) {
    const chainId = softwareNetworkAccounts.solana.chainId(input.network)
    return execute({
      payload: {
        family: 'solana',
        chainId,
        accountIndex: input.accountIndex
      } as KeyringCommandPayload,
      parse: value => parseDerivedEd25519PublicAccount(value, 'solana', chainId, input.accountIndex)
    })
  },
  dash(input, execute) {
    const chainId = softwareNetworkAccounts.dash.chainId(input.network)
    const path = softwareNetworkAccounts.dash.derivation(input.network, input.accountIndex).path
    return execute({
      payload: {
        family: 'dash',
        chainId,
        accountIndex: input.accountIndex,
        change: false,
        addressIndex: 0
      } as KeyringCommandPayload,
      parse: value => {
        const label = 'Dash public account'
        const record = readRecord(value, label)
        assertExactKeys(
          record,
          ['chainId', 'derivation', 'identity', 'addresses', 'publicKey'],
          ['masterFingerprint', 'scriptPubKey'],
          label
        )
        if (
          record.chainId !== chainId ||
          !Array.isArray(record.addresses) ||
          record.addresses.length !== 1
        ) {
          throw new Error(`${label} does not match its request`)
        }
        const derivation = readRecord(record.derivation, `${label} derivation`)
        const identity = readRecord(record.identity, `${label} identity`)
        const address = readRecord(record.addresses[0], `${label} address`)
        const addressDerivation = readRecord(address.derivation, `${label} address derivation`)
        readLiteral(derivation.scheme, ['bip44'], `${label} derivation scheme`)
        readLiteral(address.scheme, ['dash-p2pkh'], `${label} address scheme`)
        if (derivation.path !== path || addressDerivation.path !== path) {
          throw new Error(`${label} derivation path does not match its request`)
        }
        const addressValue = readString(address.value, `${label} address`, 128)
        if (identity.value !== addressValue) {
          throw new Error(`${label} identity does not match its address`)
        }
        const publicKey = readString(record.publicKey, `${label} public key`, 128)
        softwareNetworkAccounts.dash.validateIdentity(addressValue, publicKey)
        return toMetadata(chainId, { address: addressValue, publicKey, derivationPath: path })
      }
    })
  }
} satisfies Record<
  SoftwareNetworkAccountFamily,
  (
    input: DeriveSoftwareEd25519MetadataInput,
    execute: AccountDerivationClient
  ) => Promise<Omit<DerivedSoftwareNetworkAccount, 'family'>>
>

export async function deriveSoftwareEd25519NetworkMetadata(
  input: DeriveSoftwareEd25519MetadataInput
): Promise<SoftwareEd25519NetworkMetadata> {
  const families = input.publicFamilies ?? []
  if (families.length === 0 && !input.nearEnabled) return Object.freeze({})
  if (
    !Number.isSafeInteger(input.accountIndex) ||
    input.accountIndex < 0 ||
    input.accountIndex >= 2 ** 31
  ) {
    throw new Error('Invalid Ed25519 Account index')
  }
  const binding = await credentialSession.getCredentialBinding(input.keyDomainId)
  const commandClient = new MultichainCommandClient(new BackgroundMultichainTransport(), {
    defaultTimeoutMs: 60_000,
    maxTimeoutMs: 60_000
  })
  const publicAccounts: DerivedSoftwareNetworkAccount[] = []
  let near: DerivedEd25519NetworkAccount | undefined
  try {
    const nearChainId = getNearNetworkConfig(input.network).chainId
    const execute: AccountDerivationClient = ({ payload, parse }) =>
      commandClient.execute({ operation: 'account.derive-public', binding, payload }, parse)
    const [nearResult, ...publicResults] = await Promise.allSettled([
      input.nearEnabled
        ? commandClient.execute(
            {
              operation: 'account.derive-public',
              binding,
              payload: {
                family: 'near',
                chainId: nearChainId,
                accountIndex: input.accountIndex
              } as KeyringCommandPayload
            },
            value => {
              return parseDerivedEd25519PublicAccount(
                value,
                'near',
                nearChainId,
                input.accountIndex
              )
            }
          )
        : Promise.resolve(undefined),
      ...families.map(async family => ({
        ...(await accountDerivers[family](input, execute)),
        family
      }))
    ] as const)
    for (const result of publicResults) {
      if (result.status === 'rejected') throw result.reason
      publicAccounts.push(result.value)
    }
    if (nearResult.status === 'rejected') throw nearResult.reason
    near = nearResult.value
  } finally {
    await commandClient.destroy()
  }
  if (near) {
    near = input.nearIdentity
      ? applyPinnedNearIdentity(near, input.nearIdentity)
      : await resolveSoftwareNearAccount({
          network: input.network,
          chainId: near.chainId,
          presence: input.nearAccountPresence ?? 'new',
          derived: near,
          pin: input.nearIdentityPin ?? null,
          keyDomainId: input.keyDomainId
        })
  }
  return Object.freeze({
    ...(publicAccounts.length === 0 ? {} : { publicAccounts: Object.freeze(publicAccounts) }),
    ...(near === undefined ? {} : { near })
  })
}
