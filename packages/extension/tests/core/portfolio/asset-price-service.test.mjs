import {
  createPriceMappings as createMappings,
  createMarketMappings
} from '../../helpers/asset-market-fixtures.mjs'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { encodeFunctionResult, multicall3Abi, parseAbi, zeroAddress, zeroHash } from 'viem'
import { FLAP_TOKEN_QUERY, FOUR_MEME_BSC, FOUR_MEME_TOKEN_QUERY } from '@noir-wallet/bsc-trade'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions
} from '../../../src/core/chains/registry/index.ts'
import { filterAssetDefinitionsForChains } from '../../../src/core/chains/registry/asset-registry.ts'
import { createFeatureGatedChainRegistry } from '../../../src/core/chains/registry/feature-gated-registry.ts'
import { parseAssetPriceReadModel } from '../../../src/core/prices/index.ts'
import {
  ASSET_PRICE_FRESH_MS,
  isFreshWalletAssetPrice,
  isBatchPrice
} from '../../../src/core/prices/asset-price.ts'
import { getAssetPriceSourceMappings } from '../../../src/core/prices/asset-market-mappings.ts'
import { MAINNET_FAST_PRICE_ASSET_IDS } from '../../../src/core/prices/batch-price-identity.ts'
import { readRheaBatchPrices } from '../../../src/services/market/rhea-batch-prices.ts'
import { DexScreenerMarketChangeService } from '../../../src/services/market/dex-screener-market-change-service.ts'
import { readBatchPrices } from '../../../src/services/market/batch-price-requests.ts'
import { OneClickAssetPriceService } from '../../../src/services/market/one-click-asset-price-service.ts'
import {
  BackgroundAssetPriceService,
  mergeAssetMarketChanges
} from '../../../src/services/market/sources.ts'
import { createIntentsWalletAssetCatalog } from '../../../src/services/tokens/intents-wallet-assets.ts'
import { SwapTokenCatalog } from '../../../src/services/swap/swap-token-catalog.ts'
import {
  hasRetryablePortfolioPriceGap,
  summarizePortfolioFiat
} from '../../../src/core/portfolio/portfolio-fiat.ts'

const BATCH_PRICE_UPDATED = '2026-12-08T11:30:00Z'

function batchPrice(assetId, extra = {}) {
  return {
    assetId,
    status: 'fresh',
    priceUsd: '123.456789012345678901',
    source: 'cex',
    updatedAt: BATCH_PRICE_UPDATED,
    ...extra
  }
}

test('PancakeSwap prices match exact chain and contract, falling back only for uncovered assets', async context => {
  const address = '0xd4578f7c35c8521e12bf774e030790aed6d97777'
  const halo = `eip155:56/erc20:${address}`
  const missingAddress = '0x596dbc8b6d1905ac1a6c511c9dfa4538af80ffff'
  const missing = `eip155:56/erc20:${missingAddress}`
  const rheaAddress = `0x${'1'.repeat(40)}`
  const rheaOnly = `eip155:56/erc20:${rheaAddress}`
  const bnb = 'eip155:56/slip44:714'
  const other = `eip155:1/erc20:${address}`
  const polygon = `eip155:137/erc20:${address}`
  const queries = []
  const fallback = []
  const fourMeme = []
  context.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input)
    if (url.hostname === 'stock-terminal-ws.pancakeswap.com') {
      return Response.json({
        tokens: [
          { chainId: 56, address: missingAddress, extensions: { launchpad: 'four-meme' } },
          { chainId: 1, address: rheaAddress, extensions: { launchpad: 'flap' } }
        ]
      })
    }
    if (url.hostname === 'four.meme') {
      fourMeme.push(url.searchParams.get('address'))
      const tokenPrice = {
        price: '0.000064486520214632426871240011',
        modifyDate: String(Date.now())
      }
      return Response.json({
        code: 0,
        data: { address: missingAddress, networkCode: 'BSC', status: 'TRADE', tokenPrice }
      })
    }
    if (url.hostname === 'wallet-api.pancakeswap.com') {
      queries.push(decodeURIComponent(url.pathname))
      return Response.json({
        [`56:${address}`]: 0.19293151265842537,
        [`56:${zeroAddress}`]: 428.45,
        [`1:${address}`]: 0,
        [`137:${address}`]: 999
      })
    }
    const { assetIds } = JSON.parse(init.body)
    fallback.push(...assetIds)
    return Response.json({ prices: assetIds.map(id => batchPrice(id)) })
  })
  const quotes = await readBatchPrices([
    halo,
    bnb,
    halo,
    other,
    polygon,
    missing,
    rheaOnly,
    `eip155:97/erc20:${address}`
  ])
  expect(queries).toEqual([
    `/v1/prices/list/56:${address},56:${zeroAddress},1:${address},56:${missingAddress},56:${rheaAddress}`
  ])
  expect(fallback.sort()).toEqual([other, polygon, rheaOnly].sort())
  expect(fourMeme).toEqual([missingAddress])
  const model = parseAssetPriceReadModel({
    source: 'wallet-market-data',
    status: 'ready',
    fetchedAt: Date.now(),
    quotes,
    missingAssetIds: []
  })
  expect(model.quotes).toHaveLength(6)
  expect(model.quotes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        assetId: halo,
        source: 'pancakeswap',
        priceUsd: '0.19293151265842537'
      }),
      expect.objectContaining({ assetId: bnb, source: 'pancakeswap', priceUsd: '428.45' }),
      expect.objectContaining({ assetId: rheaOnly, source: 'rhea-batch' }),
      expect.objectContaining({
        assetId: missing,
        source: 'four-meme',
        priceUsd: '0.000064486520214632'
      })
    ])
  )
  expect(model.quotes.every(isBatchPrice)).toBe(true)
})

function multicallResponse(body, results) {
  const { id, method } = JSON.parse(body)
  const result =
    method === 'eth_chainId'
      ? '0x38'
      : encodeFunctionResult({
          abi: multicall3Abi,
          functionName: 'aggregate3',
          result: results.map(data => ({ success: data !== null, returnData: data ?? '0x' }))
        })
  return Response.json({ jsonrpc: '2.0', id, result })
}

