import { mergeActivityHistoryItems } from '@/core/activity'
import type { HistoryProvider, HistoryReader } from '@/core/chains/contracts/history'
import type { configureDashHistory } from '@/infrastructure/activity/configured-history-sources'
import { IndexedDbDashDiscoveryRepository } from '@/infrastructure/chains/dash'
import { formatLogError, logger } from '@/lib/logger'
import { ACTIVITY_HISTORY_CACHE_ITEM_LIMIT } from '../../activity/activity-history-cache'
import type { HistoryReaderContext } from '../../activity/history-bindings'

export function createDashActivityReader(
  { dashNetwork, dashHistory }: ReturnType<typeof configureDashHistory>,
  { onHistoryRead }: HistoryReaderContext
): HistoryProvider {
  const discovery = dashHistory ? new IndexedDbDashDiscoveryRepository() : undefined
  const refresh: HistoryReader['refresh'] = async ({ scope, fallback: fallbackItems }) => {
    if (!dashHistory || !discovery) return Object.freeze([])
    try {
      const state = await discovery.get(scope, dashNetwork.chainId)
      if (!state) return fallbackItems
      const fresh = await dashHistory.readAddressActivity({
        scope,
        ownedAddresses: state.addresses.map(address => address.address)
      })
      onHistoryRead?.(scope, dashNetwork.chainId)
      return mergeActivityHistoryItems(fallbackItems, fresh, ACTIVITY_HISTORY_CACHE_ITEM_LIMIT)
    } catch (error) {
      logger.warn(
        `Dash activity refresh failed: ${formatLogError(error)}`,
        scope.keyDomainId,
        scope.accountId
      )
      return fallbackItems
    }
  }
  return {
    createReader: chain =>
      dashHistory && chain.id === dashNetwork.chainId ? { refresh } : undefined
  }
}
