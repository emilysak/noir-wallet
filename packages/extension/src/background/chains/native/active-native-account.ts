import { resolveKeyDomain } from '@/core/accounts/application'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import type { StorageV2ReadRepository } from '@/core/storage/storage-v2-repository'

export type NativeAccountRepository = Pick<
  StorageV2ReadRepository,
  'getActivePointer' | 'getSnapshot'
>

export async function readActiveNativeAccount(
  repository: NativeAccountRepository,
  chainId: string,
  familyName: 'NEAR' | 'Solana' | 'Dash'
) {
  const snapshot = await readActiveStorageV2Snapshot(repository)
  if (!snapshot) return null
  const active = snapshot.manifest.activeAccount
  if (!active) return null
  const accounts = snapshot.accounts.filter(
    account => account.keyDomainId === active.keyDomainId && account.id === active.accountId
  )
  if (accounts.length !== 1) throw new Error('Active Account metadata is missing or ambiguous')
  const chainAccounts = snapshot.chainAccounts.filter(
    chainAccount =>
      chainAccount.scope.keyDomainId === active.keyDomainId &&
      chainAccount.scope.accountId === active.accountId &&
      chainAccount.scope.chainId === chainId
  )
  if (chainAccounts.length === 0) return null
  if (chainAccounts.length !== 1) {
    throw new Error(`Active Account has ambiguous ${familyName} ChainAccounts`)
  }
  return {
    account: accounts[0],
    chainAccount: chainAccounts[0],
    keyDomain: resolveKeyDomain(snapshot.keyDomains, active.keyDomainId),
    addresses: snapshot.addresses
  }
}
