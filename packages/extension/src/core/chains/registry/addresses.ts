import { parseEvmAddress } from '@/core/dapp/eip1193'
import { validateZcashAddress } from '@/core/zcash/address'
import { validateBitcoinAddress } from '../bitcoin/discovery'
import { isAdapterFamily, type AdapterFamily } from '@/config/multichain-feature-flags'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import { parseSolanaPublicKey } from '@/core/chains/solana/identifiers'
import { validateDashAddress } from '../dash/address'
import type { ChainDefinition } from '@/core/chains/registry'

import type {
  AccountAddresses,
  AddressMode,
  AddressAdapter,
  ValidationScope
} from '../contracts/address'
import { defineChainCapabilities } from './operations'

function publicAddress(account: AccountAddresses, mode: AddressMode = 'public') {
  if (mode !== 'public') return undefined
  return account.addresses.find(address => address.preferredForReceive) ?? account.addresses[0]
}

function executionAddress(scheme: 'evm' | 'near'): AddressAdapter['getAddress'] {
  return (account, mode) => {
    if (mode !== 'private') return publicAddress(account)
    const value = account.privateExecutionAddress
    return value ? { value, scheme, privacy: 'transparent', preferredForReceive: false } : undefined
  }
}

function singleScheme(scheme: string, label: string, parse: (value: string) => string) {
  return (value: string, _chain?: ValidationScope, expected?: string) => {
    if (expected !== undefined && expected !== scheme)
      throw new Error(`Invalid ${label} address scheme`)
    return parse(value)
  }
}

export const addressAdapters = defineChainCapabilities('address', {
  evm: {
    getAddress: executionAddress('evm'),
    validateAddress: singleScheme('evm', 'EVM', value => {
      parseEvmAddress(value)
      return value
    })
  },
  solana: {
    getAddress: publicAddress,
    validateAddress: singleScheme('solana', 'Solana', parseSolanaPublicKey)
  },
  bitcoin: { getAddress: publicAddress, validateAddress: validateBitcoinAddress },
  dash: {
    getAddress: publicAddress,
    validateAddress: (value: string, chain: ValidationScope, scheme?: string) =>
      validateDashAddress(value, chain, scheme)
  },
  near: {
    getAddress: executionAddress('near'),
    validateAddress: singleScheme('near', 'NEAR', parseNearAccountId)
  },
  zcash: { getAddress: publicAddress, validateAddress: validateZcashAddress }
} satisfies Record<AdapterFamily, AddressAdapter>)

export function getAccountAddress(
  account: (AccountAddresses & { readonly chain: Pick<ChainDefinition, 'family'> }) | undefined,
  mode: AddressMode = 'public'
) {
  const family = account?.chain.family
  if (!account || !isAdapterFamily(family)) return undefined
  return addressAdapters[family].getAddress(account, mode)
}
