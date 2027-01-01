import {
  RPC_REGISTRY_FETCH_TIMEOUT_MS,
  RPC_REGISTRY_URL,
  type RpcEndpointOption
} from '@/config/rpc-endpoints'
import type { Network } from '@/types'
import { parseExplorer, type CustomChainExplorer } from '@/core/chains/chain-endpoint-settings'
import { request } from '@/lib/fetch'

export interface RpcRegistryChain {
  id: string
  bonsaiEnabled?: { chromeStore: boolean; nonStore: boolean }
  explorers?: CustomChainExplorer[]
  bonsaiExplorers?: CustomChainExplorer[]
  chain: string
  network: string
  label: string
  iconChain: string
  probe:
    | 'zcash-lightwalletd-grpc-web'
    | 'evm-json-rpc'
    | 'bitcoin-esplora'
    | 'solana-json-rpc'
    | 'near-json-rpc'
    | 'dash-insight'
  endpoints: RpcEndpointOption[]
}

export interface RpcRegistryDocument {
  version: 1
  updatedAt: string
  nymRecommended?: boolean
  chains: RpcRegistryChain[]
}

let activeRegistry: RpcRegistryDocument | null = null

export function setActiveRpcRegistryDocument(registry: RpcRegistryDocument | null): void {
  activeRegistry = registry
}

export function getZcashRegistryChain(network: Network) {
  return activeRegistry?.chains.find(entry => entry.id === `zcash-${network}`)
}

function parseExplorers(value: unknown): CustomChainExplorer[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 16) return undefined
  try {
    const seen = new Set<string>()
    const explorers: CustomChainExplorer[] = []
    for (const entry of value) {
      if (typeof entry?.transactionPath !== 'string') return undefined
      const explorer = parseExplorer(entry)
      const key = `${explorer.baseUrl}/${explorer.transactionPath}`
      if (!isSafeRpcUrl(explorer.baseUrl) || seen.has(key)) return undefined
      seen.add(key)
      explorers.push(explorer)
    }
    return explorers
  } catch {
    return undefined
  }
}

export function getManagedRpcEndpointOptions(
  chainId: string,
  network: Network,
  probe: RpcRegistryChain['probe']
): readonly RpcEndpointOption[] {
  const chain = activeRegistry?.chains.find(
    entry => entry.id === chainId && entry.network === network && entry.probe === probe
  )
  return chain?.endpoints.slice(0, 5) ?? []
}

export function parseRpcRegistryDocument(value: unknown): RpcRegistryDocument | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Partial<RpcRegistryDocument>
  if (candidate.version !== 1 || typeof candidate.updatedAt !== 'string') return null
  if (!Array.isArray(candidate.chains) || candidate.chains.length === 0) return null

  const chainIds = new Set<string>()
  const chains: RpcRegistryChain[] = []
  for (const rawChain of candidate.chains) {
    if (!rawChain || typeof rawChain !== 'object') return null
    const chain = rawChain as Partial<RpcRegistryChain>
    if (
      !isNonEmptyString(chain.id) ||
      !isNonEmptyString(chain.chain) ||
      !isNonEmptyString(chain.network) ||
      !isNonEmptyString(chain.label) ||
      !isNonEmptyString(chain.iconChain) ||
      !isSupportedProbe(chain.probe) ||
      !Array.isArray(chain.endpoints) ||
      chain.endpoints.length === 0 ||
      chainIds.has(chain.id)
    ) {
      return null
    }

    const endpointIds = new Set<string>()
    const endpoints: RpcEndpointOption[] = []
    for (const rawEndpoint of chain.endpoints) {
      if (!rawEndpoint || typeof rawEndpoint !== 'object') return null
      const endpoint = rawEndpoint as Partial<RpcEndpointOption>
      if (
        !isNonEmptyString(endpoint.id) ||
        !isNonEmptyString(endpoint.label) ||
        !isSafeRpcUrl(endpoint.url) ||
        endpointIds.has(endpoint.id)
      ) {
        return null
      }
      endpointIds.add(endpoint.id)
      endpoints.push({
        id: endpoint.id,
        label: endpoint.label,
        url:
          chain.probe === 'zcash-lightwalletd-grpc-web'
            ? new URL(endpoint.url).origin
            : new URL(endpoint.url).toString()
      })
    }

    chainIds.add(chain.id)
    const isZcash =
      chain.chain === 'zcash' &&
      (chain.network === 'mainnet' || chain.network === 'testnet') &&
      chain.id === `zcash-${chain.network}` &&
      chain.probe === 'zcash-lightwalletd-grpc-web'
    const explorers = isZcash && parseExplorers(chain.explorers)
    const bonsaiExplorers =
      isZcash && chain.network === 'testnet' && parseExplorers(chain.bonsaiExplorers)
    chains.push({
      id: chain.id,
      ...(explorers && { explorers }),
      ...(bonsaiExplorers && { bonsaiExplorers }),
      ...(isZcash &&
        chain.network === 'mainnet' &&
        chain.bonsaiEnabled &&
        typeof chain.bonsaiEnabled === 'object' && {
          bonsaiEnabled: {
            chromeStore: chain.bonsaiEnabled.chromeStore === true,
            nonStore: chain.bonsaiEnabled.nonStore === true
          }
        }),
      chain: chain.chain,
      network: chain.network,
      label: chain.label,
      iconChain: chain.iconChain,
      probe: chain.probe,
      endpoints
    })
  }

  return {
    version: 1,
    updatedAt: candidate.updatedAt,
    nymRecommended: candidate.nymRecommended === true,
    chains
  }
}

export async function fetchRpcRegistry(fetchFunction?: typeof fetch): Promise<RpcRegistryDocument> {
  const response = await request(RPC_REGISTRY_URL, {
    redirect: 'follow',
    headers: { Accept: 'application/json' },
    timeoutMs: RPC_REGISTRY_FETCH_TIMEOUT_MS,
    fetcher: fetchFunction,
    responseType: 'response',
    acceptHttpErrors: 'status-only'
  })
  if (!response.ok) throw new Error(`RPC registry returned HTTP ${response.status}`)
  const registry = parseRpcRegistryDocument(await response.json())
  if (!registry) throw new Error('RPC registry returned an invalid document')
  return registry
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isSupportedProbe(value: unknown): value is RpcRegistryChain['probe'] {
  return (
    value === 'zcash-lightwalletd-grpc-web' ||
    value === 'evm-json-rpc' ||
    value === 'bitcoin-esplora' ||
    value === 'solana-json-rpc' ||
    value === 'near-json-rpc' ||
    value === 'dash-insight'
  )
}

function isSafeRpcUrl(value: unknown): value is string {
  if (!isNonEmptyString(value)) return false
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      value.length <= 2_048
    )
  } catch {
    return false
  }
}