function flapResult({ quoteTokenAddress, pairAddress = zeroAddress, price = 0n }) {
  return encodeFunctionResult({
    abi: parseAbi([FLAP_TOKEN_QUERY]),
    functionName: 'getTokenV8Safe',
    result: {
      status: price ? 1 : 4,
      reserve: 0n,
      circulatingSupply: 0n,
      price,
      tokenVersion: 0,
      r: 0n,
      h: 0n,
      k: 0n,
      dexSupplyThresh: 0n,
      quoteTokenAddress,
      nativeToQuoteSwapEnabled: false,
      extensionID: zeroHash,
      buyTaxRate: 0n,
      sellTaxRate: 0n,
      pool: pairAddress,
      progress: 0n,
      lpFeeProfile: 0,
      dexId: 0
    }
  })
}

test('BSC curves convert Four.meme PUBLISH and unlisted Flap prices using their own quote assets', async context => {
  const four = `0x${'5'.repeat(40)}`
  const flap = `0x${'6'.repeat(40)}`
  const ids = [four, flap].map(address => `eip155:56/erc20:${address}`)
  const info = encodeFunctionResult({
    abi: parseAbi([FOUR_MEME_TOKEN_QUERY]),
    functionName: 'getTokenInfo',
    result: [2n, FOUR_MEME_BSC.tokenManager2, zeroAddress, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, false]
  })
  const portal = flapResult({ quoteTokenAddress: FOUR_MEME_BSC.zec, price: 3_000_000_000n })
  context.mock.method(globalThis, 'fetch', async (input, init) => {
    const host = new URL(input).hostname
    if (host === 'stock-terminal-ws.pancakeswap.com')
      return Response.json({
        tokens: [{ chainId: 56, address: four, classification: ['four-meme'] }]
      })
    if (host === 'four.meme')
      return Response.json({
        code: 0,
        data: {
          address: four,
          networkCode: 'BSC',
          status: 'PUBLISH',
          tokenPrice: { price: '0.000000002', modifyDate: Date.now() }
        }
      })
    if (host === 'wallet-api.pancakeswap.com')
      return Response.json({ [`56:${zeroAddress}`]: 400, [`56:${FOUR_MEME_BSC.zec}`]: 600 })
    if (host === 'api.rhea.finance') return Response.json({ prices: [] })
    return multicallResponse(init.body, [info, portal, null])
  })
  const quotes = await readBatchPrices(ids)
  expect(quotes).toMatchObject([
    { assetId: ids[0], source: 'four-meme', priceUsd: '0.0000008' },
    { assetId: ids[1], source: 'flap-portal', priceUsd: '0.0000018' }
  ])
  expect(quotes.every(isBatchPrice)).toBe(true)
})

test('Flap prices match the graduated pool and its quote token even with reordered DEX results', async context => {
  const pools = ['3', '4'].map(digit => ({
    chainId: 'bsc',
    dexId: 'pancakeswap',
    baseTokenAddress: `0x${digit.repeat(40)}`,
    pairAddress: `0x${digit.repeat(39)}f`,
    quoteTokenAddress: FOUR_MEME_BSC.zec,
    minimumLiquidityUsd: 10000,
    minimumVolume24hUsd: 10000
  }))
  const ids = pools.map(pool => `eip155:56/erc20:${pool.baseTokenAddress}`)
  const results = pools.map(flapResult)
  const fallback = []
  const requests = []
  context.mock.method(globalThis, 'fetch', async (input, init) => {
    const host = new URL(input).hostname
    requests.push(host)
    if (host === 'stock-terminal-ws.pancakeswap.com')
      return Response.json({
        tokens: pools.map(pool => ({
          chainId: 56,
          address: pool.baseTokenAddress,
          extensions: { launchpad: 'flap', destinationPool: pool.pairAddress }
        }))
      })
    if (host === 'api.dexscreener.com')
      return Response.json({
        pairs: [
          dexPair({ ...pools[1], quoteTokenAddress: zeroAddress }),
          dexPair(pools[0], { priceUsd: '0.00042' })
        ]
      })
    if (host === 'api.rhea.finance') {
      const { assetIds } = JSON.parse(init.body)
      fallback.push(...assetIds)
      return Response.json({ prices: [] })
    }
    if (host === 'wallet-api.pancakeswap.com') return Response.json({})
    return multicallResponse(init.body, results)
  })
  const quotes = await readBatchPrices(ids)
  expect(quotes).toEqual([
    expect.objectContaining({ assetId: ids[0], source: 'flap-dex-screener', priceUsd: '0.00042' })
  ])
  expect(fallback).toEqual([ids[1]])
  expect(requests).not.toContain('four.meme')
  requests.length = 0
  expect(await readBatchPrices([ids[0]])).toMatchObject([{ assetId: ids[0], priceUsd: '0.00042' }])
  expect(requests.sort()).toEqual(['api.dexscreener.com', 'wallet-api.pancakeswap.com'])
})

