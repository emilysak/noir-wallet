import type { AdapterFamily } from '@/config/multichain-feature-flags'
import { listKeySourceAllowedAccountScopes } from '@/core/accounts/application'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { DedupPromise } from '@/lib/async-utils'
import type { TransactionMonitorResult } from '@/services/chains/transaction-monitor'
import type { NativeTransferRecoveryResult } from './native-transfer-controller'

export const NEAR_TRANSACTION_MONITOR_ALARM = 'near-transaction-monitor-alarm'
export const SOLANA_TRANSACTION_MONITOR_ALARM = 'solana-transaction-monitor-alarm'
export const DASH_TRANSACTION_MONITOR_ALARM = 'dash-transaction-monitor-alarm'
const POLL_DELAY_MINUTES = 0.5

interface NativeMonitorOptions {
  family: AdapterFamily
  chainId: string
  alarm: string
  label: string
  monitor: {
    poll(
      scopes: ReturnType<typeof listKeySourceAllowedAccountScopes>
    ): Promise<TransactionMonitorResult>
  }
  controller: { recoverSignedTransfers(): Promise<NativeTransferRecoveryResult> }
}

export function createBackgroundNativeTransactionMonitor({
  family,
  chainId,
  alarm,
  label,
  monitor,
  controller
}: NativeMonitorOptions) {
  const storageRepository = new IndexedDbStorageV2Repository()

  async function poll() {
    const recovery = await controller.recoverSignedTransfers()
    const snapshot = await readActiveStorageV2Snapshot(storageRepository)
    const scopes = snapshot
      ? listKeySourceAllowedAccountScopes({
          keyDomains: snapshot.keyDomains,
          chainAccounts: snapshot.chainAccounts,
          chainId,
          family
        })
      : Object.freeze([])
    const result = await monitor.poll(scopes)
    const errors = recovery.errors + result.errors
    if (errors > 0) console.warn(`[${label} Transaction Monitor] ${errors} observation(s) failed`)
    if (recovery.pending > 0 || result.checked > 0 || errors > 0) {
      await chrome.alarms.create(alarm, { delayInMinutes: POLL_DELAY_MINUTES })
    } else {
      await chrome.alarms.clear(alarm)
    }
    return Object.freeze({
      checked: result.checked + recovery.attempted,
      applied: result.applied + recovery.broadcast,
      unchanged: result.unchanged + recovery.pending,
      errors
    })
  }

  const inFlight = new DedupPromise<TransactionMonitorResult>()
  const recheck = () => inFlight.run(poll)
  return { init: recheck, handleAlarm: recheck }
}
