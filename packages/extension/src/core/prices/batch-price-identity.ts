import { EVM_NATIVE_MARKET_ASSET_BY_CHAIN_ID, MARKET_ASSETS } from '@/config/asset-market-assets'
import { WNEAR_NEAR_ASSET, ZEC_ZCASH_ASSET } from '@/config/intents'
import { getEvmNetworkConfigs, getRetiredEvmNetworkIdentities } from '@/config/networks'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import { parseAssetId } from '@/core/chains/registry/asset-id'
import {
  BITCOIN_CHAIN_IDS,
  DASH_CHAIN_IDS,
  ZCASH_CHAIN_IDS
} from '@/core/chains/registry/chain-ids'

const NEAR_MAINNET = 'near:mainnet'
const WBTC = 'eip155:1/erc20:0x2260fac5e5542a773aa44fbcfedf7c193bc2c599'
const WETH = 'eip155:1/erc20:0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'
const WBNB = 'eip155:56/erc20:0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'
const WNEAR = `${NEAR_MAINNET}/${WNEAR_NEAR_ASSET}`
const WRAPPED_ZEC = `${NEAR_MAINNET}/${ZEC_ZCASH_ASSET}`

const nativePriceIds = new Map<string, string>([
  [`${BITCOIN_CHAIN_IDS.mainnet}/slip44:0`, WBTC],
  [`${DASH_CHAIN_IDS.mainnet}/slip44:5`, 'nep141:dash.omft.near'],
  [`${ZCASH_CHAIN_IDS.mainnet}/slip44:133`, WRAPPED_ZEC],
  [`${NEAR_MAINNET}/slip44:397`, WNEAR]
])
const mainnetEvmChains = new Set<string>()
const evmNativeIdentities = [
  ...getEvmNetworkConfigs('mainnet').map(({ chainId, nativeCurrency }) => ({
    chainId,
    slip44Reference: nativeCurrency.slip44Reference
  })),
  ...getRetiredEvmNetworkIdentities('mainnet')
]
for (const { chainId, slip44Reference } of evmNativeIdentities) {
  mainnetEvmChains.add(chainId)
  const marketAsset = EVM_NATIVE_MARKET_ASSET_BY_CHAIN_ID[chainId]
  if (marketAsset === MARKET_ASSETS.eth || marketAsset === MARKET_ASSETS.bnb) {
    nativePriceIds.set(
      `${chainId}/slip44:${slip44Reference}`,
      marketAsset === MARKET_ASSETS.eth ? WETH : WBNB
    )
  }
}

export const MAINNET_FAST_PRICE_ASSET_IDS = Object.freeze([
  ...nativePriceIds.keys(),
  WBTC,
  WETH,
  WBNB,
  WNEAR,
  WRAPPED_ZEC,
  `${NEAR_MAINNET}/nep141:nbtc.bridge.near`,
  `${NEAR_MAINNET}/nep141:eth.bridge.near`,
  'eip155:56/erc20:0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c',
  'eip155:137/erc20:0x7ceb23fd6bc0add59e62ac25578270cff1b9f619',
  'eip155:42161/erc20:0x82af49447d8a07e3bd95bd0d56f35241523fbab1',
  'eip155:8453/erc20:0x4200000000000000000000000000000000000006'
])

interface PriceIdentity {
  readonly assetId: string
  readonly queryId: string
}

export function resolveRheaPriceIdentity(assetId: string): PriceIdentity | null {
  const nativeQueryId = nativePriceIds.get(assetId)
  if (nativeQueryId) return { assetId, queryId: nativeQueryId }
  try {
    const { chainId, namespace, reference, id } = parseAssetId(assetId)
    if (
      namespace === 'erc20' &&
      mainnetEvmChains.has(chainId) &&
      /^0x[0-9a-f]{40}$/i.test(reference)
    ) {
      const canonicalId = `${chainId}/${namespace}:${reference.toLowerCase()}`
      return { assetId: canonicalId, queryId: canonicalId }
    }
    if (chainId === NEAR_MAINNET && namespace === 'nep141') {
      parseNearAccountId(reference.replace(/%5F/g, '_'))
      return { assetId: id, queryId: id }
    }
  } catch {
    return null
  }
  return null
}

const NATIVE_ADDRESS = '0x0000000000000000000000000000000000000000'
const PANCAKESWAP_CHAINS = new Set(['eip155:1', 'eip155:56', 'eip155:8453', 'eip155:42161'])
const pancakeSwapChains = new Map<string, string>(
  getEvmNetworkConfigs('mainnet')
    .filter(network => PANCAKESWAP_CHAINS.has(network.chainId))
    .map(network => [network.chainId, network.nativeCurrency.slip44Reference])
)

export function pancakeSwapKey(assetId: string): string | null {
  if (!assetId.startsWith('eip155:')) return null
  try {
    const { chainId, namespace, reference } = parseAssetId(assetId)
    const native = pancakeSwapChains.get(chainId)
    if (!native) return null
    const chain = chainId.slice('eip155:'.length)
    if (namespace === 'slip44' && reference === native) return `${chain}:${NATIVE_ADDRESS}`
    if (
      namespace !== 'erc20' ||
      !/^0x[0-9a-fA-F]{40}$/.test(reference) ||
      reference === NATIVE_ADDRESS
    )
      return null
    return `${chain}:${reference.toLowerCase()}`
  } catch {
    return null
  }
}

export function supportsBatchPrice(assetId: string): boolean {
  return pancakeSwapKey(assetId) !== null || resolveRheaPriceIdentity(assetId) !== null
}
