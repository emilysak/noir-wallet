import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  getZcashChainId
} from '../../../src/core/chains/registry/index.ts'
import { executionCapabilities } from '../../../src/core/accounts/execution-identity.ts'
import { resolveChainAccount } from '../../../src/core/chains/registry/account.ts'
import { createZcashCommands } from '../../../src/background/chains/zcash/account-commands.ts'
import { readAdapters, registerBalanceReaders } from '../../../src/infrastructure/chains/readers.ts'
import { getChainAdapter } from '../../../src/services/chains/index.ts'

const network = 'mainnet'
const product = createInitialProductChainRegistry(network)
const chains = createAddressGatedChainRegistry(product, ['chain.zcash', 'chain.evm', 'chain.near'])
const activeAccount = { keyDomainId: 'wallet:1', accountId: 'account:1' }
const pointer = { generationId: 'generation:1', sourceFingerprint: 'a'.repeat(64) }

test('family adapters expose previews without exposing raw transfer or client wiring', () => {
  for (const family of ['bitcoin', 'dash', 'evm', 'near', 'solana', 'zcash']) {
    const { transaction } = getChainAdapter(family)
    assert.equal(typeof transaction.estimateFee, 'function', family)
    for (const operation of [
      'forAccount',
      'forIntent',
      'buildTransaction',
      'sendTransaction',
      'prepareCancel',
      'prepareContractCall',
      'prepareNonceRecovery',
      'prepareRheaTransfer',
      'prepareSpeedUp',
      'probe',
      'quote',
      'withClient',
      'withFeeClient'
    ]) {
      assert.equal(operation in transaction, false, `${family}.${operation}`)
    }
    if (family !== 'zcash') {
      assert.equal(typeof transaction.reject, 'function', family)
      assert.equal(typeof transaction.resumeBroadcast, 'function', family)
    }
  }
})

test('public transfer adapters reject a different wallet, account or origin before requesting approval', async context => {
  const flags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  const chrome = globalThis.chrome
  context.after(() => {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = flags
    globalThis.chrome = chrome
  })
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.zcash', 'chain.solana']
  const messages = []
  globalThis.chrome = {
    runtime: {
      async sendMessage(message) {
        messages.push(message)
      }
    }
  }
  const chain = product.list().find(entry => entry.family === 'solana')
  const account = {
    active: true,
    walletId: activeAccount.keyDomainId,
    accountId: activeAccount.accountId,
    walletSource: { kind: 'software' },
    accountIndex: 0,
    networks: [{ chain, addresses: [] }]
  }
  const selection = { chainId: chain.id, account }
  const adapter = getChainAdapter(selection)
  assert.equal(adapter.signing, undefined)
  assert.equal(
    getChainAdapter({ ...selection, account: { ...account, active: false } }).transaction,
    undefined
  )
  assert.throws(() => getChainAdapter({ ...selection, family: 'bitcoin' }), /Invalid chain/)
  await assert.rejects(
    adapter.transaction.buildTransaction({ assetId: 'eip155:1/slip44:60' }),
    /Transfer asset/
  )
  for (const [scope, origin] of [
    [{ ...activeAccount, keyDomainId: 'wallet:2' }, chain.id],
    [{ ...activeAccount, accountId: 'account:2' }, chain.id],
    [activeAccount, 'eip155:1']
  ]) {
    await assert.rejects(
      adapter.transaction.sendTransaction({
        graph: {
          root: { id: 'transaction:1', scope },
          segments: [{ role: 'origin', target: { kind: 'onchain', chainId: origin } }]
        },
        review: { chainId: chain.id, payloadFingerprint: { digestHex: 'a'.repeat(64) } }
      }),
      /Transfer review does not match/
    )
  }
  assert.deepEqual(messages, [])
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.zcash']
  assert.throws(() => getChainAdapter(selection))
})

