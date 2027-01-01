import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import type { TransactionAccountScope } from '@/core/transactions/domain'
import { isPlainRecord } from '@/lib/record'
import type { DerivedDashAddress } from '@/infrastructure/keyring/multichain/dash-derivation-client'

export const DASH_DISCOVERY_DATABASE = Object.freeze({
  name: 'noir-wallet-dash-discovery-v1-db',
  version: 1
})

const STORE = 'states'

export interface DashDiscoveryState {
  readonly schemaVersion: 1
  readonly scope: TransactionAccountScope
  readonly chainId: string
  readonly accountIndex: number
  readonly addresses: readonly DerivedDashAddress[]
  readonly updatedAt: number
}

export interface DashDiscoveryRepository {
  readonly get: (
    scope: TransactionAccountScope,
    chainId: string
  ) => Promise<DashDiscoveryState | null>
  readonly put: (state: DashDiscoveryState) => Promise<void>
  readonly deleteByAccountScope: (scope: TransactionAccountScope) => Promise<void>
}

function stateKey(scope: TransactionAccountScope, chainId: string): string {
  return `${scope.keyDomainId}:${scope.accountId}:${chainId}`
}

function parseState(value: unknown): DashDiscoveryState {
  if (!isPlainRecord(value) || value.schemaVersion !== 1 || !isPlainRecord(value.scope)) {
    throw new Error('Invalid Dash discovery state')
  }
  if (!Array.isArray(value.addresses) || value.addresses.length === 0) {
    throw new Error('Invalid Dash discovery addresses')
  }
  return Object.freeze({
    schemaVersion: 1,
    scope: Object.freeze({
      keyDomainId: parseKeyDomainId(value.scope.keyDomainId),
      accountId: parseAccountId(value.scope.accountId)
    }),
    chainId: String(value.chainId),
    accountIndex: Number(value.accountIndex),
    addresses: Object.freeze(value.addresses as DerivedDashAddress[]),
    updatedAt: Number(value.updatedAt)
  })
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DASH_DISCOVERY_DATABASE.name, DASH_DISCOVERY_DATABASE.version)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Dash discovery database failed'))
  })
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Dash discovery request failed'))
  })
}

export class IndexedDbDashDiscoveryRepository implements DashDiscoveryRepository {
  async get(scope: TransactionAccountScope, chainId: string): Promise<DashDiscoveryState | null> {
    const database = await openDatabase()
    try {
      const value = await requestToPromise(
        database.transaction(STORE, 'readonly').objectStore(STORE).get(stateKey(scope, chainId))
      )
      return value === undefined ? null : parseState(value)
    } finally {
      database.close()
    }
  }

  async put(state: DashDiscoveryState): Promise<void> {
    const parsed = parseState(state)
    const database = await openDatabase()
    try {
      await requestToPromise(
        database
          .transaction(STORE, 'readwrite')
          .objectStore(STORE)
          .put(parsed, stateKey(parsed.scope, parsed.chainId))
      )
    } finally {
      database.close()
    }
  }

  async deleteByAccountScope(scope: TransactionAccountScope): Promise<void> {
    const database = await openDatabase()
    try {
      const transaction = database.transaction(STORE, 'readwrite')
      const completed = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve()
        transaction.onerror = () =>
          reject(transaction.error ?? new Error('Dash discovery deletion failed'))
        transaction.onabort = () =>
          reject(transaction.error ?? new Error('Dash discovery deletion aborted'))
      })
      const store = transaction.objectStore(STORE)
      const prefix = `${scope.keyDomainId}:${scope.accountId}:`
      const request = store.openCursor()
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) cursor.delete()
        cursor.continue()
      }
      await completed
    } finally {
      database.close()
    }
  }
}

export async function deleteIndexedDbDashDiscovery(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DASH_DISCOVERY_DATABASE.name)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error ?? new Error('Dash discovery delete failed'))
    request.onblocked = () => reject(new Error('Dash discovery deletion is blocked'))
  })
}
