import { clearBirthdayBackup } from '@/services/birthday-registry/registry'
import {
  deleteStoredNearAccessKeyLabelsForAccount,
  deleteStoredNearAccessKeyLabelsForWallet
} from '@/infrastructure/chains/near/access-keys/label-storage'
import { nearAccessKeys } from '@/infrastructure/chains/near/access-keys/storage'
import { parseAccountId } from '@/core/accounts/domain'
import { createExtensionNearIdentityPinStore } from '@/background/chains/near/near-identity-pin'
import {
  deleteNearAttachedKeySlots,
  indexedDbNearAttachedKeySlotStore
} from '@/infrastructure/keyring/near-attached-keys'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { zcashCleanup } from '../bootstrap/chain-runtime'
import { credentialLifecycle } from './credential-lifecycle'
import {
  deleteIndexedDbBitcoinChangeReservations,
  IndexedDbBitcoinChangeReservationRepository
} from '@/infrastructure/chains/bitcoin/bitcoin-change-reservation-repository'
import {
  deleteIndexedDbBitcoinDiscovery,
  IndexedDbBitcoinDiscoveryRepository
} from '@/infrastructure/chains/bitcoin/bitcoin-discovery-repository'
import {
  deleteIndexedDbBitcoinInputReservations,
  IndexedDbBitcoinInputReservationRepository
} from '@/infrastructure/chains/bitcoin/bitcoin-input-reservation-repository'
import {
  deleteIndexedDbDashDiscovery,
  IndexedDbDashDiscoveryRepository
} from '@/infrastructure/chains/dash/dash-discovery-repository'
import { ChromeSessionDashPendingTransferStore } from '@/infrastructure/chains/dash/dash-pending-transfer-store'
import {
  CredentialRemovalCoordinator,
  CredentialRemovalUnlockRequiredError
} from '@/infrastructure/keyring/migration/credential-removal-coordinator'
import {
  deleteStorageV2Persistence,
  deleteIndexedDbTransactionPersistence,
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import {
  deleteHistoryCache,
  deleteHistoryCacheByAccountScope
} from '@/infrastructure/chains/evm/evm-activity-history-cache'
import { rehydrateAccountDataStore } from '@/store/account-data-store'
import { flushWalletStore, rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import {
  commitWalletMetadataDeletion,
  commitAccountMetadataDeletion,
  completeLegacyPendingCleanup,
  coversRemovalScope,
  matchesRemovalScope,
  completeAccountMetadataDeletion,
  completeWalletMetadataDeletion,
  getAccountDeletionRecord,
  getLegacyCleanupAction,
  getLegacyPendingCleanupIds,
  getPendingAccountCleanups,
  getPendingWalletCleanups,
  getWalletDeletionRecord,
  readWalletMetadata,
  renameRetainedAccountMetadata,
  renameRetainedWalletMetadata,
  resetWalletMetadata
} from '@/lib/wallet-metadata-storage'
import { blockWalletRecords, getBlockedWalletIds, unblockWalletRecords } from '@/lib/indexed-db'
import { dappHandler } from '../dapp/dapp-handler'
import { syncScheduler } from '../sync/sync-scheduler'
import { transactionMonitor } from '../transactions/transaction-monitor'
import { zcashTxMonitor } from '../chains/zcash/zcash-tx-monitor'
import { credentialSession } from './credential-session'
import { OffscreenCompatibilityWorkerPort } from '../chains/zcash/offscreen-compatibility-worker'
import { accountContextTransition } from '../account/account-context-transition'
import { ChromeConfidentialFundingStore } from '../confidential/confidential-funding-store'
import { ChromeWorkbenchConnectionStore } from '../dapp/workbench/workbench-connections'
import {
  clearAllSwapApprovalContinuations,
  clearSwapApprovalContinuationsForAccount
} from '../swap/swap-approval-continuation'
import { ChromeEvmDAppPrivateTransferStore } from '../dapp/evm/evm-dapp-private-transfer'
import { clearActivityNotifications } from '../activity/activity-notifications'
import { WalletMetadataCoordinator } from '@/infrastructure/keyring/wallet-metadata-coordinator'
import {
  activeAccountSelectionAfterRemoval,
  decideWalletRemoval,
  type WalletRemovalDecision
} from '@/core/wallet/wallet-metadata-cleanup'
import type { StorageV2Snapshot } from '@/core/storage/storage-v2-types'
import { pendingRequestsManager } from '../surface/pending-requests'
import {
  getDetectedEvmAssetCatalogStorageKey,
  getUserEvmAssetCatalogStorageKey
} from '@/infrastructure/chains/evm'
import {
  getLegacyEvmAssetVisibilityStorageKey,
  getTokenVisibilityStorageKey
} from '@/infrastructure/portfolio/chrome-token-visibility'
import { clearUserAssetPriceCaches } from '@/store/price/chrome-asset-price-cache-scope'
import { BalanceStore } from '@/background/portfolio/balance-runtime'
import { SWAP_TOKEN_CATALOG_CACHE_STORAGE_KEY } from '@/infrastructure/persistence/swap-token-catalog-storage'
import { ActivityHistoryCache } from '../activity/activity-history-cache'
import { getTokenDiscoveryTimingStorageKey } from '@/infrastructure/chains/evm/evm-token-discovery-schedule'
import { dappExecutionModeCoordinator } from '../dapp/dapp-execution-mode'
import { clearIncognitoSetupRetention } from './incognito-setup-retention'
import { ChromeTaskPeaStore } from '../task/task-pea'
import { ChromeTaskFundingLoopStore } from '../task/task-funding-loop'
import type { WalletBackupVerification } from '@/core/wallet/secret-phrase-backup'
import { isNativeV2CredentialKeyDomain } from '@/core/wallet/native-hardware-identity'
import {
  clearAllImportedAccountPreferences,
  clearImportedAccountPreferences
} from '@/infrastructure/persistence/imported-account-preferences'
import { removeOneClickStatusTokens } from '../swap/one-click/one-click-status-tokens'

type ActiveAccount = {
  walletId: string | null
  accountId: string | null
}

const LEGACY_LENDING_MARKET_CACHE_STORAGE_KEY = 'lending_market_cache_v1'

async function blockWalletWrites(walletId: string): Promise<void> {
  await blockWalletRecords('mainnet', walletId)
  await blockWalletRecords('testnet', walletId)
}

async function unblockWalletWrites(walletId: string): Promise<void> {
  await unblockWalletRecords('mainnet', walletId)
  await unblockWalletRecords('testnet', walletId)
}

export class WalletCleanupCoordinator {
  private queue: Promise<void> = Promise.resolve()
  private wiping = false
  private readonly credentialRepository = new IndexedDbCredentialRepository()
  private readonly storageRepository = new IndexedDbStorageV2Repository()
  private readonly compatibilityWorker = new OffscreenCompatibilityWorkerPort()
  private readonly credentialRemoval = new CredentialRemovalCoordinator({
    credentialRepository: this.credentialRepository,
    storageRepository: this.storageRepository,
    compatibilityWorker: this.compatibilityWorker
  })
  private readonly walletMetadata = new WalletMetadataCoordinator({
    credentialRepository: this.credentialRepository,
    storageRepository: this.storageRepository
  })
  private readonly bitcoinDiscovery = new IndexedDbBitcoinDiscoveryRepository()
  private readonly bitcoinChangeReservations = new IndexedDbBitcoinChangeReservationRepository()
  private readonly bitcoinInputReservations = new IndexedDbBitcoinInputReservationRepository()
  private readonly dashDiscovery = new IndexedDbDashDiscoveryRepository()
  private readonly transactionRepository = new IndexedDbTransactionRepository()
  private readonly activityHistoryCache = new ActivityHistoryCache('mainnet')

  constructor(
    private readonly notifyAccountSwitched: (options?: {
      refreshPortfolio?: boolean
    }) => Promise<void>,
    private readonly clearPendingMultichainTransfers: () => Promise<void> = async () => {},
    private readonly removePendingCrossChainAccounts: (
      walletId: string,
      accountIds: readonly string[]
    ) => Promise<void> = async () => {}
  ) {}

  isWiping(): boolean {
    return this.wiping
  }

  private enqueue<T>(mutation: () => Promise<T>): Promise<T> {
    return this.enqueueMetadataMutation(async () => {
      syncScheduler.pauseForTx()
      try {
        return await mutation()
      } finally {
        syncScheduler.resumeAfterTx()
      }
    })
  }

  private enqueueMetadataMutation<T>(mutation: () => Promise<T>): Promise<T> {
    const task = this.queue.catch(() => {}).then(mutation)
    this.queue = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  private getActiveAccount(): ActiveAccount {
    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    return {
      walletId: currentWalletId,
      accountId: currentAccountId
    }
  }

  private async hydrateStores(): Promise<void> {
    await Promise.all([rehydrateWalletStore(), rehydrateAccountDataStore()])
  }

  private async activeSnapshot(): Promise<StorageV2Snapshot | null> {
    const pointer = await this.storageRepository.getActivePointer()
    if (!pointer) return null
    const snapshot = await this.storageRepository.getSnapshot(pointer.generationId)
    if (!snapshot) throw new Error('Active Storage V2 generation is missing')
    if (
      snapshot.manifest.status !== 'verified' ||
      snapshot.manifest.generationId !== pointer.generationId ||
      snapshot.manifest.sourceFingerprint !== pointer.sourceFingerprint
    ) {
      throw new Error('Active Storage V2 generation does not match its pointer')
    }
    return snapshot
  }

  private async walletCredential(snapshot: StorageV2Snapshot, walletId: string) {
    const domain = snapshot.keyDomains.find(item => item.id === walletId)
    if (!domain) throw new Error('Wallet not found')
    const credential = await this.credentialRepository.getCredentialSet(domain.credentialRef)
    if (!credential || credential.manifest.keyDomainId !== walletId)
      throw new Error('Wallet credential is unavailable')
    return credential
  }

  private assertRemovalScope(
    walletId: string,
    accountIds: readonly string[],
    snapshot: StorageV2Snapshot
  ): void {
    if (
      !matchesRemovalScope(
        snapshot.accounts.filter(item => item.keyDomainId === walletId),
        accountIds
      )
    ) {
      throw new Error('Wallet changed. Please review the removal again.')
    }
  }

  private async walletRemovalDecision(
    targetWalletId: string,
    snapshot: StorageV2Snapshot
  ): Promise<WalletRemovalDecision> {
    const metadata = await readWalletMetadata()
    return decideWalletRemoval({
      targetWalletId,
      retainedWalletIds: metadata?.state.wallets.map(wallet => wallet.id) ?? [],
      snapshot: {
        keyDomainIds: snapshot.keyDomains.map(keyDomain => keyDomain.id),
        accountKeyDomainIds: snapshot.accounts.map(account => account.keyDomainId)
      }
    })
  }

  private async resumeAfterMutation(
    previous: ActiveAccount,
    resumeCurrentWallet: boolean
  ): Promise<void> {
    const current = this.getActiveAccount()
    const currentChanged =
      current.walletId !== previous.walletId || current.accountId !== previous.accountId

    if (current.walletId && current.accountId && (currentChanged || resumeCurrentWallet)) {
      await zcashCleanup.initialize()
      if (!zcashCleanup.isLocked()) {
        await zcashCleanup.ensureWalletCoreAccount(current.walletId, current.accountId)
      }
      syncScheduler.onAccountSwitched(current.walletId)
    }

    if (currentChanged) {
      const selection = activeAccountSelectionAfterRemoval(
        { currentWalletId: previous.walletId, currentAccountId: previous.accountId },
        { currentWalletId: current.walletId, currentAccountId: current.accountId },
        await this.retainedStorageAccounts()
      )
      if (selection) {
        await credentialLifecycle.selectActiveAccount(selection.walletId, selection.accountId)
      }
      await this.notifyAccountSwitched()
    }
  }

  private async retainedStorageAccounts(): Promise<
    readonly { readonly keyDomainId: string; readonly accountId: string }[]
  > {
    const snapshot = await this.activeSnapshot()
    return (
      snapshot?.accounts.map(account => ({
        keyDomainId: account.keyDomainId,
        accountId: account.id
      })) ?? []
    )
  }

  private async refreshCredentialSessionAfterWalletRemoval(password: string | null): Promise<void> {
    if (!password) return
    try {
      await credentialSession.unlock(password)
    } catch {
      await credentialSession.lock().catch(() => {})
      await zcashCleanup.lock()
    }
  }

  private async withHeldCredentialRotation(
    password: string | null,
    rotate: () => Promise<void>
  ): Promise<void> {
    if (!password) {
      await rotate()
      return
    }
    credentialSession.holdDescriptorRemoval()
    try {
      await rotate()
    } finally {
      credentialSession.releaseDescriptorRemoval()
    }
  }

  async resumePendingCleanup(): Promise<void> {
    try {
      await this.resumeRecordedCleanups()
    } catch {
      console.warn('[Wallet] Pending cleanup inventory unavailable')
    }
  }

  private async resumeRecordedCleanups(): Promise<void> {
    const network = zcashCleanup.getNetwork()
    const pendingWallets = await getPendingWalletCleanups()
    const pendingAccounts = await getPendingAccountCleanups()
    const legacyPending = await getLegacyPendingCleanupIds()
    const activeWalletIds = new Set(
      (await readWalletMetadata())?.state.wallets.map(wallet => wallet.id) ?? []
    )
    const blockedWallets = new Set([
      ...(await getBlockedWalletIds('mainnet')),
      ...(await getBlockedWalletIds('testnet'))
    ])
    for (const walletId of blockedWallets) {
      if (
        activeWalletIds.has(walletId) &&
        !pendingWallets.includes(walletId) &&
        !legacyPending.has(walletId) &&
        !pendingAccounts.some(pending => pending.walletId === walletId)
      ) {
        await unblockWalletWrites(walletId)
      }
    }
    const defer = () => console.warn('[Wallet] Pending cleanup deferred')
    for (const walletId of pendingWallets) {
      await this.enqueue(async () => {
        await this.hydrateStores()
        const record = await getWalletDeletionRecord(walletId)
        if (record?.accountIds.length)
          await this.removeStorageV2Wallet(
            walletId,
            this.getActiveAccount(),
            record.accountIds,
            true
          )
      }).catch(defer)
    }
    for (const pending of pendingAccounts) {
      if (pending.network !== network) continue
      await this.enqueue(async () => {
        await this.hydrateStores()
        if (zcashCleanup.getNetwork() !== network) return
        const { walletId, accountId, derivationIndex } = pending
        await this.removeScopedAccount(walletId, accountId, derivationIndex, true)
      }).catch(error => {
        if (!(error instanceof CredentialRemovalUnlockRequiredError)) defer()
      })
    }
    for (const walletId of legacyPending) {
      if (
        pendingWallets.includes(walletId) ||
        pendingAccounts.some(item => item.walletId === walletId)
      )
        continue
      await this.enqueue(async () => {
        const action = await getLegacyCleanupAction(walletId)
        if (!action) return
        if (action === 'complete') {
          const snapshot = await this.activeSnapshot()
          if (snapshot?.keyDomains.some(domain => domain.id === walletId)) return
          if (await credentialLifecycle.upgrade?.hasCredentials(walletId)) return
        } else {
          await syncScheduler.cancelWalletRemoval(walletId)
          await unblockWalletWrites(walletId)
          if (this.getActiveAccount().walletId === walletId)
            syncScheduler.onAccountSwitched(walletId)
        }
        await completeLegacyPendingCleanup(walletId)
      }).catch(defer)
    }
  }

  removeAccount(walletId: string, accountId: string, derivationIndex: number): Promise<void> {
    return this.enqueue(async () => {
      await this.hydrateStores()
      const wallet = useWalletStore.getState().getWallet(walletId)
      if (
        !wallet ||
        !wallet.accounts.some(
          item => item.id === accountId && item.derivationIndex === derivationIndex
        )
      ) {
        throw new Error('Wallet account changed. Please review the removal again.')
      }
      if (wallet.accounts.length === 1)
        throw new Error('Cannot remove the last account. Confirm wallet removal instead.')
      await this.removeScopedAccount(walletId, accountId, derivationIndex, false)
    })
  }

  private async removeScopedAccount(
    walletId: string,
    accountId: string,
    derivationIndex: number,
    resume: boolean
  ): Promise<void> {
    const previous = this.getActiveAccount()
    await accountContextTransition.runScopedMutation([{ walletId, accountId }], async () => {
      const sessionPassword = zcashCleanup.getSessionPassword()
      const network = zcashCleanup.getNetwork()
      const snapshot = await this.activeSnapshot()
      const credential = snapshot ? await this.walletCredential(snapshot, walletId) : undefined
      const generation = credential?.manifest.credentialGenerationId
      const accounts = snapshot?.accounts.filter(item => item.keyDomainId === walletId)
      const target = accounts?.find(item => item.id === accountId)
      if (
        accounts &&
        (!accounts.some(item => item.id !== accountId) ||
          (target
            ? target.accountIndex !== derivationIndex
            : !resume || accounts.some(item => item.accountIndex === derivationIndex)))
      ) {
        throw new Error('Wallet account changed. Please review the removal again.')
      }
      if (resume) {
        const record = await getAccountDeletionRecord(walletId, accountId, network)
        if (record?.derivationIndex !== derivationIndex) return
        if (record.credentialGenerationId !== generation) {
          if (target || !credential || !record.credentialGenerationId) return
          const journal = await this.credentialRepository.getJournal(credential.transactionId)
          const transition = journal?.transitions[0]
          if (
            journal?.operation !== 'remove' ||
            transition?.kind !== 'replace' ||
            transition.keyDomainId !== walletId ||
            transition.sourceCredentialGenerationId !== record.credentialGenerationId ||
            transition.targetCredentialGenerationId !== generation
          )
            return
        }
      }
      await this.credentialRemoval.preflightAccountRemoval(
        walletId,
        accountId,
        sessionPassword,
        network
      )
      await syncScheduler.prepareAccountRemoval(walletId)
      await blockWalletWrites(walletId)
      if (!resume) {
        try {
          await commitAccountMetadataDeletion(
            walletId,
            accountId,
            network,
            derivationIndex,
            generation
          )
        } catch (error) {
          await unblockWalletWrites(walletId)
          await syncScheduler.cancelWalletRemoval(walletId)
          throw error
        }
      }
      await Promise.all([
        transactionMonitor.removeAccount(walletId, accountId),
        zcashTxMonitor.removeAccount(walletId, accountId),
        this.removePendingCrossChainAccounts(walletId, [accountId]),
        dappHandler.removeAccountReferences(walletId, accountId)
      ])
      await this.removeMultichainAccountData(walletId, accountId)
      if (
        resume ||
        (await zcashCleanup.removeAccountAuthoritatively(walletId, accountId)) === 'missing'
      ) {
        await zcashCleanup.finishAccountRemovalCleanup(walletId, accountId, derivationIndex)
      }
      await this.withHeldCredentialRotation(sessionPassword, async () => {
        const removal = await this.credentialRemoval.removeAccount(
          walletId,
          accountId,
          sessionPassword,
          network
        )
        if (removal.transactionId)
          await this.refreshCredentialSessionAfterWalletRemoval(sessionPassword)
      })
      await unblockWalletWrites(walletId)
      await this.resumeAfterMutation(previous, true)
      await completeAccountMetadataDeletion(walletId, accountId, network)
    })
  }

  removeWallet(
    walletId: string,
    accountIds: readonly string[],
    verification?: WalletBackupVerification
  ): Promise<boolean> {
    return this.enqueue(async () => {
      await this.hydrateStores()
      const previous = this.getActiveAccount()
      const wallet = useWalletStore.getState().getWallet(walletId)
      if (!wallet) {
        return this.removeStorageV2Wallet(walletId, previous, accountIds, false)
      }
      if (!coversRemovalScope(wallet.accounts, accountIds))
        throw new Error('Wallet changed. Please review the removal again.')
      return accountContextTransition.runScopedMutation(
        accountIds.map(accountId => ({ walletId, accountId })),
        async () => {
          const sessionPassword = zcashCleanup.getSessionPassword()
          await zcashCleanup.verifyWalletBackupForRemoval(walletId, verification)
          const snapshot = await this.activeSnapshot()
          if (!snapshot) throw new Error('Wallet inventory is unavailable')
          this.assertRemovalScope(walletId, accountIds, snapshot)
          if ((await this.walletRemovalDecision(walletId, snapshot)) === 'wipe') {
            await this.resetWalletData()
            return true
          }
          const credential = await this.walletCredential(snapshot, walletId)
          await syncScheduler.prepareWalletRemoval(walletId)
          await blockWalletWrites(walletId)
          try {
            await commitWalletMetadataDeletion(
              walletId,
              accountIds,
              credential.manifest.credentialGenerationId
            )
          } catch (error) {
            await unblockWalletWrites(walletId)
            await syncScheduler.cancelWalletRemoval(walletId)
            throw error
          }
          await Promise.all([
            clearImportedAccountPreferences(walletId, accountIds),
            transactionMonitor.removeAccount(walletId),
            zcashTxMonitor.removeAccount(walletId),
            this.removePendingCrossChainAccounts(walletId, accountIds),
            dappHandler.removeAccountReferences(walletId)
          ])
          await Promise.all(
            accountIds.map(accountId => this.removeMultichainAccountData(walletId, accountId))
          )
          await deleteStoredNearAccessKeyLabelsForWallet(walletId)
          await zcashCleanup.removeWalletAuthoritatively(walletId, accountIds)
          await this.withHeldCredentialRotation(sessionPassword, async () => {
            await this.credentialRemoval.removeWallet(walletId)
            await this.refreshCredentialSessionAfterWalletRemoval(sessionPassword)
          })
          await this.resumeAfterMutation(previous, false)
          await completeWalletMetadataDeletion(walletId)
          return false
        }
      )
    })
  }

  renameAccount(walletId: string, accountId: string, displayName: string): Promise<void> {
    return this.enqueueMetadataMutation(() =>
      accountContextTransition.runActiveOperation(async () => {
        if (!(await credentialSession.hasUnlockSession())) throw new Error('Wallet is locked')
        await rehydrateWalletStore()
        const pointer = await this.storageRepository.getActivePointer()
        if (!pointer) throw new Error('Account not found')
        const snapshot = await this.storageRepository.getSnapshot(pointer.generationId)
        if (!snapshot) throw new Error('Active Storage V2 generation is missing')
        const keyDomain = snapshot.keyDomains.find(item => item.id === walletId)
        const catalogAccount = snapshot.accounts.find(
          item => item.id === accountId && item.keyDomainId === walletId
        )
        if (!keyDomain || !catalogAccount) throw new Error('Account not found')
        const wallet = useWalletStore.getState().getWallet(walletId)
        const account = wallet?.accounts.find(candidate => candidate.id === accountId)
        if (
          !account &&
          !isNativeV2CredentialKeyDomain(keyDomain) &&
          !(wallet && keyDomain.source.kind === 'hardware')
        ) {
          throw new Error('Account not found')
        }

        const previousName = account
          ? useWalletStore.getState().getAccountDisplayName(walletId, accountId)
          : null
        const result = await this.walletMetadata.renameAccount({
          keyDomainId: walletId,
          accountId,
          displayName
        })
        if (result.status === 'storage-v2-inactive') throw new Error('Account not found')
        if (account) {
          try {
            await renameRetainedAccountMetadata(
              walletId,
              accountId,
              previousName,
              displayName.normalize('NFC')
            )
          } catch (error) {
            try {
              await this.walletMetadata.renameAccount({
                keyDomainId: walletId,
                accountId,
                displayName: catalogAccount.displayName
              })
            } catch {
              throw new Error(
                'Account rename failed and its metadata rollback could not be verified'
              )
            }
            throw error
          }
          await rehydrateWalletStore()
        }
        void chrome.runtime.sendMessage({ type: 'ACCOUNT_CONTEXT_CHANGED' }).catch(() => {})
      })
    )
  }

  setAccountPinned(walletId: string, accountId: string, pinned: boolean): Promise<void> {
    return this.setAccountPreference(walletId, accountId, 'isPinned', pinned)
  }

  setAccountHidden(walletId: string, accountId: string, hidden: boolean): Promise<void> {
    return this.setAccountPreference(walletId, accountId, 'isHidden', hidden)
  }

  private setAccountPreference(
    walletId: string,
    accountId: string,
    preference: 'isPinned' | 'isHidden',
    value: boolean
  ): Promise<void> {
    return this.enqueueMetadataMutation(async () => {
      if (!(await credentialSession.hasUnlockSession())) throw new Error('Wallet is locked')
      await rehydrateWalletStore()
      const account = useWalletStore.getState().getAccount(walletId, accountId)
      if (!account) throw new Error('Account not found')
      const previousValue = account[preference]
      if (previousValue === value) return

      useWalletStore.getState().updateAccountInWallets(walletId, accountId, { [preference]: value })
      try {
        await flushWalletStore()
      } catch (error) {
        useWalletStore
          .getState()
          .updateAccountInWallets(walletId, accountId, { [preference]: previousValue })
        throw error
      }
    })
  }

  renameNativeWallet(walletId: string, displayName: string) {
    return this.enqueueMetadataMutation(() =>
      accountContextTransition.runActiveOperation(async () => {
        if (!(await credentialSession.hasUnlockSession())) throw new Error('Wallet is locked')
        await rehydrateWalletStore()
        const pointer = await this.storageRepository.getActivePointer()
        if (!pointer) throw new Error('Wallet not found')
        const snapshot = await this.storageRepository.getSnapshot(pointer.generationId)
        if (!snapshot) throw new Error('Active Storage V2 generation is missing')
        const keyDomain = snapshot.keyDomains.find(item => item.id === walletId)
        if (!keyDomain) throw new Error('Wallet not found')
        const wallet = useWalletStore.getState().getWallet(walletId)
        if (!wallet && !isNativeV2CredentialKeyDomain(keyDomain)) {
          throw new Error('Wallet not found')
        }
        const result = await this.walletMetadata.renameWallet({
          keyDomainId: walletId,
          displayName
        })
        if (result.status === 'storage-v2-inactive') throw new Error('Wallet not found')
        if (wallet) {
          try {
            await renameRetainedWalletMetadata(walletId, wallet.name, displayName.normalize('NFC'))
          } catch (error) {
            try {
              await this.walletMetadata.renameWallet({
                keyDomainId: walletId,
                displayName: keyDomain.displayName
              })
            } catch {
              throw new Error(
                'Wallet rename failed and its metadata rollback could not be verified'
              )
            }
            throw error
          }
          await rehydrateWalletStore()
        }
        void chrome.runtime.sendMessage({ type: 'ACCOUNT_CONTEXT_CHANGED' }).catch(() => {})
        return result
      })
    )
  }

  reset(): Promise<void> {
    return this.enqueue(async () => {
      await this.hydrateStores()
      await accountContextTransition.runActiveOperation(() => this.resetWalletData())
    })
  }

  private async resetWalletData(): Promise<void> {
    this.wiping = true
    try {
      const wallets = useWalletStore.getState().wallets
      for (const wallet of wallets) {
        await syncScheduler.prepareWalletRemoval(wallet.id)
        await blockWalletWrites(wallet.id)
      }
      await credentialSession.lock()
      await resetWalletMetadata()
      await this.clearPendingMultichainTransfers()
      await Promise.all([
        transactionMonitor.clear(),
        zcashTxMonitor.clear(),
        dappHandler.clearConnections()
      ])
      await Promise.all([
        deleteIndexedDbTransactionPersistence(),
        ...wallets.map(wallet => removeOneClickStatusTokens(wallet.id)),
        ...wallets.flatMap(wallet =>
          wallet.accounts.map(account => clearBirthdayBackup(wallet.id, account.id))
        ),
        BalanceStore.clearCache(),
        deleteIndexedDbBitcoinDiscovery(),
        deleteIndexedDbBitcoinChangeReservations(),
        deleteIndexedDbBitcoinInputReservations(),
        deleteIndexedDbDashDiscovery(),
        deleteHistoryCache(),
        this.activityHistoryCache.clear(),
        ...wallets.flatMap(wallet =>
          wallet.accounts.map(account =>
            clearActivityNotifications({
              keyDomainId: parseKeyDomainId(wallet.id),
              accountId: parseAccountId(account.id)
            })
          )
        ),
        dappExecutionModeCoordinator.clear(),
        clearIncognitoSetupRetention(),
        new ChromeTaskPeaStore().clearAll(),
        new ChromeTaskFundingLoopStore().clearAll(),
        clearAllSwapApprovalContinuations(),
        new ChromeConfidentialFundingStore().clearAllWalletData(),
        new ChromeEvmDAppPrivateTransferStore().clearAll(),
        clearUserAssetPriceCaches(),
        clearAllImportedAccountPreferences(),
        chrome.storage.local.remove([
          getUserEvmAssetCatalogStorageKey('mainnet'),
          getUserEvmAssetCatalogStorageKey('testnet'),
          getDetectedEvmAssetCatalogStorageKey('mainnet'),
          getDetectedEvmAssetCatalogStorageKey('testnet'),
          getTokenDiscoveryTimingStorageKey('mainnet'),
          getTokenDiscoveryTimingStorageKey('testnet'),
          getTokenVisibilityStorageKey('mainnet'),
          getTokenVisibilityStorageKey('testnet'),
          getLegacyEvmAssetVisibilityStorageKey('mainnet'),
          getLegacyEvmAssetVisibilityStorageKey('testnet'),
          LEGACY_LENDING_MARKET_CACHE_STORAGE_KEY,
          SWAP_TOKEN_CATALOG_CACHE_STORAGE_KEY
        ])
      ])
      await zcashCleanup.resetWalletDataAuthoritatively(wallets.map(wallet => wallet.id))
      await this.notifyAccountSwitched({ refreshPortfolio: false })
      await deleteStorageV2Persistence()
    } finally {
      this.wiping = false
    }
  }

  private async removeMultichainAccountData(walletId: string, accountId: string): Promise<void> {
    const scope = {
      keyDomainId: parseKeyDomainId(walletId),
      accountId: parseAccountId(accountId)
    }
    const confidentialFundingStore = new ChromeConfidentialFundingStore()
    await Promise.all([
      this.bitcoinDiscovery.deleteByAccountScope(scope),
      removeOneClickStatusTokens(walletId, accountId),
      clearBirthdayBackup(walletId, accountId),
      this.bitcoinChangeReservations.deleteByAccountScope(scope),
      this.bitcoinInputReservations.deleteByAccountScope(scope),
      this.dashDiscovery.deleteByAccountScope(scope),
      new ChromeSessionDashPendingTransferStore().deleteByAccountScope(scope),
      deleteHistoryCacheByAccountScope(scope),
      this.transactionRepository.deleteByAccountScope(scope),
      BalanceStore.clearAccountCache(scope),
      confidentialFundingStore.deleteExternalDepositsByAccountScope(walletId, accountId),
      confidentialFundingStore.deleteBalancesByAccountScope(walletId, accountId),
      confidentialFundingStore.deleteSessionsByAccountScope(walletId, accountId),
      confidentialFundingStore.deleteShieldSiteGrantsByAccountScope(walletId, accountId),
      new ChromeWorkbenchConnectionStore().deleteByAccount(walletId, accountId),
      chrome.storage.local.remove(LEGACY_LENDING_MARKET_CACHE_STORAGE_KEY),
      this.activityHistoryCache.deleteByScope(scope),
      clearActivityNotifications(scope),
      dappExecutionModeCoordinator.removeAccount(walletId, accountId),
      new ChromeTaskPeaStore().removeAccount(walletId, accountId),
      new ChromeTaskFundingLoopStore().removeAccount(walletId, accountId),
      clearSwapApprovalContinuationsForAccount(walletId, accountId),
      new ChromeEvmDAppPrivateTransferStore().clearForAccount(walletId, accountId),
      nearAccessKeys.deleteForAccount(walletId, accountId),
      deleteStoredNearAccessKeyLabelsForAccount(walletId, accountId),
      createExtensionNearIdentityPinStore().delete({
        network: 'mainnet',
        walletId,
        accountId
      }),
      deleteNearAttachedKeySlots(indexedDbNearAttachedKeySlotStore, { walletId, accountId })
    ])
  }

  private async removeStorageV2Wallet(
    walletId: string,
    previous: ActiveAccount,
    accountIds: readonly string[],
    resume: boolean
  ): Promise<boolean> {
    const snapshot = await this.activeSnapshot()
    if (!snapshot) throw new Error('Wallet inventory is unavailable')
    const keyDomain = snapshot.keyDomains.find(item => item.id === walletId)
    const generation = keyDomain
      ? (await this.walletCredential(snapshot, walletId)).manifest.credentialGenerationId
      : undefined
    if (resume) {
      const stored = await getWalletDeletionRecord(walletId)
      if (
        !stored ||
        !matchesRemovalScope(
          stored.accountIds.map(id => ({ id })),
          accountIds
        )
      )
        return false
      if (keyDomain) {
        const accounts = snapshot.accounts.filter(item => item.keyDomainId === walletId)
        if (!matchesRemovalScope(accounts, accountIds)) return false
        const journal = await this.credentialRepository.findIncompleteJournal('remove')
        const transition = journal?.transitions[0]
        if (stored.credentialGenerationId && stored.credentialGenerationId !== generation)
          return false
        if (
          (journal || !stored.credentialGenerationId) &&
          (transition?.kind !== 'retire' ||
            transition.keyDomainId !== walletId ||
            transition.sourceCredentialGenerationId !== generation)
        )
          return false
      } else if (await credentialLifecycle.upgrade?.hasCredentials(walletId)) return false
    } else {
      if (!keyDomain || !isNativeV2CredentialKeyDomain(keyDomain))
        throw new Error('Wallet not found')
      this.assertRemovalScope(walletId, accountIds, snapshot)
    }
    const password = await credentialSession.getProvisioningPassword().catch(() => null)

    return accountContextTransition.runScopedMutation(
      accountIds.map(accountId => ({ walletId, accountId })),
      async () => {
        if ((await this.walletRemovalDecision(walletId, snapshot)) === 'wipe') {
          await this.resetWalletData()
          return true
        }
        let committed = false
        try {
          await syncScheduler.prepareMetadataOnlyWalletRemoval(walletId)
          pendingRequestsManager.cancelContext(walletId)
          if (!resume) {
            if (!generation) throw new Error('Wallet credential is unavailable')
            await commitWalletMetadataDeletion(walletId, accountIds, generation, true)
          }
          committed = true
          await this.removePendingCrossChainAccounts(walletId, accountIds)
          const cleanup = await Promise.allSettled([
            clearImportedAccountPreferences(walletId, accountIds),
            transactionMonitor.removeAccount(walletId),
            zcashTxMonitor.removeAccount(walletId),
            dappHandler.removeAccountReferences(walletId),
            new ChromeTaskPeaStore().removeKeyDomain(walletId),
            new ChromeTaskFundingLoopStore().removeKeyDomain(walletId),
            deleteStoredNearAccessKeyLabelsForWallet(walletId),
            ...accountIds.map(accountId => this.removeMultichainAccountData(walletId, accountId))
          ])
          const cleanupIncomplete = cleanup.some(result => result.status === 'rejected')
          if (resume) {
            await zcashCleanup.removeWalletAuthoritatively(walletId, accountIds)
          }
          await this.withHeldCredentialRotation(password, async () => {
            await this.credentialRemoval.removeWallet(walletId)
            await this.refreshCredentialSessionAfterWalletRemoval(password)
          })
          await this.resumeAfterMutation(previous, false)
          await this.notifyAccountSwitched()
          if (cleanupIncomplete)
            throw new Error('Wallet removal cleanup is incomplete; retry removal')
          await completeWalletMetadataDeletion(walletId)
          return false
        } catch (error) {
          if (!committed) await syncScheduler.cancelWalletRemoval(walletId)
          throw error
        }
      }
    )
  }
}