test('NEAR intent reviews cannot switch between the main and Incognito senders', async context => {
  const flags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  context.after(() => {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = flags
  })
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.zcash', 'chain.near']
  const chain = product.list().find(entry => entry.family === 'near')
  const privateExecutionAddress = 'a'.repeat(64)
  const account = {
    active: true,
    walletId: activeAccount.keyDomainId,
    accountId: activeAccount.accountId,
    walletSource: { kind: 'software' },
    accountIndex: 0,
    networks: [{ chain, addresses: [{ value: 'main.near' }], privateExecutionAddress }]
  }
  const selection = { chainId: chain.id, account }
  const main = getChainAdapter(selection)
  const incognito = getChainAdapter({ ...selection, mode: 'private' })
  assert.equal(incognito.transaction, undefined)
  assert.equal(main.intentTransaction, undefined)
  for (const [transfer, address] of [
    [main.transaction, privateExecutionAddress],
    [incognito.intentTransaction, 'main.near'],
    [incognito.intentTransaction, 'b'.repeat(64)]
  ]) {
    await assert.rejects(
      transfer.sendTransaction({
        graph: {
          root: { scope: activeAccount, intent: { sender: { address } } },
          segments: [{ role: 'origin', target: { kind: 'onchain', chainId: chain.id } }]
        },
        review: { chainId: chain.id }
      }),
      /Transfer review does not match/
    )
  }
})

test('optional families cannot cross release flags, private key namespaces or the Zcash BIP-122 boundary', () => {
  for (const mode of ['mainnet', 'testnet']) {
    const catalog = createInitialProductChainRegistry(mode)
    const registries = [[], ['bitcoin'], ['solana'], ['bitcoin', 'solana']].map(extra => {
      const enabled = ['evm', 'near', 'zcash', ...extra]
      const registry = createAddressGatedChainRegistry(
        catalog,
        enabled.map(family => `chain.${family}`)
      )
      assert.deepEqual(new Set(registry.list().map(chain => chain.family)), new Set(enabled))
      return { registry, enabled }
    })
    const otherNetwork = mode === 'mainnet' ? 'testnet' : 'mainnet'
    for (const chain of catalog.list()) {
      for (const [chainFamily, owner] of [
        ['bip122', 'bitcoin'],
        ['solana', 'solana']
      ]) {
        const account = {
          ...activeAccount,
          network: mode,
          chainId: chain.id,
          enabled: true,
          accountIndex: 0,
          source: { kind: 'private-key', chainFamily }
        }
        for (const { registry, enabled } of registries) {
          const capabilities = resolveChainAccount(registry, account, chain.family)
          assert.equal(Boolean(capabilities), enabled.includes(owner) && owner === chain.family)
          if (capabilities) {
            assert.equal(
              resolveChainAccount(registry, { ...account, enabled: false }, chain.family),
              undefined
            )
          }
        }
        const execution = { walletSource: account.source, accountIndex: account.accountIndex }
        assert.equal(
          executionCapabilities(execution, chain, 'main', mode, false).transaction,
          owner === chain.family
        )
        assert.equal(
          executionCapabilities(execution, chain, 'main', otherNetwork, false).transaction,
          false
        )
      }
    }
  }
})

function commands({ source = { kind: 'software' }, enabled = true, registry = chains } = {}) {
  const snapshot = {
    manifest: { ...pointer, status: 'verified', activeAccount },
    accounts: [
      { id: activeAccount.accountId, keyDomainId: activeAccount.keyDomainId, accountIndex: 0 }
    ],
    keyDomains: [{ id: activeAccount.keyDomainId, source }]
  }
  return createZcashCommands({
    network,
    chains: registry,
    repository: { getActivePointer: async () => pointer, getSnapshot: async () => snapshot },
    isNetworkEnabled: async scope => {
      assert.deepEqual(scope, { ...activeAccount, network, chainId: getZcashChainId(network) })
      return enabled
    }
  })
}

test('Zcash commands reject disabled chains and unsupported keys before preparation or scheduling', async () => {
  const unexpected = () => assert.fail('Unauthorized operation reached the wallet')
  for (const options of [
    { enabled: false },
    { registry: createAddressGatedChainRegistry(product, ['chain.evm']) },
    { source: { kind: 'private-key', chainFamily: 'eip155' } }
  ]) {
    const wallet = commands(options)
    await assert.rejects(
      wallet.rotate('wallet:1', 'account:1', async () => {}, {
        prepare: unexpected,
        rotate: unexpected
      }),
      /unavailable/
    )
    await assert.rejects(
      wallet.resync({
        recovery: {
          walletId: 'wallet:1',
          accountId: 'account:1',
          network,
          assertCurrent: async () => {}
        },
        birthdayHeight: 100,
        schedule: unexpected,
        resync: unexpected
      }),
      /unavailable/
    )
  }
})

