import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import type { KeyringCommandBinding, KeyringCommandPayload } from '@/core/keyring/ports'
import type { KeyDomainId } from '@/core/keyring/domain'
import { DASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'
import { DASH_ADDRESS_SCHEME, parseDashAddress } from '@/core/chains/dash/address'
import {
  MAX_BIP32_INDEX,
  assertExactKeys,
  readHex,
  readLiteral,
  readRecord,
  readString
} from '@/core/keyring/protocol/raw-wallet-engine'
import {
  BackgroundMultichainTransport,
  type BackgroundMultichainForwarder
} from './background-transport'

export interface DeriveDashAddressInput {
  readonly chainId: string
  readonly accountIndex: number
  readonly change: boolean
  readonly addressIndex: number
}

export interface DeriveDashAddressesInput {
  readonly chainId: string
  readonly accountIndex: number
  readonly change: boolean
  readonly startAddressIndex: number
  readonly count: number
}

export interface DerivedDashAddress {
  readonly chainId: string
  readonly accountIndex: number
  readonly change: boolean
  readonly addressIndex: number
  readonly address: string
  readonly addressScheme: typeof DASH_ADDRESS_SCHEME
  readonly derivationScheme: 'bip44'
  readonly derivationPath: string
  readonly publicKey: string
  readonly masterFingerprint: string
  readonly scriptPubKey: string
}

export interface DashDerivationCredentialBindingProvider {
  readonly getCredentialBinding: (
    keyDomainId: string
  ) => Promise<Extract<KeyringCommandBinding, { readonly kind: 'credential' }>>
}

export interface DashMultichainDerivationClientOptions {
  readonly credentials: DashDerivationCredentialBindingProvider
  readonly forward?: BackgroundMultichainForwarder
  readonly now?: () => number
  readonly createCommandId?: () => string
}

function parseIndex(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_BIP32_INDEX) {
    throw new Error(`Invalid ${label}`)
  }
  return value
}

function expectedPath(
  chainId: string,
  accountIndex: number,
  change: boolean,
  addressIndex: number
) {
  const coinType = chainId === DASH_CHAIN_IDS.mainnet ? 5 : 1
  return `m/44'/${coinType}'/${accountIndex}'/${change ? 1 : 0}/${addressIndex}`
}

function parseDerivedDashAddress(
  value: unknown,
  input: DeriveDashAddressInput
): DerivedDashAddress {
  const record = readRecord(value, 'Derived Dash public account')
  assertExactKeys(
    record,
    ['chainId', 'derivation', 'identity', 'addresses', 'publicKey'],
    ['masterFingerprint', 'scriptPubKey'],
    'Derived Dash public account'
  )
  if (
    record.chainId !== input.chainId ||
    !Array.isArray(record.addresses) ||
    record.addresses.length !== 1
  ) {
    throw new Error('Derived Dash public account does not match its request')
  }
  const derivation = readRecord(record.derivation, 'Derived Dash derivation')
  const identity = readRecord(record.identity, 'Derived Dash identity')
  const address = readRecord(record.addresses[0], 'Derived Dash address')
  const addressDerivation = readRecord(address.derivation, 'Derived Dash address derivation')
  const path = expectedPath(input.chainId, input.accountIndex, input.change, input.addressIndex)
  readLiteral(derivation.scheme, ['bip44'], 'Dash derivation scheme')
  readLiteral(address.scheme, [DASH_ADDRESS_SCHEME], 'Dash address scheme')
  const addressValue = parseDashAddress(
    readString(address.value, 'Dash address', 128),
    input.chainId
  ).address
  if (
    derivation.path !== path ||
    addressDerivation.path !== path ||
    identity.value !== addressValue
  ) {
    throw new Error('Derived Dash public account does not match its request')
  }
  const publicKey = readString(record.publicKey, 'Dash public key', 128)
  if (!/^0x0[23][0-9a-f]{64}$/.test(publicKey)) {
    throw new Error('Derived Dash public key is invalid')
  }
  return Object.freeze({
    chainId: input.chainId,
    accountIndex: input.accountIndex,
    change: input.change,
    addressIndex: input.addressIndex,
    address: addressValue,
    addressScheme: DASH_ADDRESS_SCHEME,
    derivationScheme: 'bip44',
    derivationPath: path,
    publicKey,
    masterFingerprint: readHex(record.masterFingerprint, 'Dash master fingerprint', { bytes: 4 }),
    scriptPubKey: readHex(record.scriptPubKey, 'Dash scriptPubKey')
  })
}

export class DashMultichainDerivationClient {
  private readonly commandClient: MultichainCommandClient

  constructor(private readonly options: DashMultichainDerivationClientOptions) {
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

  async deriveAddress(
    keyDomainId: KeyDomainId,
    input: DeriveDashAddressInput,
    signal?: AbortSignal
  ): Promise<DerivedDashAddress> {
    parseIndex(input.accountIndex, 'Dash account index')
    parseIndex(input.addressIndex, 'Dash address index')
    if (input.chainId !== DASH_CHAIN_IDS.mainnet && input.chainId !== DASH_CHAIN_IDS.testnet) {
      throw new Error('Unsupported Dash chain ID')
    }
    const binding = await this.options.credentials.getCredentialBinding(keyDomainId)
    return this.commandClient.execute(
      {
        operation: 'account.derive-public',
        binding,
        payload: {
          family: 'dash',
          chainId: input.chainId,
          accountIndex: input.accountIndex,
          change: input.change,
          addressIndex: input.addressIndex
        } as KeyringCommandPayload,
        signal
      },
      value => parseDerivedDashAddress(value, input)
    )
  }

  async deriveAddresses(
    keyDomainId: KeyDomainId,
    input: DeriveDashAddressesInput,
    signal?: AbortSignal
  ): Promise<readonly DerivedDashAddress[]> {
    const startAddressIndex = parseIndex(input.startAddressIndex, 'Dash start address index')
    const count = parseIndex(input.count, 'Dash derivation count')
    if (count === 0 || count > 1_000 || startAddressIndex > MAX_BIP32_INDEX - (count - 1)) {
      throw new Error('Invalid Dash derivation batch')
    }
    const binding = await this.options.credentials.getCredentialBinding(keyDomainId)
    return this.commandClient.execute(
      {
        operation: 'account.derive-public',
        binding,
        payload: {
          family: 'dash',
          chainId: input.chainId,
          accountIndex: input.accountIndex,
          change: input.change,
          startAddressIndex,
          count
        } as KeyringCommandPayload,
        signal
      },
      value => {
        if (!Array.isArray(value) || value.length !== count) {
          throw new Error('Derived Dash address batch is invalid')
        }
        return Object.freeze(
          value.map((item, offset) =>
            parseDerivedDashAddress(item, {
              chainId: input.chainId,
              accountIndex: input.accountIndex,
              change: input.change,
              addressIndex: startAddressIndex + offset
            })
          )
        )
      }
    )
  }
}