test('RHEA batch prices translate native coin identities and keep wrappers tied to their contracts', async context => {
  const wbtc = 'eip155:1/erc20:0x2260fac5e5542a773aa44fbcfedf7c193bc2c599'
  const weth = 'eip155:1/erc20:0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'
  const wbnb = 'eip155:56/erc20:0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'
  const wnear = 'near:mainnet/nep141:wrap.near'
  const wrappedZec = 'near:mainnet/nep141:zec.omft.near'
  const nbtc = 'near:mainnet/nep141:nbtc.bridge.near'
  const neth = 'near:mainnet/nep141:eth.bridge.near'
  const btcb = 'eip155:56/erc20:0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c'
  const nativePrices = [
    ['bip122:000000000019d6689c085ae165831e93/slip44:0', wbtc],
    ['eip155:1/slip44:60', weth],
    ['eip155:42161/slip44:60', weth],
    ['eip155:56/slip44:714', wbnb],
    ['near:mainnet/slip44:397', wnear],
    ['bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133', wrappedZec]
  ]
  const wrappers = [wbtc, weth, wbnb, wnear, wrappedZec, nbtc, neth, btcb]
  const nativeIds = nativePrices.map(([id]) => id)
  const sameContractOnWrongChain = wbtc.replace('eip155:1/', 'eip155:56/')
  const lookalikeIds = [sameContractOnWrongChain, 'near:mainnet/nep141:nbtc.example.near']
  const unsupportedIds = [
    wbtc.replace('eip155:1/', 'eip155:11155111/'),
    wbtc.replace('eip155:1/', 'eip155:99999999/'),
    'near:testnet/nep141:wrap.near',
    'eip155:137/slip44:60',
    'eip155:137/slip44:966',
    'eip155:1/erc20:0x1234',
    'near:mainnet/nep141:two..dots.near',
    'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
    'catalog:rhea/test'
  ]
  const fastIds = [...nativeIds, ...wrappers]
  expect(MAINNET_FAST_PRICE_ASSET_IDS).toEqual(expect.arrayContaining(fastIds))
  expect(
    [...lookalikeIds, ...unsupportedIds].filter(id => MAINNET_FAST_PRICE_ASSET_IDS.includes(id))
  ).toEqual([])

  const fetchedAt = Date.parse('2026-12-08T12:00:00Z')
  context.mock.method(Date, 'now', () => fetchedAt)
  const fetchMock = context.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      prices: [...wrappers]
        .reverse()
        .map(id => batchPrice(id, id === neth ? { source: 'rhea', priceUsd: '1200.05' } : {}))
    })
  )
  const checksummedWbtc = wbtc.replace(/0x(.+)/, (_, address) => `0x${address.toUpperCase()}`)
  await expect(readRheaBatchPrices(unsupportedIds)).resolves.toEqual([])
  expect(fetchMock.mock.callCount()).toBe(0)
  const quotes = await readRheaBatchPrices([
    ...fastIds,
    ...lookalikeIds,
    ...unsupportedIds,
    checksummedWbtc,
    nativeIds[0]
  ])
  expect(fetchMock.mock.callCount()).toBe(1)
  const [url, init] = fetchMock.mock.calls[0].arguments
  expect(String(url)).toBe('https://api.rhea.finance/api/prices/batch')
  expect(init).toMatchObject({
    method: 'POST',
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer'
  })
  expect(init.headers.get('Content-Type')).toBe('application/json')
  expect(init.headers.get('Authorization')).toBeNull()
  expect(JSON.parse(init.body)).toEqual({ assetIds: [...wrappers, ...lookalikeIds] })
  expect(quotes.map(quote => quote.assetId).sort()).toEqual(fastIds.sort())
  expect(quotes.every(isBatchPrice)).toBe(true)
  const byId = new Map(quotes.map(quote => [quote.assetId, quote]))
  for (const [nativeId, wrapperId] of nativePrices) {
    expect(byId.get(nativeId)).toEqual({ ...byId.get(wrapperId), assetId: nativeId })
  }
  expect(byId.get(neth)?.priceUsd).toBe('1200.05')
  expect(byId.get(wbtc)).toMatchObject({
    priceUsd: '123.456789012345678901',
    source: 'rhea-batch',
    sourceUpdatedAt: Date.parse(BATCH_PRICE_UPDATED),
    fetchedAt,
    freshness: 'fresh'
  })
})

test('RHEA batch prices keep valid rows when siblings or entire groups fail', async context => {
  const assetIds = Array.from(
    { length: 109 },
    (_, index) => `eip155:1/erc20:0x${(index + 1).toString(16).padStart(40, '0')}`
  )
  const requestBodies = []
  context.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body)
    requestBodies.push(body)
    if (body.assetIds[0] === assetIds[0]) {
      return Response.json({ code: -1, msg: 'Request failed', data: null })
    }
    if (body.assetIds[0] === assetIds[50]) throw new TypeError('Network unavailable')
    const [good, unavailable, missing, badDecimal, numericPrice, wrongTime, otherAsset, duplicate] =
      body.assetIds
    return Response.json({
      prices: [
        batchPrice(unavailable, { status: 'unavailable', priceUsd: null }),
        batchPrice(badDecimal, { priceUsd: '0' }),
        batchPrice(numericPrice, { priceUsd: 1 }),
        batchPrice(wrongTime, { updatedAt: '2026-02-30T01:00:00Z' }),
        batchPrice(otherAsset, { source: 'dex' }),
        batchPrice(duplicate),
        batchPrice(duplicate, { priceUsd: '1' }),
        batchPrice(assetIds[0]),
        batchPrice(good)
      ]
    })
  })
  const quotes = await readRheaBatchPrices([...assetIds, assetIds[49], assetIds[100]])
  expect(requestBodies).toEqual([
    { assetIds: assetIds.slice(0, 50) },
    { assetIds: assetIds.slice(50, 100) },
    { assetIds: assetIds.slice(100) }
  ])
  expect(quotes.map(quote => quote.assetId).sort()).toEqual([assetIds[100], assetIds[106]])
  expect(quotes.every(isBatchPrice)).toBe(true)
})

test('uses fetch time for RHEA batch freshness and source time for existing wallet quotes', () => {
  const now = Date.parse('2026-12-08T12:00:00Z')
  const batch = {
    assetId: 'eip155:1/slip44:60',
    source: 'rhea-batch',
    priceUsd: '123.45',
    sourceUpdatedAt: Date.parse(BATCH_PRICE_UPDATED),
    fetchedAt: now,
    freshness: 'fresh'
  }
  const legacy = { ...batch, source: 'near-intents-1click' }
  const model = parseAssetPriceReadModel({
    source: 'wallet-market-data',
    status: 'ready',
    fetchedAt: now,
    quotes: [batch],
    missingAssetIds: []
  })
  expect(model.quotes).toEqual([batch])
  expect(isFreshWalletAssetPrice(batch, now + ASSET_PRICE_FRESH_MS)).toBe(true)
  expect(isFreshWalletAssetPrice(batch, now + ASSET_PRICE_FRESH_MS + 1)).toBe(false)
  expect(isFreshWalletAssetPrice(legacy, now)).toBe(false)
})

function token(mapping, now, price, extra = {}) {
  return {
    assetId: mapping.sourceAssetId,
    decimals: 18,
    blockchain: 'test',
    symbol: 'TEST',
    price,
    priceUpdatedAt: new Date(now - 60_000).toISOString(),
    coingeckoId: 'test',
    ...extra
  }
}

function uniqueSourceMappings(mappings) {
  return [...new Map(mappings.map(mapping => [mapping.sourceAssetId, mapping])).values()]
}

