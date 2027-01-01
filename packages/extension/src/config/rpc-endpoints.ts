export type RpcEndpointChain = 'zcash'
export type RpcEndpointId = string

export interface RpcEndpointOption {
  id: RpcEndpointId
  label: string
  url: string
}

export interface RpcEndpointGroup {
  chain: RpcEndpointChain
  label: string
  iconChain: string
  options: RpcEndpointOption[]
}

export const RPC_REGISTRY_URL = 'https://rpc.zknoir.com/v1/rpc-endpoints?scope=multichain'
export const RPC_PROBE_TIMEOUT_MS = 5_000
export const RPC_REGISTRY_FETCH_TIMEOUT_MS = 3_000
export const BROADCAST_POLICY = Object.freeze({ maxEndpoints: 5 })
export const MAX_GRPC_WEB_RESPONSE_BYTES = 1_048_576

export const RPC_DEFAULT_ENDPOINTS = {
  zcash: {
    mainnet: {
      id: 'zec-rocks',
      label: 'zec.rocks',
      url: 'https://zjs.zec.rocks'
    },
    testnet: {
      id: 'deltarpc',
      label: 'DeltaRPC',
      url: 'https://zcash-wallet-grpc-testnet.deltarpc.com'
    }
  },
  evm: {
    mainnet: {
      'eip155:1': {
        id: 'publicnode',
        label: 'PublicNode',
        url: 'https://ethereum-rpc.publicnode.com'
      },
      'eip155:56': {
        id: 'official',
        label: 'BNB Chain',
        url: 'https://bsc-dataseed.bnbchain.org'
      },
      'eip155:42161': { id: 'drpc', label: 'dRPC', url: 'https://arbitrum.drpc.org' },
      'eip155:8453': { id: 'official', label: 'Base', url: 'https://mainnet.base.org' },
      'eip155:137': { id: 'drpc', label: 'dRPC', url: 'https://polygon.drpc.org' }
    },
    testnet: {
      'eip155:11155111': {
        id: 'publicnode',
        label: 'PublicNode',
        url: 'https://ethereum-sepolia-rpc.publicnode.com'
      },
      'eip155:97': {
        id: 'official',
        label: 'BNB Chain',
        url: 'https://bsc-testnet-dataseed.bnbchain.org'
      },
      'eip155:421614': {
        id: 'official',
        label: 'Arbitrum',
        url: 'https://sepolia-rollup.arbitrum.io/rpc'
      },
      'eip155:84532': { id: 'official', label: 'Base', url: 'https://sepolia.base.org' },
      'eip155:80002': { id: 'drpc', label: 'dRPC', url: 'https://polygon-amoy.drpc.org' }
    }
  },
  bitcoin: {
    mainnet: { id: 'mempool-space', label: 'mempool.space', url: 'https://mempool.space/api/' },
    testnet: {
      id: 'mempool-space',
      label: 'mempool.space',
      url: 'https://mempool.space/testnet/api/'
    }
  },
  solana: {
    mainnet: { id: 'delta', label: 'Delta', url: 'https://solana.deltarpc.com/' },
    devnet: { id: 'official', label: 'Official', url: 'https://api.devnet.solana.com' },
    testnet: { id: 'official', label: 'Official', url: 'https://api.testnet.solana.com' }
  },
  near: {
    mainnet: { id: 'fastnear', label: 'Fastnear', url: 'https://free.rpc.fastnear.com' },
    testnet: { id: 'official', label: 'Official', url: 'https://rpc.testnet.near.org' }
  },
  dash: {
    mainnet: {
      id: 'insight',
      label: 'Dash Insight',
      url: 'https://insight.dash.org/insight-api/'
    },
    testnet: {
      id: 'insight',
      label: 'Dash Insight',
      url: 'https://insight.testnet.networks.dash.org/insight-api/'
    }
  }
} as const

export const RPC_BUNDLED_ENDPOINT_POOLS = {
  near: {
    mainnet: [
      { id: 'fastnear', label: 'Fastnear', url: 'https://free.rpc.fastnear.com' },
      { id: 'delta', label: 'Delta', url: 'https://nearinner.deltarpc.com' },
      { id: 'official', label: 'NEAR', url: 'https://rpc.mainnet.near.org' }
    ],
    testnet: [
      { id: 'official', label: 'NEAR', url: 'https://rpc.testnet.near.org' },
      { id: 'fastnear', label: 'Fastnear', url: 'https://test.rpc.fastnear.com' }
    ]
  }
} as const

export function getDefaultEvmRpcEndpoint(
  network: 'mainnet' | 'testnet',
  chainId: string
): RpcEndpointOption {
  const endpoints: Readonly<Record<string, RpcEndpointOption | undefined>> =
    RPC_DEFAULT_ENDPOINTS.evm[network]
  const endpoint = endpoints[chainId]
  if (!endpoint) throw new Error(`No EVM RPC endpoint configured for ${chainId}`)
  return endpoint
}

export const RPC_ENDPOINT_GROUPS: RpcEndpointGroup[] = [
  {
    chain: 'zcash',
    label: 'Zcash',
    iconChain: 'zec',
    options: [
      RPC_DEFAULT_ENDPOINTS.zcash.mainnet,
      {
        id: 'deltarpc-web',
        label: 'DeltaRPC Singapore Proxy',
        url: 'https://zcashwebrpc.deltarpc.com'
      }
    ]
  }
]
