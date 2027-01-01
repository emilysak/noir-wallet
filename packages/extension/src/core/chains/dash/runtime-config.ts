import { getDashNetworkConfig, type DashNetworkConfig } from '@/config/networks'
import type { Network } from '@/types'
import { resolveRuntimeRpcConfig } from '../chain-endpoint-settings'

export function resolveDashRuntimeNetworkConfig(
  networkMode: Network,
  settingsValue?: unknown
): DashNetworkConfig {
  return resolveRuntimeRpcConfig(getDashNetworkConfig(networkMode), settingsValue, 'dash-insight')
}