function dexPair(pool, options = {}) {
  return {
    chainId: pool.chainId,
    dexId: pool.dexId,
    pairAddress: pool.pairAddress,
    baseToken: { address: pool.baseTokenAddress, name: 'Base', symbol: 'BASE' },
    quoteToken: { address: pool.quoteTokenAddress, name: 'Quote', symbol: 'QUOTE' },
    priceUsd: options.priceUsd ?? '100',
    priceChange: { h24: options.percent24h ?? 2.5 },
    liquidity: { usd: options.liquidityUsd ?? pool.minimumLiquidityUsd + 1 },
    volume: { h24: options.volume24hUsd ?? pool.minimumVolume24hUsd + 1 }
  }
}

test('refreshes only cached custom prices while viewing a bundled asset', async () => {
  const customAssetId = 'eip155:1/erc20:0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const userModel = {
    source: 'wallet-market-data',
    status: 'error',
    fetchedAt: 1,
    quotes: [],
    missingAssetIds: [customAssetId]
  }
  const calls = []
  const service = new BackgroundAssetPriceService(
    {
      readCached: async () => {
        calls.push('bundled-price-read')
        return {
          source: 'wallet-market-data',
          status: 'error',
          fetchedAt: 1,
          quotes: [],
          missingAssetIds: []
        }
      },
      refreshExcluding: async () => ({
        source: 'wallet-market-data',
        status: 'error',
        fetchedAt: 1,
        quotes: [],
        missingAssetIds: []
      })
    },
    {
      readCached: async () => {
        calls.push('bundled-market-read')
        return { fetchedAt: 1, quotes: [], missingAssetIds: [] }
      },
      refresh: async () => ({ fetchedAt: 1, quotes: [], missingAssetIds: [] })
    },
    undefined,
    {
      hasAsset: assetId => assetId.toLowerCase() === customAssetId,
      readCached: async () => {
        calls.push('read')
        return userModel
      },
      refresh: async assetId => {
        calls.push(assetId ?? 'refresh')
        return userModel
      }
    }
  )

  await service.refresh('eip155:1/slip44:60')
  expect(calls).toEqual(['read'])
  await service.refresh(customAssetId)
  expect(calls).toHaveLength(4)
  expect(calls).toEqual(
    expect.arrayContaining(['read', 'bundled-price-read', 'bundled-market-read', customAssetId])
  )
  await service.refresh(customAssetId.toUpperCase())
  expect(calls).toHaveLength(7)
  expect(calls).toContain(customAssetId.toUpperCase())
  expect(calls.filter(call => call === 'bundled-price-read')).toHaveLength(2)
  expect(calls.filter(call => call === 'bundled-market-read')).toHaveLength(2)
  await service.refresh()
  expect(calls.at(-1)).toBe('refresh')
})

test('maps only canonical product assets to explicit 1Click sources on both builds', () => {
  for (const network of ['mainnet', 'testnet']) {
    const { assets, mappings } = createMappings(network)
    const expectedSymbols = [
      'ZEC',
      'ETH',
      'USDC',
      'ETH',
      'USDC',
      network === 'mainnet' ? 'BNB' : 'tBNB',
      'ETH',
      'USDC',
      'POL',
      'USDC',
      'BTC',
      'SOL',
      'NEAR',
      'DASH',
      ...(network === 'mainnet' ? ['USDT', 'USDC', 'USDT', 'WETH'] : [])
    ]
    expect(mappings.map(item => assets.resolve(item.assetId).metadata.symbol)).toEqual(
      expectedSymbols
    )
    expect(new Set(mappings.map(item => item.assetId)).size).toBe(expectedSymbols.length)
    expect(new Set(mappings.map(item => item.marketAssetId)).size).toBe(
      network === 'mainnet' ? 11 : 9
    )
    expect(new Set(mappings.map(item => item.sourceAssetId)).size).toBe(
      network === 'mainnet' ? 13 : 9
    )
    expect(mappings.find(item => item.marketAssetId === 'solana')?.sourceAssetId).toBe(
      'nep141:sol.omft.near'
    )
    expect(mappings.find(item => item.marketAssetId === 'near')?.sourceAssetId).toBe(
      'nep141:wrap.near'
    )
  }
})

test('keeps dynamic price catalogs bounded without the legacy 100-asset ceiling', () => {
  const mappings = Array.from({ length: 101 }, (_, index) => {
    const address = `0x${index.toString(16).padStart(40, '0')}`
    return {
      assetId: `eip155:1/erc20:${address}`,
      marketAssetId: `asset-${index}`,
      sourceAssetId: `nep141:asset-${index}.omft.near`
    }
  })
  expect(
    () =>
      new OneClickAssetPriceService({
        mappings,
        cache: { get: async () => null, put: async () => {} }
      })
  ).not.toThrow()
  expect(
    parseAssetPriceReadModel({
      source: 'wallet-market-data',
      status: 'error',
      fetchedAt: 0,
      quotes: [],
      missingAssetIds: mappings.map(mapping => mapping.assetId)
    }).missingAssetIds
  ).toHaveLength(101)
})

test('derives price sources for every discovered Solana and NEAR Intents asset', () => {
  const now = new Date().toISOString()
  const catalog = createIntentsWalletAssetCatalog(
    [
      {
        assetId: 'nep141:sol-usdc.omft.near',
        blockchain: 'sol',
        contractAddress: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        decimals: 6,
        price: 1,
        priceUpdatedAt: now,
        symbol: 'USDC'
      },
      {
        assetId: 'nep141:jup.omft.near',
        blockchain: 'sol',
        contractAddress: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
        decimals: 6,
        price: 0.42,
        priceUpdatedAt: now,
        symbol: 'JUP',
        coingeckoId: 'jupiter-exchange-solana'
      },
      {
        assetId: 'nep141:near-usdc',
        blockchain: 'near',
        contractAddress: '17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1',
        decimals: 6,
        price: 1,
        priceUpdatedAt: now,
        symbol: 'USDC'
      },
      {
        assetId: 'nep141:usdt.tether-token.near',
        blockchain: 'near',
        contractAddress: 'usdt.tether-token.near',
        decimals: 6,
        price: 1,
        priceUpdatedAt: now,
        symbol: 'USDT'
      }
    ],
    'mainnet'
  )
  expect(catalog.priceMappings).toEqual([
    {
      assetId:
        'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      marketAssetId: 'intents-asset',
      sourceAssetId: 'nep141:sol-usdc.omft.near'
    },
    {
      assetId:
        'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      marketAssetId: 'jupiter-exchange-solana',
      sourceAssetId: 'nep141:jup.omft.near'
    },
    {
      assetId:
        'near:mainnet/nep141:17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1',
      marketAssetId: 'intents-asset',
      sourceAssetId: 'nep141:near-usdc'
    },
    {
      assetId: 'near:mainnet/nep141:usdt.tether-token.near',
      marketAssetId: 'intents-asset',
      sourceAssetId: 'nep141:usdt.tether-token.near'
    }
  ])
})

