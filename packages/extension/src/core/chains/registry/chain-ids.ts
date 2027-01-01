import type { Network } from '@/types'
import {
  CHAIN_FAMILIES,
  CHAIN_FAMILY_POLICY,
  type ChainFamily
} from '@/config/multichain-feature-flags'

export const BITCOIN_CHAIN_IDS = Object.freeze({
  mainnet: 'bip122:000000000019d6689c085ae165831e93',
  testnet: 'bip122:000000000933ea01ad0ee984209779ba'
} as const satisfies Record<Network, string>)

export const DASH_CHAIN_IDS = Object.freeze({
  mainnet: 'bip122:00000ffd590b1485b3caadc19b22e637',
  testnet: 'bip122:00000bafbc94add76cb75e2ec9289483'
} as const satisfies Record<Network, string>)

export const ZCASH_CHAIN_IDS = Object.freeze({
  mainnet: 'bip122:00040fe8ec8471911baa1db1266ea15d',
  testnet: 'bip122:05a60a92d99d85997cce3b87616c089f'
} as const satisfies Record<Network, string>)

const exactFamilies = new Map<string, ChainFamily>([
  ...Object.values(ZCASH_CHAIN_IDS).map(id => [id, 'zcash'] as const),
  ...Object.values(BITCOIN_CHAIN_IDS).map(id => [id, 'bitcoin'] as const),
  ...Object.values(DASH_CHAIN_IDS).map(id => [id, 'dash'] as const)
])
const namespaceFamilies = new Map<string, ChainFamily | undefined>()
for (const family of CHAIN_FAMILIES) {
  const { namespace } = CHAIN_FAMILY_POLICY[family]
  namespaceFamilies.set(namespace, namespaceFamilies.has(namespace) ? undefined : family)
}

export function chainFamilyForId(chainId: string): ChainFamily | undefined {
  const separator = chainId.indexOf(':')
  if (separator < 1) return undefined
  return exactFamilies.get(chainId) ?? namespaceFamilies.get(chainId.slice(0, separator))
}
