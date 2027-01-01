import { findBuiltinEvmNetworkConfig, NETWORKS } from '@/config/networks'
import {
  evmExplorerTarget,
  getZcashExplorerOptions,
  nativeExplorerSources
} from '@/lib/block-explorer-preferences'
import {
  CHAIN_FAMILY_POLICY,
  isChainFamilyEnabled,
  type AdapterFamily
} from '@/config/multichain-feature-flags'
import type {
  ChainEndpointSettings,
  ChainRpcProtocol,
  CustomChainExplorer
} from '@/core/chains/chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import {
  getEvmRpcEndpointOptions,
  resolveBitcoinRpcEndpointOptions,
  resolveNearRpcEndpointOptions,
  resolveSolanaRpcEndpointOptions,
  resolveDashRpcEndpointOptions
} from '@/infrastructure/chains/managed-rpc-endpoints'
import { getZcashChainId } from '@/core/chains/registry'
import type { RpcEndpointGroup } from '@/config/rpc-endpoints'

interface RpcEndpointPreset {
  readonly id: string
  readonly label: string
  readonly url: string
}

export interface RpcChainOption {
  readonly chainId: string
  readonly label: string
  readonly iconChain: string
  readonly protocol: ChainRpcProtocol
  readonly defaultUrl: string
  readonly presets?: readonly RpcEndpointPreset[]
}

export interface ExplorerChainOption {
  readonly chainId: string
  readonly label: string
  readonly iconChain: string
  readonly defaultUrl: string
  readonly defaultTransactionPath: string
  readonly presets?: readonly CustomChainExplorer[]
}

export interface NetworkSettingsOption {
  readonly chainId: string
  readonly label: string
  readonly iconChain: string
  readonly source: 'builtin' | 'custom'
  readonly numericChainId?: number
  readonly currencySymbol: string
}

interface SettingsEntry {
  readonly network: NetworkSettingsOption
  readonly explorer: Pick<CustomChainExplorer, 'baseUrl' | 'transactionPath'>
  readonly rpcPresets?: () => readonly RpcEndpointPreset[]
}

function builtin(
  network: { readonly chainId: string; readonly displayName: string },
  explorer: SettingsEntry['explorer'],
  iconChain: string,
  currencySymbol: string,
  rpcPresets: SettingsEntry['rpcPresets']
): SettingsEntry {
  return {
    network: {
      chainId: network.chainId,
      label: network.displayName,
      iconChain,
      source: 'builtin',
      currencySymbol
    },
    explorer,
    rpcPresets
  }
}

type SettingsSource = (settings: ChainEndpointSettings) => readonly SettingsEntry[]

const settingsSources = {
  bitcoin: () => {
    const { config, target } = nativeExplorerSources.bitcoin(DEFAULT_NETWORK)
    return [
      builtin(config, target, 'btc', 'BTC', () =>
        resolveBitcoinRpcEndpointOptions(DEFAULT_NETWORK).map(endpoint =>
          Object.freeze({
            id: endpoint.id,
            label: endpoint.id === 'mempool-space' ? 'mempool.space' : 'Blockstream',
            url: endpoint.baseUrl
          })
        )
      )
    ]
  },
  evm: settings =>
    resolveEvmNetworkCatalog(DEFAULT_NETWORK, settings).map(network => {
      const { chainId, iconChain, source, numericChainId, nativeCurrency } = network
      const builtinNetwork = findBuiltinEvmNetworkConfig(DEFAULT_NETWORK, chainId)
      const custom =
        source === 'custom'
          ? settings.customEvmNetworks.find(item => item.chainId === chainId)
          : undefined
      return {
        network: {
          chainId,
          label: network.displayName,
          iconChain,
          source,
          numericChainId,
          currencySymbol: nativeCurrency.symbol
        },
        explorer: evmExplorerTarget(
          builtinNetwork?.explorerUrl ?? custom?.explorer?.baseUrl ?? '',
          custom?.explorer?.transactionPath
        ),
        rpcPresets: () =>
          builtinNetwork
            ? getEvmRpcEndpointOptions(DEFAULT_NETWORK, chainId)
            : [
                Object.freeze({
                  id: 'default',
                  label: custom?.rpc.label ?? 'Default',
                  url: custom?.rpc.url ?? network.rpcUrl
                })
              ]
      }
    }),
  solana: () => {
    const { config, target } = nativeExplorerSources.solana(DEFAULT_NETWORK)
    return [
      builtin(config, target, 'sol', 'SOL', () => resolveSolanaRpcEndpointOptions(config.cluster))
    ]
  },
  near: () => {
    const { config, target } = nativeExplorerSources.near(DEFAULT_NETWORK)
    return [
      builtin(config, target, 'near', 'NEAR', () => resolveNearRpcEndpointOptions(config.network))
    ]
  },
  dash: () => {
    const { config, target } = nativeExplorerSources.dash(DEFAULT_NETWORK)
    return [
      builtin(config, target, 'dash', 'DASH', () => resolveDashRpcEndpointOptions(DEFAULT_NETWORK))
    ]
  }
} satisfies Partial<Record<Exclude<AdapterFamily, 'zcash'>, SettingsSource>>