test('does not map a native reference unless it matches the exact built-in chain identity', () => {
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, [
    ...getBundledInitialProductAssetDefinitions('mainnet'),
    {
      chainId: 'eip155:1',
      namespace: 'slip44',
      reference: '133',
      kind: 'native',
      metadata: { name: 'Impostor Zcash', symbol: 'ZEC', decimals: 8 },
      source: 'bundled',
      verification: 'trusted'
    }
  ])

  expect(
    getAssetPriceSourceMappings('mainnet', assets).map(mapping => mapping.assetId)
  ).not.toContain('eip155:1/slip44:133')
})

test('maps release assets to fixed DEX Screener pools without symbol discovery', () => {
  for (const network of ['mainnet', 'testnet']) {
    const { assets, mappings } = createMarketMappings(network)
    expect(mappings).toHaveLength(7)
    expect(new Set(mappings.map(mapping => mapping.assetId)).size).toBe(7)
    expect(new Set(mappings.map(mapping => mapping.marketAssetId)).size).toBe(5)
    expect(
      new Set(mappings.map(mapping => `${mapping.pool.chainId}:${mapping.pool.pairAddress}`)).size
    ).toBe(5)
    expect(mappings.map(mapping => assets.resolve(mapping.assetId).metadata.symbol)).toEqual([
      'ZEC',
      'ETH',
      'ETH',
      network === 'mainnet' ? 'BNB' : 'tBNB',
      'ETH',
      'POL',
      'BTC'
    ])
    expect(
      mappings.some(mapping => assets.resolve(mapping.assetId).metadata.symbol === 'USDC')
    ).toBe(false)
  }
})

test('shares one in-flight token response between Swap and portfolio prices', async context => {
  const { mappings } = createMappings()
  const now = Date.now()
  const catalog = uniqueSourceMappings(mappings).map(mapping => token(mapping, now, 2))
  const originalFetch = globalThis.fetch
  let requests = 0
  context.after(() => {
    globalThis.fetch = originalFetch
  })
  globalThis.fetch = async () => {
    requests += 1
    await new Promise(resolve => setImmediate(resolve))
    return Response.json(catalog)
  }
  const swapCatalog = new SwapTokenCatalog()
  const service = new OneClickAssetPriceService({
    mappings,
    now: () => now,
    cache: { get: async () => null, put: async () => {} },
    readCatalog: options => swapCatalog.readOneClickCatalog(options)
  })

  const [tokens, prices] = await Promise.all([swapCatalog.readOneClickCatalog(), service.refresh()])

  expect(requests).toBe(1)
  expect(tokens).toEqual(catalog)
  expect(prices.quotes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ assetId: mappings[0].assetId, priceUsd: '2' })
    ])
  )
})

test('serves fresh prices, keeps bounded stale cache, and expires old quotes instead of using zero', async () => {
  const { mappings } = createMappings()
  let now = Date.parse('2026-08-09T10:00:00.000Z')
  let stored = null
  let fetchCount = 0
  let offline = false
  const service = new OneClickAssetPriceService({
    mappings,
    now: () => now,
    cache: {
      get: async () => stored,
      put: async value => {
        stored = value
      }
    },
    fetch: async () => {
      fetchCount += 1
      if (offline) throw new Error('offline')
      return new Response(
        JSON.stringify(
          uniqueSourceMappings(mappings).map((mapping, index) => token(mapping, now, 10 + index))
        )
      )
    }
  })

  await expect(service.readCached()).resolves.toMatchObject({
    status: 'error',
    quotes: [],
    missingAssetIds: mappings.map(item => item.assetId)
  })
  const fresh = await service.refresh()
  expect(parseAssetPriceReadModel(fresh)).toMatchObject({ status: 'ready' })
  expect(fresh.quotes).toHaveLength(mappings.length)
  const ethereumNativeAssetIds = new Set([
    'eip155:1/slip44:60',
    'eip155:8453/slip44:60',
    'eip155:42161/slip44:60'
  ])
  const ethPrices = fresh.quotes
    .filter(quote => ethereumNativeAssetIds.has(quote.assetId))
    .map(quote => quote.priceUsd)
  expect(ethPrices).toEqual(['11', '11', '11'])
  const sharedUsdcIds = new Set(
    mappings
      .filter(
        mapping => mapping.marketAssetId === 'usd-coin' && !mapping.assetId.startsWith('eip155:56/')
      )
      .map(mapping => mapping.assetId)
  )
  const usdcPrices = fresh.quotes
    .filter(quote => sharedUsdcIds.has(quote.assetId))
    .map(quote => quote.priceUsd)
  expect(usdcPrices).toEqual(Array(4).fill('12'))
  expect(fetchCount).toBe(1)

  await service.refresh()
  expect(fetchCount).toBe(1)

  offline = true
  now += 10 * 60 * 1000
  const stale = await service.refresh()
  expect(stale.status).toBe('partial')
  expect(stale.quotes.every(quote => quote.freshness === 'stale')).toBe(true)

  now += 22 * 60 * 1000
  const expired = await service.refresh()
  expect(expired).toMatchObject({ status: 'error', quotes: [] })
  expect(expired.missingAssetIds).toEqual(mappings.map(item => item.assetId))
})

