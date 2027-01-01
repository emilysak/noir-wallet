import { readAdapters } from '@/infrastructure/chains/readers'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { resolveDashRuntimeNetworkConfig } from '@/core/chains/dash/runtime-config'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import {
  createConfiguredDashInsightClient,
  IndexedDbDashDiscoveryRepository,
  readDashPortfolioSource
} from '@/infrastructure/chains/dash'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { readActiveNativeAccount } from '../native/active-native-account'
import { createDashDerivationClient } from './dash-transfer'
import type { Network } from '@/types'

export function createBackgroundDashBalanceReader(
  network: Network,
  settings?: ChainEndpointSettings
) {
  return readAdapters.dash.balance(() => {
    const { chainId, rpcUrl } = resolveDashRuntimeNetworkConfig(network, settings)
    const rpc = createConfiguredDashInsightClient(network, rpcUrl)
    const derivation = createDashDerivationClient()
    const repository = new IndexedDbDashDiscoveryRepository()
    const storage = new IndexedDbStorageV2Repository()
    return {
      chainId,
      readSource: async input => {
        const active = await readActiveNativeAccount(storage, chainId, 'Dash')
        if (!active) throw new Error('The active Account has no Dash account')
        return readDashPortfolioSource({
          ...input,
          accountIndex: active.account.accountIndex,
          rpc,
          derivation,
          repository
        })
      }
    }
  })
}

export function createDefaultDashBalanceReader(settings?: ChainEndpointSettings) {
  return createBackgroundDashBalanceReader(DEFAULT_NETWORK, settings)
}
