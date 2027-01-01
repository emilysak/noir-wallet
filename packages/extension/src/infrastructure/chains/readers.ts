import { isAdapterFamily, type AdapterFamily } from '@/config/multichain-feature-flags'
import { getEvmNetworkConfigs } from '@/config/networks'
import { defineChainCapabilities } from '@/core/chains/registry/operations'
import { createBitcoinBalanceReaderFactory } from './bitcoin/balance-reader'
import { createEvmBalanceReaderFactory } from './evm/balance-readers'
import { createZcashBalanceReaderFactory } from './zcash/balance-reader'
import type { BalanceReader } from '@/core/chains/contracts/balance'
import type { HistoryProvider, HistoryRegistration } from '@/core/chains/contracts/history'
import {
  createInitialProductChainRegistry,
  parseChainId,
  type AddressGatedChainRegistry,
  type ChainDefinition
} from '@/core/chains/registry'
import type { Network } from '@/types'
import {
  SingleChainPortfolioCoordinator,
  type SingleChainPortfolioCoordinatorOptions
} from '@/infrastructure/portfolio/single-chain-portfolio-coordinator'

export type BalanceReaderContext = Pick<
  SingleChainPortfolioCoordinatorOptions,
  'storageRepository' | 'cacheRepository' | 'chains' | 'assets' | 'canCommit' | 'isNetworkEnabled'
>

export type BalanceReaderFactory = (
  chain: ChainDefinition,
  context: BalanceReaderContext
) => BalanceReader

export type BalanceReaderFactories = Readonly<Record<AdapterFamily, BalanceReaderFactory>>

function createSingleChainBalanceReaderFactory(
  createSource: () => Pick<SingleChainPortfolioCoordinatorOptions, 'chainId' | 'readSource'>
): BalanceReaderFactory {
  return (chain, context) => {
    const source = createSource()
    if (parseChainId(source.chainId).id !== chain.id) {
      throw new Error(`Missing matching balance source for ${chain.id}`)
    }
    if (typeof source.readSource !== 'function') {
      throw new Error(`Invalid balance source for ${chain.id}`)
    }
    return new SingleChainPortfolioCoordinator({ ...context, ...source, family: chain.family })
  }
}

export function registerBalanceReaders(
  context: BalanceReaderContext,
  factories: Partial<BalanceReaderFactories>
) {
  return context.chains.list().flatMap(chain => {
    if (!isAdapterFamily(chain.family)) return []
    const createReader = factories[chain.family]
    if (!createReader) throw new Error(`Missing matching balance source for ${chain.id}`)
    return [{ chainId: chain.id, reader: createReader(chain, context) }]
  })
}

interface ReadCapability {
  balance: (...args: never[]) => BalanceReaderFactory
  supplementalCache: (chain: ChainDefinition) => 'shared' | 'external' | null
}

export const readAdapters = defineChainCapabilities('read', {
  zcash: { balance: createZcashBalanceReaderFactory, supplementalCache: () => null },
  evm: {
    balance: createEvmBalanceReaderFactory,
    supplementalCache: chain =>
      getEvmNetworkConfigs(chain.network.kind === 'testnet' ? 'testnet' : 'mainnet').some(
        config => config.chainId === chain.id
      )
        ? 'external'
        : null
  },
  bitcoin: { balance: createBitcoinBalanceReaderFactory, supplementalCache: () => 'shared' },
  solana: { balance: createSingleChainBalanceReaderFactory, supplementalCache: () => 'shared' },
  near: {
    balance: createSingleChainBalanceReaderFactory,
    supplementalCache: chain => (chain.network.kind === 'mainnet' ? 'shared' : null)
  },
  dash: { balance: createSingleChainBalanceReaderFactory, supplementalCache: () => 'shared' }
} satisfies Record<AdapterFamily, ReadCapability>)

export type HistoryProviders = Partial<Record<AdapterFamily, HistoryProvider>> & {
  [Family in AdapterFamily as ReturnType<
    (typeof readAdapters)[Family]['supplementalCache']
  > extends null
    ? never
    : Family]: HistoryProvider
}

export function registerHistoryReaders(
  chains: AddressGatedChainRegistry,
  providers: HistoryProviders
): readonly HistoryRegistration[] {
  return chains.list().flatMap(chain => {
    if (!isAdapterFamily(chain.family)) return []
    const cache = readAdapters[chain.family].supplementalCache(chain)
    if (cache === null) return []
    const reader = providers[chain.family]?.createReader(chain)
    if (!reader) throw new Error(`Missing activity history reader for ${chain.id}`)
    if (typeof reader.refresh !== 'function') throw new Error('Invalid activity history reader')
    if (
      cache === 'external' ? typeof reader.readCache !== 'function' : reader.readCache !== undefined
    ) {
      throw new Error('Activity history cache ownership does not match the registered reader')
    }
    return [{ chain, reader }]
  })
}

export function sharedHistoryChainIds(network: Network): ReadonlySet<string> {
  return new Set(
    createInitialProductChainRegistry(network)
      .list()
      .filter(
        chain =>
          isAdapterFamily(chain.family) &&
          readAdapters[chain.family].supplementalCache(chain) === 'shared'
      )
      .map(chain => chain.id)
  )
}