test('uses explicit cross-chain price fallbacks only when the local quote is unavailable', async () => {
  const { mappings } = createMappings()
  const ethereumUsdtId = 'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7'
  const bnbUsdtId = 'eip155:56/erc20:0x55d398326f99059ff775485246999027b3197955'
  const bnbUsdcId = 'eip155:56/erc20:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
  const ethereumUsdt = mappings.find(mapping => mapping.assetId === ethereumUsdtId)
  const bnbUsdt = mappings.find(mapping => mapping.assetId === bnbUsdtId)
  const ethereumUsdc = mappings.find(
    mapping => mapping.assetId.startsWith('eip155:1/erc20:') && mapping.marketAssetId === 'usd-coin'
  )
  let now = Date.parse('2026-08-09T10:00:00.000Z')
  let cached = null
  const sameSymbol = token({ sourceAssetId: 'nep141:unrelated.omft.near' }, now, 99, {
    symbol: 'USDC'
  })
  let catalog = [token(ethereumUsdt, now, 1.01), token(ethereumUsdc, now, 0.99), sameSymbol]
  const service = new OneClickAssetPriceService({
    mappings,
    now: () => now,
    cache: {
      get: async () => cached,
      put: async snapshot => {
        cached = snapshot
      }
    },
    fetch: async () => Response.json(catalog)
  })
  const pricesById = model =>
    Object.fromEntries(model.quotes.map(quote => [quote.assetId, quote.priceUsd]))
  expect(pricesById(await service.refresh())).toMatchObject({
    [bnbUsdtId]: '1.01',
    [bnbUsdcId]: '0.99'
  })

  now += 60_000
  catalog.push(token(bnbUsdt, now, 1.02))
  expect(pricesById(await service.refresh())).toMatchObject({
    [ethereumUsdtId]: '1.01',
    [bnbUsdtId]: '1.02'
  })

  now += 60_000
  catalog = [token(ethereumUsdt, now - 31 * 60_000, 1.01), token(bnbUsdt, now, 1.02), sameSymbol]
  const refreshed = await service.refresh()
  expect(pricesById(refreshed)).toMatchObject({ [ethereumUsdtId]: '1.02' })
  expect(refreshed.missingAssetIds).toContain(bnbUsdcId)
})

test('preserves shared prices when a dynamic asset catalog changes', async () => {
  const mappings = uniqueSourceMappings(createMappings().mappings).slice(0, 2)
  let now = Date.parse('2026-08-09T10:00:00.000Z')
  let stored = null
  let fetchCount = 0
  const cache = {
    get: async () => stored,
    put: async value => {
      stored = value
    }
  }
  const createService = mapping =>
    new OneClickAssetPriceService({
      mappings: [mapping],
      cache,
      now: () => now,
      fetch: async () => {
        fetchCount += 1
        return new Response(JSON.stringify([token(mapping, now, fetchCount)]))
      }
    })
  const first = createService(mappings[0])
  const second = createService(mappings[1])

  await first.refresh()
  now += 1_000
  await second.refresh()
  expect(stored.quotes.map(quote => quote.assetId)).toEqual([
    mappings[0].assetId,
    mappings[1].assetId
  ])
  await expect(first.refresh()).resolves.toMatchObject({
    status: 'ready',
    quotes: [{ assetId: mappings[0].assetId, freshness: 'fresh' }]
  })
  expect(fetchCount).toBe(2)

  now += 5 * 60_000
  await expect(first.readCached()).resolves.toMatchObject({
    status: 'partial',
    quotes: [{ assetId: mappings[0].assetId, freshness: 'stale' }]
  })
  now += 30 * 60_000
  await second.refresh()
  expect(stored.quotes.map(quote => quote.assetId)).toEqual([mappings[1].assetId])
})

test('treats a discovered token with no provider price as missing without dropping other prices', async () => {
  const { mappings } = createMappings()
  const now = Date.parse('2026-08-09T10:00:00.000Z')
  const unique = uniqueSourceMappings(mappings)
  const missingSourceAssetId = unique[0].sourceAssetId
  const service = new OneClickAssetPriceService({
    mappings,
    now: () => now,
    cache: { get: async () => null, put: async () => {} },
    fetch: async () =>
      Response.json(
        unique.map((mapping, index) =>
          token(mapping, now, mapping.sourceAssetId === missingSourceAssetId ? 0 : 10 + index)
        )
      )
  })

  const result = await service.refresh()
  expect(result.status).toBe('partial')
  expect(result.quotes.length).toBeGreaterThan(0)
  expect(result.missingAssetIds).toEqual(
    mappings
      .filter(mapping => mapping.sourceAssetId === missingSourceAssetId)
      .map(mapping => mapping.assetId)
  )
})

test('normalizes provider float precision without dropping the price batch', async () => {
  const { mappings } = createMappings()
  const now = Date.parse('2026-08-09T10:00:00.000Z')
  const unique = uniqueSourceMappings(mappings)
  const highPrecisionSourceAssetId = unique[0].sourceAssetId
  const service = new OneClickAssetPriceService({
    mappings,
    now: () => now,
    cache: { get: async () => null, put: async () => {} },
    fetch: async () =>
      Response.json(
        unique.map((mapping, index) =>
          token(
            mapping,
            now,
            mapping.sourceAssetId === highPrecisionSourceAssetId
              ? 0.00022792420856958625
              : 10 + index
          )
        )
      )
  })

  const result = await service.refresh()
  expect(result.status).toBe('ready')
  expect(result.missingAssetIds).toEqual([])
  expect(
    result.quotes
      .filter(quote =>
        mappings
          .filter(mapping => mapping.sourceAssetId === highPrecisionSourceAssetId)
          .some(mapping => mapping.assetId === quote.assetId)
      )
      .map(quote => quote.priceUsd)
  ).toEqual(
    mappings
      .filter(mapping => mapping.sourceAssetId === highPrecisionSourceAssetId)
      .map(() => '0.000227924208569586')
  )
})

test('does not rebind fetch implementations to service option objects', async () => {
  const now = Date.parse('2026-08-09T10:00:00.000Z')
  const priceMapping = createMappings().mappings[0]
  const marketMapping = createMarketMappings().mappings[0]
  function priceFetch() {
    expect(this).toBeUndefined()
    return Promise.resolve(new Response(JSON.stringify([token(priceMapping, now, 50)])))
  }
  function marketFetch() {
    expect(this).toBeUndefined()
    return Promise.resolve(new Response(JSON.stringify({ pairs: [dexPair(marketMapping.pool)] })))
  }

  const prices = await new OneClickAssetPriceService({
    mappings: [priceMapping],
    now: () => now,
    cache: { get: async () => null, put: async () => {} },
    fetch: priceFetch
  }).refresh()
  const market = await new DexScreenerMarketChangeService({
    mappings: [marketMapping],
    now: () => now,
    cache: { get: async () => null, put: async () => {} },
    fetch: marketFetch
  }).refresh()

  expect(prices.quotes).toHaveLength(1)
  expect(market.quotes).toHaveLength(1)
})

