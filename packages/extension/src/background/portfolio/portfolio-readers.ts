import type { EvmNetworkConfig } from '@/config/networks'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { BalanceReaderFactories } from '@/infrastructure/chains/readers'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { createNearBalanceReader, createSolanaBalanceReader } from '@/services/balance/rpc-sources'
import { createBackgroundBitcoinBalanceReader } from '../chains/bitcoin/bitcoin-balance-reader'
import { createBackgroundEvmBalanceReader } from '../chains/evm/evm-balance-reader'
import { createBackgroundZcashBalanceReader } from '../chains/zcash/zcash-balance-reader'
import { createDefaultDashBalanceReader } from '../chains/dash/dash-balance-reader'
import { readDirectoryNearPrivateExecutionAddress } from '../swap/swap-runtime'

export function createPortfolioReaders(
  settings: ChainEndpointSettings,
  evmNetworks: readonly EvmNetworkConfig[]
): BalanceReaderFactories {
  return {
    bitcoin: createBackgroundBitcoinBalanceReader(DEFAULT_NETWORK),
    evm: createBackgroundEvmBalanceReader(DEFAULT_NETWORK, evmNetworks),
    near: createNearBalanceReader(DEFAULT_NETWORK, settings, ({ scope }) =>
      readDirectoryNearPrivateExecutionAddress(scope.keyDomainId, scope.accountId, scope.chainId)
    ),
    solana: createSolanaBalanceReader(DEFAULT_NETWORK, settings),
    zcash: createBackgroundZcashBalanceReader(DEFAULT_NETWORK),
    dash: createDefaultDashBalanceReader(settings)
  }
}