test('rotation and resync bind the operation to the active account and recovery network', async () => {
  const wallet = commands()
  const rotation = { prepare: async () => {}, rotate: async (...ids) => ids }
  const assertActive = async () => {}
  await assert.rejects(
    wallet.rotate('wallet:1', 'account:2', assertActive, rotation),
    /account changed/
  )
  assert.deepEqual(await wallet.rotate('wallet:1', 'account:1', assertActive, rotation), [
    'wallet:1',
    'account:1'
  ])
  const recovery = {
    walletId: 'wallet:1',
    accountId: 'account:1',
    network,
    assertCurrent: async () => {}
  }
  const request = {
    recovery,
    birthdayHeight: 100,
    schedule: async (id, run) => {
      assert.equal(id, recovery.walletId)
      await run()
    },
    resync: async (scope, height) => {
      assert.equal(scope, recovery)
      assert.equal(height, 100)
    }
  }
  await assert.rejects(
    wallet.resync({ ...request, recovery: { ...recovery, network: 'testnet' } }),
    /scope/
  )
  await assert.rejects(
    wallet.resync({
      ...request,
      schedule: async () => {
        throw new Error('Sync is still active')
      },
      resync: () => assert.fail('Cannot reset a wallet while sync is active')
    }),
    /Sync is still active/
  )
  await wallet.resync(request)
})

test('balance reads use only registered sources for the enabled chain and matching network', async () => {
  const nearId = 'near:mainnet'
  const context = {
    chains: createAddressGatedChainRegistry(product, ['chain.bitcoin'])
  }
  const readers = registerBalanceReaders(context, {
    bitcoin: readAdapters.bitcoin.balance(network, () => ({
      portfolio: { readCachedActiveSource: async () => null }
    })),
    solana: readAdapters.solana.balance(() =>
      assert.fail('Disabled balance source was constructed')
    ),
    near: readAdapters.near.balance(() => assert.fail('Disabled balance source was constructed'))
  })
  assert.deepEqual(
    readers.map(item => item.chainId),
    [product.list().find(chain => chain.family === 'bitcoin').id]
  )
  assert.equal(await readers[0].reader.readCachedActiveSource(), null)

  const nearContext = {
    chains: createAddressGatedChainRegistry(product, ['chain.near']),
    assets: { list: () => [{ id: `${nearId}/slip44:397` }] }
  }
  for (const factories of [
    {},
    {
      near: readAdapters.near.balance(() => ({
        chainId: 'near:testnet',
        readSource: () => assert.fail('Wrong network')
      }))
    }
  ]) {
    assert.throws(
      () => registerBalanceReaders(nearContext, factories),
      /Missing matching balance source for near:mainnet/
    )
  }
  assert.deepEqual(
    registerBalanceReaders(nearContext, {
      near: readAdapters.near.balance(() => ({
        chainId: nearId,
        readSource: async () => null
      }))
    }).map(item => item.chainId),
    [nearId]
  )

  assert.throws(
    () =>
      registerBalanceReaders(
        { chains: createAddressGatedChainRegistry(product, ['chain.evm']) },
        {
          evm: readAdapters.evm.balance({
            networks: [],
            createRpc: () => assert.fail('An unmatched EVM RPC was constructed'),
            identityReaders: {}
          })
        }
      ),
    /Missing matching balance source for eip155:/
  )
})

test('family dispatch respects chain identity, account keys and private execution binding', () => {
  const account = {
    ...activeAccount,
    network,
    source: { kind: 'software' },
    accountIndex: 0,
    enabled: true
  }
  for (const family of ['evm', 'near']) {
    const chainId = chains.list().find(chain => chain.family === family).id
    const scope = { ...account, chainId }
    const chain = resolveChainAccount(chains, scope, family)
    const owner = { walletSource: account.source, accountIndex: account.accountIndex }
    assert.equal(executionCapabilities(owner, chain, 'private', network, false).transaction, false)
    assert.equal(executionCapabilities(owner, chain, 'private', network, true).transaction, true)
    assert.equal(resolveChainAccount(chains, scope, 'zcash'), undefined)
    assert.equal(resolveChainAccount(chains, { ...scope, network: 'testnet' }, family), undefined)
  }
})
