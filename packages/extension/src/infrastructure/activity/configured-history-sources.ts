import { getBitcoinNetworkConfig, getEvmNetworkConfigs } from '@/config/networks'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/near/runtime-config'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana/runtime-config'
import { resolveDashRuntimeNetworkConfig } from '@/core/chains/dash/runtime-config'
import type { Network } from '@/types'
import {
  createBitcoinActivityHistorySource,
  createConfiguredBitcoinEsploraClient
} from '../chains/bitcoin'
import { createEvmHistoryRoutes, createConfiguredEvmRpcClient } from '../chains/evm'
import {
  BASE_ACROSS_CHAIN_ID,
  createBaseAcrossReceiptHistory
} from '../chains/evm/evm-base-across-receipts'
import { createNearActivityHistorySource } from '../chains/near'
import {
  createConfiguredSolanaRpcClient,
  createSolanaActivityHistorySource
} from '../chains/solana'
import { createConfiguredDashInsightClient, createDashActivityHistorySource } from '../chains/dash'

interface HistorySourceConfig {
  readonly network: Network
  readonly chainIds: ReadonlySet<string>
  readonly endpointSettings?: ChainEndpointSettings
}

export function configureBitcoinHistory(
  { network, chainIds }: HistorySourceConfig,
  customRpcUrl?: string
) {
  const bitcoinNetwork = getBitcoinNetworkConfig(network)
  return {
    bitcoinNetwork,
    bitcoinHistory: chainIds.has(bitcoinNetwork.chainId)
      ? createBitcoinActivityHistorySource({
          chainId: bitcoinNetwork.chainId,
          assetId: `${bitcoinNetwork.chainId}/slip44:0`,
          requiredConfirmations: bitcoinNetwork.requiredConfirmations,
          rpc: createConfiguredBitcoinEsploraClient(network, customRpcUrl)
        })
      : undefined
  }
}

export function configureEvmHistory({ network, chainIds }: HistorySourceConfig) {
  const evmNetworks = getEvmNetworkConfigs(network).filter(config => chainIds.has(config.chainId))
  const base = evmNetworks.find(config => config.chainId === BASE_ACROSS_CHAIN_ID)
  return {
    evmHistory: createEvmHistoryRoutes(evmNetworks),
    baseAcrossHistory: base
      ? createBaseAcrossReceiptHistory({
          nativeAssetId: `${base.chainId}/slip44:${base.nativeCurrency.slip44Reference}`,
          rpc: createConfiguredEvmRpcClient(network, base)
        })
      : undefined
  }
}

export function configureSolanaHistory({
  network,
  chainIds,
  endpointSettings
}: HistorySourceConfig) {
  const solanaNetwork = resolveSolanaRuntimeNetworkConfig(network, endpointSettings)
  return {
    solanaNetwork,
    solanaHistory: chainIds.has(solanaNetwork.chainId)
      ? createSolanaActivityHistorySource({
          chainId: solanaNetwork.chainId,
          rpc: createConfiguredSolanaRpcClient({
            chainId: solanaNetwork.chainId,
            rpcUrl: solanaNetwork.rpcUrl
          })
        })
      : undefined
  }
}

export function configureDashHistory({ network, chainIds, endpointSettings }: HistorySourceConfig) {
  const dashNetwork = resolveDashRuntimeNetworkConfig(network, endpointSettings)
  return {
    dashNetwork,
    dashHistory: chainIds.has(dashNetwork.chainId)
      ? createDashActivityHistorySource({
          chainId: dashNetwork.chainId,
          assetId: `${dashNetwork.chainId}/slip44:5`,
          requiredConfirmations: dashNetwork.requiredConfirmations,
          rpc: createConfiguredDashInsightClient(network, dashNetwork.rpcUrl)
        })
      : undefined
  }
}

export function configureNearHistory({ network, chainIds, endpointSettings }: HistorySourceConfig) {
  const nearNetwork = resolveNearRuntimeNetworkConfig(network, endpointSettings)
  return {
    nearNetwork,
    nearHistory:
      chainIds.has(nearNetwork.chainId) && network === 'mainnet'
        ? createNearActivityHistorySource({ chainId: nearNetwork.chainId })
        : undefined
  }
}