test('rejects unexpected fields on a mapped quote and falls back without exposing untrusted data', async () => {
  const { mappings } = createMappings()
  const now = Date.parse('2026-08-09T10:00:00.000Z')
  const service = new OneClickAssetPriceService({
    mappings,
    now: () => now,
    cache: { get: async () => null, put: async () => {} },
    fetch: async () =>
      new Response(
        JSON.stringify([
          token(mappings[0], now, 10, { unexpectedRemoteField: 'must not cross boundary' })
        ])
      )
  })
  await expect(service.refresh()).resolves.toMatchObject({ status: 'error', quotes: [] })
})

test('prices a migrated contract from its current bridge while preserving exact protocol mappings', async () => {
  const now = Date.parse('2026-11-12T03:00:00.000Z')
  const contract = '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
  const assetId = `eip155:56/erc20:${contract}`
  const oldToken = {
    assetId: 'nep245:v2_1.omni.hot.tg:56_2w93GqMcEmQFDru84j3HZZWt557r',
    blockchain: 'bsc',
    contractAddress: contract,
    decimals: 18,
    symbol: 'USDC(DEPRECATED)',
    price: 0.99,
    priceUpdatedAt: new Date(now).toISOString()
  }
  const currentToken = {
    ...oldToken,
    assetId: `nep141:bnb-${contract}.omdep.near`,
    symbol: 'USDC',
    price: 0.999501
  }
  const contractMapping = {
    assetId,
    marketAssetId: 'usd-coin',
    sourceBlockchain: 'bsc',
    sourceContractAddress: contract,
    sourceDecimals: 18
  }
  const refresh = (tokens, mapping = contractMapping) =>
    new OneClickAssetPriceService({
      mappings: [mapping],
      now: () => now,
      cache: { get: async () => null, put: async () => {} },
      fetch: async () => Response.json(tokens)
    }).refresh()

  for (const tokens of [
    [oldToken, currentToken],
    [currentToken, oldToken]
  ]) {
    expect(await refresh(tokens)).toMatchObject({
      status: 'ready',
      quotes: [{ assetId, priceUsd: '0.999501' }],
      missingAssetIds: []
    })
  }
  expect(
    await refresh([oldToken, currentToken], {
      assetId,
      marketAssetId: 'usd-coin',
      sourceAssetId: oldToken.assetId
    })
  ).toMatchObject({ quotes: [{ assetId, priceUsd: '0.99' }] })

  for (const candidate of [
    { ...currentToken, decimals: 6 },
    { ...currentToken, unexpectedRemoteField: true }
  ]) {
    expect(await refresh([oldToken, candidate])).toMatchObject({ status: 'error', quotes: [] })
  }
  expect(
    await refresh([currentToken, { ...currentToken, assetId: 'nep141:ambiguous.near' }])
  ).toMatchObject({ status: 'error', quotes: [] })
})

test('caches validated DEX changes, deduplicates shared pools, and expires failed refreshes', async () => {
  const { mappings } = createMarketMappings()
  let now = Date.parse('2026-08-15T01:00:00.000Z')
  let stored = null
  let offline = false
  let fetchCount = 0
  const poolByAddress = new Map(
    mappings.map(mapping => [mapping.pool.pairAddress.toLowerCase(), mapping.pool])
  )
  const service = new DexScreenerMarketChangeService({
    mappings,
    now: () => now,
    cache: {
      get: async () => stored,
      put: async value => {
        stored = value
      }
    },
    fetch: async url => {
      fetchCount += 1
      if (offline) throw new Error('offline')
      const pairAddress = decodeURIComponent(new URL(url).pathname.split('/').at(-1)).toLowerCase()
      const pool = poolByAddress.get(pairAddress)
      if (!pool) return new Response('', { status: 404 })
      return new Response(JSON.stringify({ pairs: [dexPair(pool)] }))
    }
  })

  await expect(service.readCached()).resolves.toMatchObject({ quotes: [] })
  const fresh = await service.refresh()
  expect(fresh.quotes).toHaveLength(7)
  expect(fresh.quotes.every(quote => quote.percent24h === '2.5')).toBe(true)
  expect(fetchCount).toBe(5)
  expect(stored.quotes).toHaveLength(5)

  await service.refresh()
  expect(fetchCount).toBe(5)

  offline = true
  now += 31 * 60 * 1000
  const stale = await service.refresh()
  expect(stale.quotes).toHaveLength(7)
  expect(stale.quotes.every(quote => quote.freshness === 'stale')).toBe(true)

  now += 90 * 60 * 1000
  const expired = await service.refresh()
  expect(expired.quotes).toEqual([])
  expect(expired.missingAssetIds).toEqual(mappings.map(mapping => mapping.assetId))
})

test('rejects a spoofed trusted-pair identity and removes changes below liquidity requirements', async () => {
  const { mappings } = createMarketMappings()
  const now = Date.parse('2026-08-15T01:00:00.000Z')
  const service = new DexScreenerMarketChangeService({
    mappings,
    now: () => now,
    cache: { get: async () => null, put: async () => {} },
    fetch: async url => {
      const pairAddress = decodeURIComponent(new URL(url).pathname.split('/').at(-1)).toLowerCase()
      const mapping = mappings.find(item => item.pool.pairAddress.toLowerCase() === pairAddress)
      if (!mapping) return new Response('', { status: 404 })
      if (mapping.pool.chainId === 'ethereum') {
        return new Response(
          JSON.stringify({
            pairs: [
              dexPair(mapping.pool, {
                liquidityUsd: mapping.pool.minimumLiquidityUsd - 1
              })
            ]
          })
        )
      }
      if (mapping.pool.chainId === 'base') {
        const spoofed = dexPair(mapping.pool)
        spoofed.baseToken.address = '0x0000000000000000000000000000000000000001'
        return new Response(JSON.stringify({ pairs: [spoofed] }))
      }
      return new Response(JSON.stringify({ pairs: [dexPair(mapping.pool)] }))
    }
  })

  const result = await service.refresh()
  const rejectedPools = new Set(['ethereum', 'base'])
  expect(
    result.quotes.some(quote =>
      rejectedPools.has(mappings.find(m => m.assetId === quote.assetId).pool.chainId)
    )
  ).toBe(false)
  expect(result.quotes).toHaveLength(3)
})

