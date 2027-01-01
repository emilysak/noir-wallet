import { CHAIN_FAMILY_POLICY, type AdapterFamily } from '@/config/multichain-feature-flags'
import { defineChainCapabilities } from '@/core/chains/registry/operations'
import type { RpcAdapter } from '@/core/chains/contracts/network'
import type { ChainRpcProtocol } from '@/core/chains/chain-endpoint-settings'
import { getZcashChainId, getBitcoinChainId } from '@/core/chains/registry'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { attestBitcoinEsploraEndpoint } from '@/infrastructure/chains/bitcoin'
import { attestEvmRpcEndpoint } from '@/infrastructure/chains/evm'
import { attestNearRpcEndpoint } from '@/infrastructure/chains/near/near-network-attestation'
import { attestSolanaRpcEndpoint } from '@/infrastructure/chains/solana/solana-network-attestation'
import { attestZcashLightwalletdEndpoint } from '@/infrastructure/chains/zcash/lightwalletd-client'
import { attestDashInsightEndpoint } from '@/infrastructure/chains/dash'
import { getDashChainId } from '@/core/chains/registry'

const endpoints = defineChainCapabilities('rpc', {
  evm: { attest: attestEvmRpcEndpoint },
  near: { attest: attestNearRpcEndpoint },
  solana: { attest: attestSolanaRpcEndpoint },
  bitcoin: {
    attest: ({ chainId, rpcUrl, signal }) => {
      if (chainId !== getBitcoinChainId(DEFAULT_NETWORK))
        throw new Error('Invalid Bitcoin RPC network')
      return attestBitcoinEsploraEndpoint(chainId, rpcUrl, signal)
    }
  },
  zcash: {
    attest: ({ chainId, rpcUrl, signal }) => {
      if (chainId !== getZcashChainId(DEFAULT_NETWORK)) throw new Error('Invalid Zcash RPC network')
      return attestZcashLightwalletdEndpoint({
        network: DEFAULT_NETWORK,
        baseUrl: rpcUrl,
        signal
      })
    }
  },
  dash: {
    attest: ({ chainId, rpcUrl, signal }) => {
      if (chainId !== getDashChainId(DEFAULT_NETWORK)) throw new Error('Invalid Dash RPC network')
      return attestDashInsightEndpoint(chainId, rpcUrl, signal)
    }
  }
} satisfies Partial<Record<AdapterFamily, RpcAdapter>>)

const rpcAdapters = new Map<ChainRpcProtocol, RpcAdapter & { family: AdapterFamily }>()
for (const endpoint of Object.values(endpoints)) {
  const protocol = CHAIN_FAMILY_POLICY[endpoint.family].rpcProtocol
  if (rpcAdapters.has(protocol)) throw new Error('Duplicate RPC protocol')
  rpcAdapters.set(protocol, endpoint)
}

export async function attestChainRpc(
  chainId: string,
  protocol: ChainRpcProtocol,
  rpcUrl: string,
  signal?: AbortSignal
) {
  const adapter = rpcAdapters.get(protocol)
  if (!adapter) throw new Error('Unsupported RPC protocol')
  await adapter.attest({ chainId, rpcUrl, signal })
}

export function requireRpcAdapter(family: string, protocol: ChainRpcProtocol) {
  if (rpcAdapters.get(protocol)?.family !== family)
    throw new Error('This chain does not have an active custom RPC adapter in this build')
}
