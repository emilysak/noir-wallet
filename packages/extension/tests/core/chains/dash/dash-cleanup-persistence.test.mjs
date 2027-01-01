import assert from 'node:assert/strict'
import test from 'node:test'
import { indexedDB as fakeIndexedDB } from 'fake-indexeddb'
import {
  DASH_DISCOVERY_DATABASE,
  IndexedDbDashDiscoveryRepository,
  deleteIndexedDbDashDiscovery
} from '../../../../src/infrastructure/chains/dash/dash-discovery-repository.ts'
import { ChromeSessionDashPendingTransferStore } from '../../../../src/infrastructure/chains/dash/dash-pending-transfer-store.ts'

const removed = { keyDomainId: 'wallet:one', accountId: 'account:one' }
const retained = { keyDomainId: 'wallet:one', accountId: 'account:two' }
const otherWallet = { keyDomainId: 'wallet:two', accountId: 'account:one' }

function sessionStore() {
  const values = new Map()
  return {
    values,
    area: {
      async get(key) {
        return Object.fromEntries(
          key === null
            ? values
            : [[key, values.get(key)]].filter(([, value]) => value !== undefined)
        )
      },
      async set(entries) {
        for (const [key, value] of Object.entries(entries)) values.set(key, value)
      },
      async remove(keys) {
        for (const key of Array.isArray(keys) ? keys : [keys]) values.delete(key)
      }
    }
  }
}

function signed(scope, transactionId) {
  return {
    schemaVersion: 1,
    phase: 'signed',
    scope,
    transactionId,
    segmentId: `segment:${transactionId}`,
    rawTransactionHex: '00',
    transactionHash: 'a'.repeat(64),
    signedAt: 1
  }
}

test('Dash pending account cleanup removes only that account and its review keys', async () => {
  const session = sessionStore()
  const store = new ChromeSessionDashPendingTransferStore(session.area)
  for (const [scope, id] of [
    [removed, 'one'],
    [retained, 'two'],
    [otherWallet, 'three']
  ]) {
    await store.put(signed(scope, id))
    session.values.set(`dash_pending_review_graph:${id}`, { review: id })
  }
  await store.deleteByAccountScope(removed)
  assert.deepEqual(
    (await store.list()).map(record => record.transactionId),
    ['three', 'two']
  )
  assert.equal(session.values.has('dash_pending_review_graph:one'), false)
  assert.equal(session.values.has('dash_pending_review_graph:two'), true)
  assert.equal(session.values.has('dash_pending_review_graph:three'), true)
})

test('Dash discovery account cleanup waits for the transaction and retains other accounts', async t => {
  const previous = globalThis.indexedDB
  globalThis.indexedDB = fakeIndexedDB
  t.after(async () => {
    await deleteIndexedDbDashDiscovery()
    globalThis.indexedDB = previous
  })
  const repository = new IndexedDbDashDiscoveryRepository()
  for (const [scope, chainId] of [
    [removed, 'dash:mainnet'],
    [removed, 'dash:testnet'],
    [retained, 'dash:mainnet'],
    [otherWallet, 'dash:mainnet']
  ]) {
    await repository.put({
      schemaVersion: 1,
      scope,
      chainId,
      accountIndex: 0,
      addresses: [{}],
      updatedAt: 1
    })
  }
  await repository.deleteByAccountScope(removed)
  assert.equal(await repository.get(removed, 'dash:mainnet'), null, 'removed mainnet')
  assert.equal(await repository.get(removed, 'dash:testnet'), null, 'removed testnet')
  assert.ok(await repository.get(retained, 'dash:mainnet'), 'retained same wallet')
  assert.ok(await repository.get(otherWallet, 'dash:mainnet'), 'retained other wallet')
})

test('blocked Dash discovery database deletion rejects instead of reporting success', async t => {
  const previous = globalThis.indexedDB
  globalThis.indexedDB = fakeIndexedDB
  t.after(() => {
    globalThis.indexedDB = previous
  })
  const open = indexedDB.open(DASH_DISCOVERY_DATABASE.name, DASH_DISCOVERY_DATABASE.version)
  const database = await new Promise((resolve, reject) => {
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  try {
    await assert.rejects(deleteIndexedDbDashDiscovery(), /blocked/)
  } finally {
    database.close()
    await deleteIndexedDbDashDiscovery()
  }
})