test('prefers a fresh trusted DEX price, falls back to 1Click on divergence, and keeps exact sources', () => {
  const { mappings } = createMappings()
  const prices = parseAssetPriceReadModel({
    source: 'wallet-market-data',
    status: 'ready',
    fetchedAt: 1,
    quotes: [
      {
        assetId: mappings[0].assetId,
        source: 'near-intents-1click',
        priceUsd: '100',
        sourceUpdatedAt: 1,
        fetchedAt: 1,
        freshness: 'fresh'
      }
    ],
    missingAssetIds: []
  })
  const market = {
    fetchedAt: 2,
    quotes: [
      {
        assetId: mappings[0].assetId,
        marketAssetId: mappings[0].marketAssetId,
        percent24h: '-1.25',
        observedPriceUsd: '105',
        fetchedAt: 2,
        freshness: 'fresh'
      }
    ],
    missingAssetIds: []
  }
  const accepted = mergeAssetMarketChanges(prices, market)
  expect(accepted.quotes[0]).toMatchObject({
    source: 'dex-screener',
    priceUsd: '105',
    marketChange: {
      source: 'dex-screener',
      percent24h: '-1.25',
      fetchedAt: 2,
      freshness: 'fresh'
    }
  })
  expect(parseAssetPriceReadModel(structuredClone(accepted))).toEqual(accepted)

  const rejected = mergeAssetMarketChanges(prices, {
    ...market,
    quotes: [{ ...market.quotes[0], observedPriceUsd: '105.01' }]
  })
  expect(rejected.quotes[0]).toMatchObject({
    source: 'near-intents-1click',
    priceUsd: '100'
  })
  expect(rejected.quotes[0].marketChange).toBeUndefined()
})

test('uses a fresh trusted DEX price when 1Click is missing and rejects stale DEX-only prices', () => {
  const { mappings } = createMappings()
  const assetId = mappings[0].assetId
  const missingPrices = parseAssetPriceReadModel({
    source: 'wallet-market-data',
    status: 'error',
    fetchedAt: 1,
    quotes: [],
    missingAssetIds: []
  })
  const market = {
    fetchedAt: 2,
    quotes: [
      {
        assetId,
        marketAssetId: mappings[0].marketAssetId,
        percent24h: '3.5',
        observedPriceUsd: '42',
        fetchedAt: 2,
        freshness: 'fresh'
      }
    ],
    missingAssetIds: []
  }

  expect(mergeAssetMarketChanges(missingPrices, market)).toMatchObject({
    status: 'ready',
    quotes: [{ assetId, source: 'dex-screener', priceUsd: '42' }],
    missingAssetIds: []
  })
  expect(
    mergeAssetMarketChanges(missingPrices, {
      ...market,
      quotes: [{ ...market.quotes[0], freshness: 'stale' }]
    })
  ).toMatchObject({ status: 'error', quotes: [], missingAssetIds: [assetId] })
})

test('portfolio fiat summary excludes non-zero assets with missing prices', () => {
  const { assets, mappings } = createMappings()
  const [zec, eth] = assets.list()
  const portfolio = {
    assets: [
      {
        asset: zec.asset,
        metadata: zec.metadata,
        balance: {
          totalRaw: '200000000',
          spendableRaw: '200000000',
          availableRaw: '200000000',
          pendingRaw: '0'
        },
        chainAccountIds: [],
        freshness: 'fresh',
        updatedAt: 1
      },
      {
        asset: eth.asset,
        metadata: eth.metadata,
        balance: {
          totalRaw: '1000000000000000000',
          spendableRaw: '1000000000000000000',
          availableRaw: '1000000000000000000',
          pendingRaw: '0'
        },
        chainAccountIds: [],
        freshness: 'fresh',
        updatedAt: 1
      }
    ]
  }
  const prices = parseAssetPriceReadModel({
    source: 'wallet-market-data',
    status: 'partial',
    fetchedAt: 1,
    quotes: [
      {
        assetId: mappings[0].assetId,
        source: 'near-intents-1click',
        priceUsd: '50',
        sourceUpdatedAt: 1,
        fetchedAt: 1,
        freshness: 'fresh'
      }
    ],
    missingAssetIds: mappings.slice(1).map(item => item.assetId)
  })
  expect(summarizePortfolioFiat(portfolio, prices)).toEqual({
    totalUsd: '100',
    mainUsd: '100',
    privateUsd: '0',
    pricedAssetCount: 1,
    missingAssetCount: 1,
    staleAssetCount: 0
  })
  expect(hasRetryablePortfolioPriceGap(portfolio, prices)).toBe(true)

  const customAsset = {
    ...portfolio.assets[1],
    asset: {
      ...portfolio.assets[1].asset,
      id: 'eip155:1/erc20:0x1111111111111111111111111111111111111111',
      namespace: 'erc20',
      reference: '0x1111111111111111111111111111111111111111'
    },
    metadata: { name: 'Custom Token', symbol: 'CUSTOM', decimals: 18 }
  }
  expect(hasRetryablePortfolioPriceGap({ assets: [customAsset] }, prices)).toBe(false)
})

test('a build without EVM chains maps prices without touching them', () => {
  // The Zcash-only build gates the chain registry, as the background does at startup.
  const chains = createFeatureGatedChainRegistry(createInitialProductChainRegistry('mainnet'), [
    'chain.zcash'
  ])
  const assets = createAssetRegistry(
    chains,
    filterAssetDefinitionsForChains(getBundledInitialProductAssetDefinitions('mainnet'), chains)
  )
  const mappings = getAssetPriceSourceMappings('mainnet', assets)
  expect(mappings.length).toBeGreaterThan(0)
  expect(mappings.every(mapping => !mapping.assetId.startsWith('eip155:'))).toBe(true)
})
