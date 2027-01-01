import type { HistoryProviders } from '@/infrastructure/chains/readers'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { AddressGatedChainRegistry } from '@/core/chains/registry'
import {
  configureBitcoinHistory,
  configureEvmHistory,
  configureNearHistory,
  configureSolanaHistory,
  configureDashHistory
} from '@/infrastructure/activity/configured-history-sources'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { createBitcoinActivityReader } from '../chains/bitcoin/bitcoin-activity-reader'
import { createEvmActivityReader } from '../chains/evm/evm-activity-reader'
import { createNearActivityReader } from '../chains/near/near-activity-reader'
import { createSolanaActivityReader } from '../chains/solana/solana-activity-reader'
import { createDashActivityReader } from '../chains/dash/dash-activity-reader'
import type { HistoryReaderContext } from './history-bindings'
import { resolveConfiguredBitcoinRpcUrl } from '../settings/chain-endpoint-settings'

interface ActivityReaderContext
  extends
    HistoryReaderContext,
    Pick<
      Parameters<typeof createEvmActivityReader>[1],
      'isHistoryActive' | 'onSwapReceiptObserved' | 'onTokenReceipts'
    >,
    Pick<Parameters<typeof createNearActivityReader>[1], 'readNearPrivateExecutionAddress'> {
  readonly chains: AddressGatedChainRegistry
  readonly endpointSettings?: ChainEndpointSettings
}

export function createActivityReaders(context: ActivityReaderContext) {
  const config = {
    network: DEFAULT_NETWORK,
    chainIds: new Set(context.chains.list().map(chain => chain.id)),
    endpointSettings: context.endpointSettings
  }
  const providers = {
    bitcoin: createBitcoinActivityReader(
      configureBitcoinHistory(
        config,
        context.endpointSettings && resolveConfiguredBitcoinRpcUrl(context.endpointSettings)
      ),
      context
    ),
    near: createNearActivityReader(configureNearHistory(config), context),
    evm: createEvmActivityReader(configureEvmHistory(config), context),
    solana: createSolanaActivityReader(configureSolanaHistory(config), context),
    dash: createDashActivityReader(configureDashHistory(config), context)
  } satisfies HistoryProviders
  return { providers, refreshSwapReceipt: providers.evm.refreshSwapReceipt }
}
