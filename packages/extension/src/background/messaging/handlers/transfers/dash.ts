import { dashState } from '../../../chains/dash/runtime-state'
import { getTrustedChainAdapter } from '../../../chains/index'
import { createDashWalletRuntimeError } from '@/core/chains/dash'
import { mapDashWalletRuntimeError } from '../../../chains/dash/dash-wallet-runtime-error'
import { DASH_TRANSACTION_MONITOR_ALARM } from '../../../chains/native/native-transaction-monitor'
import { registerTransferHandlers } from './operation'

export const { handlers: dashTransferHandlers } = registerTransferHandlers({
  family: 'dash',
  current: () => dashState.controller,
  bindTransaction: (family, scope) =>
    getTrustedChainAdapter({ family, capability: 'transaction', scope }).transaction,
  prepare: (
    controller,
    message: { intent: unknown; nearIntentsBinding?: unknown; maximum?: unknown }
  ) =>
    controller.prepare(message.intent, message.nearIntentsBinding, {
      maximum: message.maximum === true
    }),
  createError: createDashWalletRuntimeError,
  mapError: mapDashWalletRuntimeError,
  monitorAlarm: DASH_TRANSACTION_MONITOR_ALARM,
  approvalSigningHost: true
})
