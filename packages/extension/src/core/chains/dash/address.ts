import bs58check from 'bs58check'
import type { Network } from '@/types'
import { DASH_CHAIN_IDS } from '../registry/chain-ids'

export const DASH_ADDRESS_SCHEME = 'dash-p2pkh'
export const DASH_P2SH_SCHEME = 'dash-p2sh'

const VERSIONS = Object.freeze({
  mainnet: Object.freeze({ p2pkh: 0x4c, p2sh: 0x10 }),
  testnet: Object.freeze({ p2pkh: 0x8c, p2sh: 0x13 })
} as const)

export type DashAddressScheme = typeof DASH_ADDRESS_SCHEME | typeof DASH_P2SH_SCHEME

export function dashNetworkForChainId(chainId: string): Network {
  if (chainId === DASH_CHAIN_IDS.mainnet) return 'mainnet'
  if (chainId === DASH_CHAIN_IDS.testnet) return 'testnet'
  throw new Error('Unsupported Dash chain')
}

export function parseDashAddress(
  value: string,
  chainId: string
): Readonly<{ address: string; scheme: DashAddressScheme }> {
  const network = dashNetworkForChainId(chainId)
  let payload: Uint8Array
  try {
    payload = bs58check.decode(value)
  } catch {
    throw new Error('Invalid Dash address')
  }
  if (payload.length !== 21) throw new Error('Invalid Dash address')
  const version = payload[0]
  const versions = VERSIONS[network]
  const scheme =
    version === versions.p2pkh
      ? DASH_ADDRESS_SCHEME
      : version === versions.p2sh
        ? DASH_P2SH_SCHEME
        : undefined
  if (!scheme) throw new Error('Invalid Dash address')
  return Object.freeze({ address: value, scheme })
}

export function validateDashAddress(
  value: string,
  chain: { readonly id: string },
  scheme?: string
) {
  const parsed = parseDashAddress(value, chain.id)
  if (scheme !== undefined && scheme !== parsed.scheme) {
    throw new Error('Invalid Dash address scheme')
  }
  return parsed.address
}
