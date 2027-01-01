/**
 * The chains the quantum tracker covers, and whether Quantum-Safe ZEC is on in Noir.
 *
 * Noir's own status is worked out, not written down: Quantum-Safe ZEC (Bonsai signatures) is live
 * once the RPC registry turns it on for an install channel. NU8, which it needs, activated on
 * Zcash Mainnet on 17 Dec 2026. Where each chain stands is in pq-notes.ts. Like the rest of
 * privacy/, this module stays free of browser, React and Vite globals.
 */
import type { BonsaiFlags } from './types'

export const RPC_REGISTRY_URL = 'https://rpc.zknoir.com/v1/rpc-endpoints'

/** The chains in Noir's default build, in the page's order */
export const NOIR_CHAINS: readonly string[] = [
  'zcash',
  'ethereum',
  'bnb-chain',
  'polygon',
  'base',
  'arbitrum',
  'near'
]
/** Chains the wallet lists as Coming soon (docs/release-workflow.md) */
export const COMING_SOON: readonly string[] = ['solana', 'bitcoin', 'dash']
/**
 * More chains users can choose in Noir Swap: the EVM chains of the extension's
 * RHEA_SWAP_CHAIN_CATALOG that are not built-in networks. The default build hides the catalog's
 * other chains. Users can also add these under Settings > Networks.
 */
export const SWAP_CHAINS: readonly string[] = [
  'avalanche',
  'x-layer',
  'monad',
  'optimism',
  'robinhood-chain',
  'hyperevm',
  'gnosis',
  'plasma',
  'berachain'
]
/** The EVM chains among NOIR_CHAINS, which Noir signs for with secp256k1 ECDSA */
export const NOIR_EVM_CHAINS: readonly string[] = NOIR_CHAINS.filter(
  id => id !== 'zcash' && id !== 'near'
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTime(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

export function isDay(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  )
}

/** The Zcash Mainnet entry of Noir's RPC registry: where Quantum-Safe ZEC is switched on */
export function parseBonsai(value: unknown, fetchedAt: string): BonsaiFlags | null {
  if (!isRecord(value) || !Array.isArray(value.chains)) return null
  const zcash = value.chains.find(chain => isRecord(chain) && chain.id === 'zcash-mainnet')
  if (!isRecord(zcash)) return null
  const flags = zcash.bonsaiEnabled
  // No flags at all means it is off on every channel
  if (flags === undefined) {
    return { fetchedAt, url: RPC_REGISTRY_URL, chromeStore: false, nonStore: false }
  }
  if (
    !isRecord(flags) ||
    typeof flags.chromeStore !== 'boolean' ||
    typeof flags.nonStore !== 'boolean'
  ) {
    return null
  }
  return {
    fetchedAt,
    url: RPC_REGISTRY_URL,
    chromeStore: flags.chromeStore,
    nonStore: flags.nonStore
  }
}

/** The flags as the Worker stores them; null if they are not */
export function readBonsai(value: unknown): BonsaiFlags | null {
  return isRecord(value) &&
    isTime(value.fetchedAt) &&
    typeof value.url === 'string' &&
    typeof value.chromeStore === 'boolean' &&
    typeof value.nonStore === 'boolean'
    ? {
        fetchedAt: value.fetchedAt,
        url: value.url,
        chromeStore: value.chromeStore,
        nonStore: value.nonStore
      }
    : null
}

/** Quantum-Safe ZEC in Noir: no install channel has it yet; some have it; every channel has it */
export type QuantumSafeZec = 'switching-on' | 'rolling-out' | 'live'

export function quantumSafeZec(bonsai: BonsaiFlags | null): QuantumSafeZec {
  if (!bonsai || (!bonsai.chromeStore && !bonsai.nonStore)) return 'switching-on'
  return bonsai.chromeStore && bonsai.nonStore ? 'live' : 'rolling-out'
}
