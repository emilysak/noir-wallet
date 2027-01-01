import { getSolanaNetworkConfig } from '@/config/networks'
import { DASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'
import { DASH_ADDRESS_SCHEME, parseDashAddress } from '@/core/chains/dash/address'
import type { AdapterFamily } from '@/config/multichain-feature-flags'
import type { DerivationDescriptor } from '@/core/chains/domain'
import { parseSolanaPublicKey } from '@/core/chains/solana'
import type { Network } from '@/types'
import { softwareAccountPath } from './software-account-path'

interface SoftwareNetworkAccountPolicy {
  readonly selection: 'all' | 'selected'
  readonly chainId: (network: Network) => string
  readonly derivation: (network: Network, accountIndex: number) => DerivationDescriptor
  readonly addressScheme: string
  readonly validateIdentity: (address: string, publicKey: string) => string
}

export const softwareNetworkAccounts = {
  solana: {
    selection: 'all',
    chainId: network =>
      getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet').chainId,
    derivation: (network, accountIndex) => ({
      scheme: 'slip10',
      path: softwareAccountPath('solana', network, accountIndex)
    }),
    addressScheme: 'solana',
    validateIdentity(address, publicKey) {
      const identity = parseSolanaPublicKey(address)
      if (identity !== parseSolanaPublicKey(publicKey)) {
        throw new Error('Network Account metadata Solana identity mismatch')
      }
      return identity
    }
  },
  dash: {
    selection: 'all',
    chainId: network => DASH_CHAIN_IDS[network],
    derivation: (network, accountIndex) => ({
      scheme: 'bip44',
      path: softwareAccountPath('dash', network, accountIndex)
    }),
    addressScheme: DASH_ADDRESS_SCHEME,
    validateIdentity(address, publicKey) {
      const parsed = Object.values(DASH_CHAIN_IDS).reduce<
        ReturnType<typeof parseDashAddress> | undefined
      >((found, chainId) => {
        if (found) return found
        try {
          return parseDashAddress(address, chainId)
        } catch {
          return undefined
        }
      }, undefined)
      if (parsed?.scheme !== DASH_ADDRESS_SCHEME || !/^0x0[23][0-9a-f]{64}$/.test(publicKey)) {
        throw new Error('Network Account metadata Dash identity mismatch')
      }
      return address
    }
  }
} satisfies Partial<Record<AdapterFamily, SoftwareNetworkAccountPolicy>>

export type SoftwareNetworkAccountFamily = keyof typeof softwareNetworkAccounts

export function hasSoftwareNetworkAccountPolicy(
  family: string
): family is SoftwareNetworkAccountFamily {
  return Object.prototype.hasOwnProperty.call(softwareNetworkAccounts, family)
}
