import { dashState } from './runtime-state'
import { CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import { resolveDashRuntimeNetworkConfig } from '@/core/chains/dash/runtime-config'
import {
  createConfiguredDashInsightClient,
  ChromeSessionDashPendingTransferStore
} from '@/infrastructure/chains/dash'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { DashTransactionMonitor } from '@/services/chains/dash/dash-transaction-monitor'
import { getTrustedChainAdapter } from '../index'
import { areDashOperationsEnabled } from '../../bootstrap/feature-flags'
import { backgroundState } from '../../bootstrap/runtime-state'
import { dashTransferHandlers } from '../../messaging/handlers/transfers/dash'
import {
  createBackgroundNativeTransactionMonitor,
  DASH_TRANSACTION_MONITOR_ALARM
} from '../native/native-transaction-monitor'
import type { RuntimeBindings } from '../runtime-bindings'
import { createBackgroundDashTransferController } from './dash-transfer'

export const dashRuntime = {
  enabled: areDashOperationsEnabled(),
  handlers: dashTransferHandlers,
  controller: () => dashState.controller,
  pending: {
    store: new ChromeSessionDashPendingTransferStore(),
    label: CHAIN_FAMILY_POLICY.dash.label
  },
  monitor: {
    phase: 'startup',
    alarm: DASH_TRANSACTION_MONITOR_ALARM,
    current: () => dashState.monitor,
    onError: error => console.warn('[Dash Transaction Monitor] Poll failed:', error)
  },
  mount: ({ settings }) => {
    const enabled = areDashOperationsEnabled()
    const controller = createBackgroundDashTransferController(
      backgroundState.intentsProtocolAssets,
      settings
    )
    dashState.controller = enabled ? controller : null
    const scope = resolveDashRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
    dashState.monitor = createBackgroundNativeTransactionMonitor({
      family: 'dash',
      chainId: scope.chainId,
      alarm: DASH_TRANSACTION_MONITOR_ALARM,
      label: CHAIN_FAMILY_POLICY.dash.label,
      controller: getTrustedChainAdapter({
        family: 'dash',
        capability: 'recovery',
        scope: controller
      }).recovery,
      monitor: new DashTransactionMonitor({
        repository: new IndexedDbTransactionRepository(),
        chainId: scope.chainId,
        rpc: createConfiguredDashInsightClient(DEFAULT_NETWORK, scope.rpcUrl),
        requiredConfirmations: scope.requiredConfirmations
      })
    })
  }
} satisfies RuntimeBindings['dash']
