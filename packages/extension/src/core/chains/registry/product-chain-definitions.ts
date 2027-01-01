import type { Network } from '@/types'
import {
  ADAPTER_FAMILIES,
  type AdapterFamily,
  CHAIN_FAMILY_POLICY
} from '@/config/multichain-feature-flags'
import { getEvmNetworkConfigs, type EvmNetworkConfig } from '@/config/networks'
import { bitcoinProductDefinitions } from '../bitcoin/product-definitions'
import { dashProductDefinitions } from '../dash/product-definitions'
import { evmProductDefinitions, getBundledEvmAssetDefinitions } from '../evm/product-definitions'
import { nearProductDefinitions } from '../near/product-definitions'
import { solanaProductDefinitions } from '../solana/product-definitions'
import { zcashProductDefinitions } from '../zcash/product-definitions'
import type { AssetDefinitionInput } from './asset-registry'
import {
  createChainRegistry,
  type ChainDefinitionInput,
  type ChainRegistry
} from './chain-registry'
import { BITCOIN_CHAIN_IDS, DASH_CHAIN_IDS, ZCASH_CHAIN_IDS, chainFamilyForId } from './chain-ids'
import { matchesWalletNetwork } from './capabilities'
import { defineChainCapabilities } from './operations'

export { getBundledEvmAssetDefinitions, getEvmAssetDefinitions } from '../evm/product-definitions'

interface ProductFamily {
  chains(
    network: Network,
    additionalEvmNetworks: readonly EvmNetworkConfig[]
  ): readonly ChainDefinitionInput[]
  assets(
    network: Network,
    additionalEvmNetworks: readonly EvmNetworkConfig[]
  ): readonly AssetDefinitionInput[]
}

const productFamilies = defineChainCapabilities('product', {
  zcash: zcashProductDefinitions,
  evm: evmProductDefinitions,
  bitcoin: bitcoinProductDefinitions,
  solana: solanaProductDefinitions,
  near: nearProductDefinitions,
  dash: dashProductDefinitions
} satisfies Record<AdapterFamily, ProductFamily>)

export function getInitialProductChainDefinitions(
  network: Network,
  additionalEvmNetworks: readonly EvmNetworkConfig[] = []
): readonly ChainDefinitionInput[] {
  return Object.freeze(
    ADAPTER_FAMILIES.flatMap(family => {
      const chains = productFamilies[family].chains(network, additionalEvmNetworks)
      if (
        chains.some(
          chain =>
            chain.family !== family ||
            chainFamilyForId(chain.id) !== family ||
            chain.featureFlag !== CHAIN_FAMILY_POLICY[family].flag ||
            !matchesWalletNetwork(chain.network.kind, network)
        )
      )
        throw new Error('Inconsistent product chain registration')
      return chains
    })
  )
}

export function createInitialProductChainRegistry(
  network: Network,
  additionalEvmNetworks: readonly EvmNetworkConfig[] = []
): ChainRegistry {
  return createChainRegistry(getInitialProductChainDefinitions(network, additionalEvmNetworks))
}

/** Built-in EVM chains are already in the product registry. Passing them again duplicates eip155:1. */
export function selectAdditionalEvmNetworks(
  network: Network,
  evmNetworks: readonly EvmNetworkConfig[]
): readonly EvmNetworkConfig[] {
  const seen = new Set(getEvmNetworkConfigs(network).map(item => item.chainId))
  const additional: EvmNetworkConfig[] = []
  for (const item of evmNetworks) {
    if (seen.has(item.chainId)) continue
    seen.add(item.chainId)
    additional.push(item)
  }
  return Object.freeze(additional)
}

export function getZcashChainId(network: Network): string {
  return ZCASH_CHAIN_IDS[network]
}

export function getBitcoinChainId(network: Network): string {
  return BITCOIN_CHAIN_IDS[network]
}

export function getDashChainId(network: Network): string {
  return DASH_CHAIN_IDS[network]
}

const starterEvmAssets = getBundledEvmAssetDefinitions('mainnet')
export const MAINNET_STARTER_PORTFOLIO_ASSET_IDS = Object.freeze([
  `${ZCASH_CHAIN_IDS.mainnet}/slip44:133`,
  ...[
    ['eip155:56', 'BNB'],
    ['eip155:1', 'ETH'],
    ['eip155:56', 'USDC'],
    ['eip155:56', 'USDT'],
    ['eip155:1', 'USDC'],
    ['eip155:1', 'USDT'],
    ['eip155:42161', 'ETH'],
    ['eip155:8453', 'ETH'],
    ['eip155:137', 'WETH']
  ].map(([chainId, symbol]) => {
    const asset = starterEvmAssets.find(
      item => item.chainId === chainId && item.metadata.symbol === symbol
    )
    if (!asset) throw new Error(`Unknown starter portfolio asset: ${chainId} ${symbol}`)
    return `${asset.chainId}/${asset.namespace}:${asset.reference.toLowerCase()}`
  })
])

export function getBundledInitialProductAssetDefinitions(
  network: Network,
  additionalEvmNetworks: readonly EvmNetworkConfig[] = []
): readonly AssetDefinitionInput[] {
  return Object.freeze(
    ADAPTER_FAMILIES.flatMap(family =>
      productFamilies[family].assets(network, additionalEvmNetworks)
    )
  )
}
