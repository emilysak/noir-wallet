import { test } from 'node:test'
import { expect } from '@playwright/test'
import bs58check from 'bs58check'
import { DASH_CHAIN_IDS } from '../../../../src/core/chains/registry/chain-ids.ts'
import { DashInsightClient } from '../../../../src/infrastructure/chains/dash/dash-insight-client.ts'
import { createDashActivityHistorySource } from '../../../../src/infrastructure/chains/dash/dash-activity-history-source.ts'

const chainId = DASH_CHAIN_IDS.mainnet
const owned = bs58check.encode(Uint8Array.of(0x4c, ...Array(20).fill(1)))
const external = bs58check.encode(Uint8Array.of(0x4c, ...Array(20).fill(2)))
const scope = { network: 'mainnet', walletId: 'wallet', accountId: 'account', chainId }
const tx = (id, vin, vout) => ({
  transactionId: id.repeat(64),
  confirmations: 2,
  instantSendLocked: false,
  time: 1_700_000_000,
  vin,
  vout
})

function mockFetch(handler) {
  const previous = globalThis.fetch
  globalThis.fetch = async input =>
    new Response(JSON.stringify(handler(new URL(String(input)))), {
      headers: { 'content-type': 'application/json' }
    })
  return () => {
    globalThis.fetch = previous
  }
}

test('Dash Insight reads bounded successive history pages and accepts coinbase without input value', async () => {
  const pages = []
  const restore = mockFetch(url => {
    const from = Number(url.searchParams.get('from'))
    pages.push([from, Number(url.searchParams.get('to'))])
    const count = from === 0 ? 50 : 1
    return {
      items: Array.from({ length: count }, (_, index) => ({
        txid: (from + index).toString(16).padStart(64, '0'),
        vin: [{ coinbase: 'abcdef' }],
        vout: [{ valueSat: 1000, scriptPubKey: { addresses: [owned] } }]
      }))
    }
  })
  try {
    const client = new DashInsightClient({ chainId, baseUrl: 'https://dash.example/insight-api/' })
    const history = await client.getAddressTransactions(owned)
    expect(history).toHaveLength(51)
    expect(history[50].vin).toEqual([{ address: null, valueDuffs: '0' }])
    expect(pages).toEqual([
      [0, 50],
      [50, 100]
    ])
  } finally {
    restore()
  }
})

test('Dash Insight caps history at 200 transactions even when every page is full', async () => {
  const pages = []
  const restore = mockFetch(url => {
    const from = Number(url.searchParams.get('from'))
    pages.push(from)
    return {
      items: Array.from({ length: 50 }, (_, index) => ({
        txid: (from + index).toString(16).padStart(64, '0'),
        vin: [{ coinbase: 'abcdef' }],
        vout: [{ valueSat: 1000, scriptPubKey: { addresses: [owned] } }]
      }))
    }
  })
  try {
    const client = new DashInsightClient({ chainId, baseUrl: 'https://dash.example/insight-api/' })
    expect(await client.getAddressTransactions(owned)).toHaveLength(200)
    expect(pages).toEqual([0, 50, 100, 150])
  } finally {
    restore()
  }
})

test('Dash activity outgoing amount excludes network fee and includes non-wallet outputs', async () => {
  const source = createDashActivityHistorySource({
    chainId,
    assetId: `${chainId}/slip44:5`,
    requiredConfirmations: 1,
    rpc: {
      getTipHeight: async () => 1,
      getAddressTransactions: async () => [
        tx(
          'a',
          [{ address: owned, valueDuffs: '100000' }],
          [
            { address: external, valueDuffs: '60000' },
            { address: owned, valueDuffs: '39000' }
          ]
        )
      ]
    }
  })
  const [item] = await source.readAddressActivity({ scope, ownedAddresses: [owned] })
  expect(item.snapshot.direction).toBe('outgoing')
  expect(item.snapshot.primaryAmount?.amountRaw).toBe('60000')
})
