import type { Network } from '@/types'
import type { ChainFamily } from '@/core/chains/registry'
import { chainFamilyForId } from '@/core/chains/registry/chain-ids'
import { parseChainId } from '@/core/chains/registry/caip2'
import { bitcoinProductDefinitions } from '@/core/chains/bitcoin/product-definitions'
import { dashProductDefinitions } from '@/core/chains/dash/product-definitions'
import { parseDashAddress } from '@/core/chains/dash/address'
import { parseSupportedBitcoinAddress } from '@/core/chains/bitcoin/discovery'
import { zcashProductDefinitions } from '@/core/chains/zcash/product-definitions'
import { parseZcashAddress } from '@/core/zcash/address'
import { parseEvmAddress } from '@/core/dapp/eip1193'
import { findBuiltinEvmNetworkConfig } from '@/config/networks'
import { ContactValidationError } from './validation'

export const ALL_EVM_NETWORKS_CHAIN_ID = 'evm:all' as const
export const ALL_EVM_NETWORKS_NAME = 'All EVM networks' as const

interface ContactNetwork {
  readonly name: string
  readonly iconChain?: string
}

interface AddressBookCapability {
  readonly showInSettings: boolean
  readonly saveAfterSend: boolean
  readonly invalidNetworkError: () => Error
  readonly getNetwork: (chainId: string, network: Network) => ContactNetwork | undefined
  readonly parseAddress: (
    value: string,
    chainId: string,
    network: Network
  ) => { readonly address: string; readonly scheme: string }
  readonly normalizeAddress?: (value: string) => string
  readonly sharedScope?: ContactNetwork & {
    readonly chainId: string
    readonly parseAddress: (value: string) => string
  }
}

function bitcoinAddressScheme(address: string): string {
  if (address.startsWith('bc1p') || address.startsWith('tb1p')) return 'bitcoin-p2tr'
  if (address.startsWith('bc1q') || address.startsWith('tb1q')) return 'bitcoin-p2wpkh'
  if (address.startsWith('3') || address.startsWith('2')) return 'bitcoin-p2sh-p2wpkh'
  if (/^[1mn]/.test(address)) return 'bitcoin-p2pkh'
  throw new Error('Unsupported Bitcoin address')
}

const capabilities = {
  zcash: {
    showInSettings: true,
    saveAfterSend: false,
    invalidNetworkError: () => new Error('Zcash contact network does not match its chain'),
    getNetwork: (chainId, network) => {
      const chain = zcashProductDefinitions.chains(network).find(chain => chain.id === chainId)
      return chain && { name: chain.displayName }
    },
    parseAddress: (value, _chainId, network) => parseZcashAddress(value, network)
  },
  evm: {
    showInSettings: true,
    saveAfterSend: true,
    invalidNetworkError: () => new ContactValidationError('evm'),
    getNetwork: (chainId, network) => {
      if (chainId === ALL_EVM_NETWORKS_CHAIN_ID) return { name: ALL_EVM_NETWORKS_NAME }
      const config = findBuiltinEvmNetworkConfig(network, chainId)
      return config && { name: config.displayName, iconChain: config.iconChain }
    },
    parseAddress: value => {
      try {
        if (parseEvmAddress(value) !== `0x${'0'.repeat(40)}`) {
          return { address: value, scheme: 'evm' }
        }
      } catch {
        throw new ContactValidationError('evm')
      }
      throw new ContactValidationError('evm')
    },
    normalizeAddress: value => value.toLowerCase(),
    sharedScope: {
      chainId: ALL_EVM_NETWORKS_CHAIN_ID,
      name: ALL_EVM_NETWORKS_NAME,
      parseAddress: parseEvmAddress
    }
  },
  bitcoin: {
    showInSettings: false,
    saveAfterSend: true,
    invalidNetworkError: () => new Error('Bitcoin contact network does not match its chain'),
    getNetwork: (chainId, network) => {
      const chain = bitcoinProductDefinitions.chains(network).find(chain => chain.id === chainId)
      return chain && { name: chain.displayName }
    },
    parseAddress: (value, chainId) => {
      const address = parseSupportedBitcoinAddress(value, parseChainId(chainId).id)
      return { address, scheme: bitcoinAddressScheme(address) }
    }
  },
  dash: {
    showInSettings: false,
    saveAfterSend: true,
    invalidNetworkError: () => new Error('Dash contact network does not match its chain'),
    getNetwork: (chainId, network) => {
      const chain = dashProductDefinitions.chains(network).find(chain => chain.id === chainId)
      return chain && { name: chain.displayName }
    },
    parseAddress: (value, chainId) => {
      const parsed = parseDashAddress(value, parseChainId(chainId).id)
      return { address: parsed.address, scheme: parsed.scheme }
    }
  }
} satisfies Partial<Record<ChainFamily, AddressBookCapability>>

export type AddressBookFamily = keyof typeof capabilities
type SaveAfterSendFamily = {
  [Family in AddressBookFamily]: (typeof capabilities)[Family]['saveAfterSend'] extends true
    ? Family
    : never
}[AddressBookFamily]

export function isAddressBookFamily(family: unknown): family is AddressBookFamily {
  return typeof family === 'string' && Object.prototype.hasOwnProperty.call(capabilities, family)
}

export function supportsPublicRecipient(family: unknown): family is SaveAfterSendFamily {
  return isAddressBookFamily(family) && capabilities[family].saveAfterSend
}

export function getAddressBookCapability(family: AddressBookFamily): AddressBookCapability {
  return capabilities[family]
}

export function getAddressBookFamily(chainId: string): AddressBookFamily | undefined {
  const family = chainId === ALL_EVM_NETWORKS_CHAIN_ID ? 'evm' : chainFamilyForId(chainId)
  return isAddressBookFamily(family) ? family : undefined
}
