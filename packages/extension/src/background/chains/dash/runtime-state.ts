import type { createBackgroundNativeTransactionMonitor } from '../native/native-transaction-monitor'
import type { createBackgroundDashTransferController } from './dash-transfer'

export const dashState = {
  monitor: null as ReturnType<typeof createBackgroundNativeTransactionMonitor> | null,
  controller: null as ReturnType<typeof createBackgroundDashTransferController> | null
}