function enabledSettings(settings: ChainEndpointSettings) {
  const entries: (SettingsEntry & { family: AdapterFamily })[] = []
  for (const family of Object.keys(settingsSources) as (keyof typeof settingsSources)[]) {
    if (!isChainFamilyEnabled(family, __ENABLED_CHAIN_FEATURE_FLAGS__)) continue
    for (const entry of settingsSources[family](settings)) entries.push({ ...entry, family })
  }
  return entries
}

function zcashSettingsIdentity() {
  return {
    chainId: getZcashChainId(DEFAULT_NETWORK),
    label: DEFAULT_NETWORK === 'testnet' ? 'Zcash Testnet' : 'Zcash',
    iconChain: 'zec'
  }
}

export function buildNetworkSettingsOptions(
  settings: ChainEndpointSettings
): readonly NetworkSettingsOption[] {
  return Object.freeze([
    Object.freeze({
      ...zcashSettingsIdentity(),
      source: 'builtin' as const,
      currencySymbol: 'ZEC'
    }),
    ...enabledSettings(settings).map(({ network }) => Object.freeze(network))
  ])
}

export function buildZcashRpcChainOption(groups: readonly RpcEndpointGroup[]): RpcChainOption {
  return {
    ...zcashSettingsIdentity(),
    protocol: CHAIN_FAMILY_POLICY.zcash.rpcProtocol,
    defaultUrl: NETWORKS[DEFAULT_NETWORK].rpcUrl,
    presets: groups.find(group => group.chain === 'zcash')?.options
  }
}

export function buildRpcChainOptions(settings: ChainEndpointSettings): readonly RpcChainOption[] {
  return Object.freeze(
    enabledSettings(settings).flatMap(({ family, network, rpcPresets }) => {
      const protocol = CHAIN_FAMILY_POLICY[family].rpcProtocol
      if (!protocol || !rpcPresets) return []
      const { chainId, label, iconChain } = network
      const presets = rpcPresets()
      return [
        Object.freeze({ chainId, label, iconChain, protocol, defaultUrl: presets[0].url, presets })
      ]
    })
  )
}

export function buildExplorerChainOptions(
  settings: ChainEndpointSettings
): readonly ExplorerChainOption[] {
  const { defaultExplorer, presets } = getZcashExplorerOptions(DEFAULT_NETWORK, settings)
  return Object.freeze([
    Object.freeze({
      ...zcashSettingsIdentity(),
      defaultUrl: defaultExplorer.baseUrl,
      defaultTransactionPath: defaultExplorer.transactionPath,
      presets
    }),
    ...enabledSettings(settings).map(({ network: { chainId, label, iconChain }, explorer }) =>
      Object.freeze({
        chainId,
        label,
        iconChain,
        defaultUrl: explorer.baseUrl,
        defaultTransactionPath: explorer.transactionPath
      })
    )
  ])
}
