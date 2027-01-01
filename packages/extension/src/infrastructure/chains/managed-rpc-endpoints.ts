import type { Network } from '@/types'
import {
  findBuiltinEvmNetworkConfig,
  getSolanaNetworkConfig,
  type NearNetwork,
  type SolanaCluster
} from '@/config/networks'
import {
  getDefaultEvmRpcEndpoint,
  RPC_BUNDLED_ENDPOINT_POOLS,
  RPC_DEFAULT_ENDPOINTS,
  type RpcEndpointOption
} from '@/config/rpc-endpoints'
import { getBitcoinChainId, getDashChainId } from '@/core/chains/registry'
import { getManagedRpcEndpointOptions } from './rpc-registry-client'

interface BitcoinEsploraEndpointConfig {
  readonly id: string
  readonly baseUrl: string
}

function managedOrDefault(
  managed: readonly RpcEndpointOption[],
  fallback: RpcEndpointOption
): readonly RpcEndpointOption[] {
  return managed.length > 0 ? managed : [fallback]
}

export function getEvmRpcEndpointOptions(
  network: Network,
  chainId: string
): readonly RpcEndpointOption[] {
  if (!findBuiltinEvmNetworkConfig(network, chainId)) {
    throw new Error(`No built-in EVM network configured for ${chainId}`)
  }
  const managed = getManagedRpcEndpointOptions(chainId, network, 'evm-json-rpc')
  const endpoints =
    chainId === 'eip155:1' ? managed.filter(endpoint => endpoint.id !== 'deltarpc') : managed
  return managedOrDefault(endpoints, getDefaultEvmRpcEndpoint(network, chainId))
}

export function resolveBitcoinRpcEndpointOptions(
  network: Network
): readonly BitcoinEsploraEndpointConfig[] {
  const managed = getManagedRpcEndpointOptions(
    getBitcoinChainId(network),
    network,
    'bitcoin-esplora'
  )
  return managedOrDefault(managed, RPC_DEFAULT_ENDPOINTS.bitcoin[network]).map(endpoint => ({
    id: endpoint.id,
    baseUrl: endpoint.url
  }))
}

export function resolveSolanaRpcEndpointOptions(
  cluster: SolanaCluster
): readonly RpcEndpointOption[] {
  const managed = getManagedRpcEndpointOptions(
    getSolanaNetworkConfig(cluster).chainId,
    cluster === 'mainnet' ? 'mainnet' : 'testnet',
    'solana-json-rpc'
  )
  return managedOrDefault(managed, RPC_DEFAULT_ENDPOINTS.solana[cluster])
}

export function resolveDashRpcEndpointOptions(network: Network): readonly RpcEndpointOption[] {
  const managed = getManagedRpcEndpointOptions(getDashChainId(network), network, 'dash-insight')
  return managedOrDefault(managed, RPC_DEFAULT_ENDPOINTS.dash[network])
}

export function resolveNearRpcEndpointOptions(network: NearNetwork): readonly RpcEndpointOption[] {
  const managed = getManagedRpcEndpointOptions(`near:${network}`, network, 'near-json-rpc')
  if (managed.length > 0) return managed
  return RPC_BUNDLED_ENDPOINT_POOLS.near[network].map(endpoint => ({
    id: endpoint.id,
    label: endpoint.label,
    url: new URL(endpoint.url).toString()
  }))
}
