import { dashTransactionNetworkAdapter } from '@/infrastructure/chains/dash/dash-transaction-network-adapter'
import { bindNativeRecovery, bindTransfer } from '../trusted-transaction-bindings'
import type { BackgroundDashTransferController } from './dash-transfer-controller'

export const dashTrustedCapabilities = {
  monitor: { getStatus: dashTransactionNetworkAdapter.getTransactionStatus },
  transaction: (controller: BackgroundDashTransferController) => bindTransfer(controller),
  recovery: bindNativeRecovery
}
