import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import {
  ADAPTER_FAMILIES,
  CHAIN_FAMILY_POLICY,
  DEFAULT_ENABLED_CHAIN_FEATURE_FLAGS
} from '../../extension/src/config/multichain-feature-flags.ts'
import { BUILTIN_EVM_NETWORKS } from '../../extension/src/config/networks.ts'
import { RHEA_SWAP_CHAIN_CATALOG } from '../../extension/src/core/swap/rhea-swap-request.ts'
import { fetchMarket } from '../src/home/privacy/market.ts'
import {
  COMING_SOON,
  NOIR_CHAINS,
  NOIR_EVM_CHAINS,
  RPC_REGISTRY_URL,
  SWAP_CHAINS,
  parseBonsai,
  quantumSafeZec,
  readBonsai
} from '../src/home/privacy/pq.ts'

const AT = '2026-12-14T10:00:00.000Z'
const NO_NEEDS = { defillama: [], coingecko: [], zecstats: false, flows: [] }

test('stored flags survive a round trip and anything else is refused', () => {
  const flags = parseBonsai(
    { chains: [{ id: 'zcash-mainnet', bonsaiEnabled: { chromeStore: false, nonStore: true } }] },
    AT
  )
  assert.deepEqual(flags, {
    fetchedAt: AT,
    url: RPC_REGISTRY_URL,
    chromeStore: false,
    nonStore: true
  })
  assert.deepEqual(readBonsai(JSON.parse(JSON.stringify(flags))), flags)
  assert.equal(readBonsai({ ...flags, nonStore: 'yes' }), null)
})

test('the RPC registry says where Quantum-Safe ZEC is on; no flags means off everywhere', () => {
  assert.deepEqual(parseBonsai({ chains: [{ id: 'zcash-mainnet' }] }, AT), {
    fetchedAt: AT,
    url: RPC_REGISTRY_URL,
    chromeStore: false,
    nonStore: false
  })
  assert.equal(parseBonsai({ chains: [{ id: 'zcash-testnet' }] }, AT), null)
  assert.equal(
    parseBonsai({ chains: [{ id: 'zcash-mainnet', bonsaiEnabled: { chromeStore: 1 } }] }, AT),
    null
  )
  assert.equal(parseBonsai([], AT), null)
})

test('Noir’s Quantum-Safe ZEC follows the install channels', () => {
  const flags = (chromeStore, nonStore) => ({
    fetchedAt: AT,
    url: RPC_REGISTRY_URL,
    chromeStore,
    nonStore
  })
  assert.equal(quantumSafeZec(flags(false, false)), 'switching-on')
  assert.equal(quantumSafeZec(null), 'switching-on')
  assert.equal(quantumSafeZec(flags(false, true)), 'rolling-out')
  assert.equal(quantumSafeZec(flags(true, true)), 'live')
})

test('the RPC registry is read every fifteen minutes; a failure keeps the last flags', async () => {
  const calls = []
  let failing = false
  const fakeFetch = async url => {
    calls.push(url)
    if (failing) return new Response('busy', { status: 503 })
    return Response.json({
      chains: [{ id: 'zcash-mainnet', bonsaiEnabled: { chromeStore: true, nonStore: true } }]
    })
  }
  const now = () => new Date(AT)
  const first = await fetchMarket(NO_NEEDS, { fetch: fakeFetch, now })
  assert.deepEqual(calls, [RPC_REGISTRY_URL])
  assert.equal(first.bonsai.chromeStore, true)

  calls.length = 0
  await fetchMarket(NO_NEEDS, { fetch: fakeFetch, now, previous: first, scope: 'prices' })
  assert.deepEqual(calls, [])

  failing = true
  const options = { fetch: fakeFetch, now, previous: first, scope: 'hourly' }
  assert.equal((await fetchMarket(NO_NEEDS, options)).bonsai, first.bonsai)
})

test('the chains in Noir and coming soon match the extension', () => {
  assert.deepEqual(DEFAULT_ENABLED_CHAIN_FEATURE_FLAGS, ['chain.zcash', 'chain.evm', 'chain.near'])
  for (const family of ADAPTER_FAMILIES) {
    assert.equal(CHAIN_FAMILY_POLICY[family].flag, `chain.${family}`)
  }
  const upcoming = ADAPTER_FAMILIES.filter(
    family => !CHAIN_FAMILY_POLICY[family].defaultEnabled
  ).sort()
  assert.deepEqual([...COMING_SOON].sort(), upcoming)
  assert.deepEqual(upcoming, ['bitcoin', 'dash', 'solana'])
  assert.ok(NOIR_CHAINS.includes('near'))
  const CHAIN_IDS = {
    1: 'ethereum',
    56: 'bnb-chain',
    8453: 'base',
    42161: 'arbitrum',
    137: 'polygon'
  }
  const ids = BUILTIN_EVM_NETWORKS.mainnet.map(network => CHAIN_IDS[network.numericChainId])
  assert.ok(!ids.includes(undefined), 'a built-in EVM network the dashboard does not list')
  assert.deepEqual([...ids].sort(), [...NOIR_EVM_CHAINS].sort())
  assert.ok(NOIR_CHAINS.includes('zcash'))
})

test('the Swap chains are the ones the extension lets users choose', () => {
  const evm = RHEA_SWAP_CHAIN_CATALOG.filter(entry => entry.walletFamily === 'evm').map(
    entry => entry.tokenListChainId
  )
  const builtIn = [1, 56, 137, 8453, 42161]
  const SWAP_IDS = {
    10: 'optimism',
    100: 'gnosis',
    143: 'monad',
    196: 'x-layer',
    999: 'hyperevm',
    4663: 'robinhood-chain',
    9745: 'plasma',
    43114: 'avalanche',
    80094: 'berachain'
  }
  const ids = evm.filter(id => !builtIn.includes(id)).map(id => SWAP_IDS[id])
  assert.ok(!ids.includes(undefined), 'a Swap chain the page does not list')
  assert.deepEqual(ids.sort(), [...SWAP_CHAINS].sort())
})

test('the site neither reads nor cites another post-quantum tracker', () => {
  const root = new URL('../src/', import.meta.url)
  for (const file of readdirSync(root, { recursive: true })) {
    if (!/\.(ts|tsx|css)$/.test(file)) continue
    const text = readFileSync(new URL(file, root), 'utf8')
    assert.doesNotMatch(text, /pq ?tracker|altlayer|altresear/i, file)
  }
})
