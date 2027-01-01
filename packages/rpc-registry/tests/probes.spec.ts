import { expect, test } from '@playwright/test'
import { encodeVarint } from '../src/grpc-web'
import { probeAllTargets, probeTarget, type FetchFunction, type ProbeTimeouts } from '../src/probes'
import { CHECK_NAMES, DASH_GENESIS_HASHES, type RpcTarget } from '../src/types'

const TARGET: RpcTarget = {
  chainId: 'zcash-mainnet',
  chain: 'zcash',
  network: 'mainnet',
  probe: 'zcash-lightwalletd-grpc-web',
  id: 'test',
  label: 'Test RPC',
  url: 'https://rpc.example.com'
}

test('Dash Insight health checks verify genesis and tip, retry failures, and scope retries', async () => {
  const chainId = Object.keys(DASH_GENESIS_HASHES)[0]
  const target: RpcTarget = {
    ...TARGET,
    chainId,
    chain: 'dash',
    probe: 'dash-insight',
    url: 'https://dash.example/insight-api/'
  }
  const requests: string[] = []
  let genesisAttempts = 0
  const fetchFunction: FetchFunction = async input => {
    const url = String(input)
    requests.push(url)
    return new Response(
      JSON.stringify(
        url.includes('block-index')
          ? { blockHash: ++genesisAttempts === 1 ? 'wrong-chain' : DASH_GENESIS_HASHES[chainId] }
          : { info: { blocks: 2_000 } }
      ),
      { headers: { 'content-type': 'application/json' } }
    )
  }
  const results = await probeTarget(target, fetchFunction)
  expect(results).toMatchObject([
    { check: 'DashGenesis', outcome: 'success', attempts: 2 },
    { check: 'DashTip', outcome: 'success', observedHeight: 2_000 }
  ])
  expect(requests).toEqual([
    `${target.url}block-index/0`,
    `${target.url}block-index/0`,
    `${target.url}status?q=getInfo`
  ])
  requests.length = 0
  const retried = await probeTarget(target, fetchFunction, undefined, {
    only: [{ check: 'DashTip' }]
  })
  expect(retried).toMatchObject([{ check: 'DashTip', outcome: 'success' }])
  expect(requests).toEqual([`${target.url}status?q=getInfo`])
})

test('checks all wallet reads and only accepts an empty subtree stream for Ironwood', async () => {
  const requests: Array<{ url: string; body: Uint8Array }> = []
  const fetchFunction: FetchFunction = async (input, init) => {
    const url = String(input)
    requests.push({ url, body: Uint8Array.from(init?.body as Uint8Array) })

    return standardReadResponse(url) ?? subtreeResponse(init?.body)
  }

  const results = await probeTarget(TARGET, fetchFunction)

  expect(results.map(result => [result.check, result.outcome])).toEqual([
    ['GetLatestBlock', 'success'],
    ['GetBlockRange', 'success'],
    ['GetBlock', 'success'],
    ['GetTreeState', 'success'],
    ['GetTransaction', 'success'],
    ['GetTaddressTxids', 'success'],
    ['GetAddressUtxosStream', 'success'],
    ['GetMempoolStream', 'success'],
    ['GetLightdInfo', 'success'],
    ['GetAddressUtxos', 'success'],
    ['GetTaddressTransactions', 'success'],
    ['GetSubtreeRoots', 'success'],
    ['GetSubtreeRoots', 'success'],
    ['GetSubtreeRoots', 'success']
  ])
  expect(
    results.filter(result => result.pool).map(result => [result.pool, result.rootCount])
  ).toEqual([
    ['sapling', 4],
    ['orchard', 4],
    ['ironwood', 0]
  ])
  expect(results.every(result => result.observedHeight === 300)).toBe(true)
  expect(requests).toHaveLength(14)
  expect([...requests.find(request => request.url.endsWith('/GetMempoolStream'))!.body]).toEqual([
    0, 0, 0, 0, 0
  ])
  const bonsaiAddress = new TextEncoder().encode(
    'tu1jkjhp9mzx0r5t78qpljzgr3s20uyhzdhnthx9mq9xh872zk30fds4tne43ftp89ac3z5cw2yxllvq27pnv7q9kax'
  )
  const addressField = [0x0a, bonsaiAddress.length, ...bonsaiAddress]
  expect([
    ...requests.find(request => request.url.endsWith('/GetAddressUtxos'))!.body.slice(5)
  ]).toEqual([...addressField, 0x10, 0xac, 0x02, 0x18, 1])
  expect([
    ...requests.find(request => request.url.endsWith('/GetTaddressTransactions'))!.body.slice(5)
  ]).toEqual([...addressField, 0x12, 10, 0x0a, 3, 8, 0xac, 2, 0x12, 3, 8, 0xac, 2])
  expect([
    ...requests.find(request => request.url.endsWith('/GetTransaction'))!.body.slice(5)
  ]).toEqual([0x1a, 32, ...Array(32).fill(0x01)])
  expect(
    requests
      .filter(request => request.url.endsWith('/GetSubtreeRoots'))
      .map(request => [...request.body])
  ).toEqual([
    [0, 0, 0, 0, 2, 0x18, 4],
    [0, 0, 0, 0, 4, 0x10, 0x01, 0x18, 4],
    [0, 0, 0, 0, 4, 0x10, 0x02, 0x18, 4]
  ])
  expect([...requests.find(request => request.url.endsWith('/GetBlockRange'))!.body]).toEqual([
    0, 0, 0, 0, 10, 0x0a, 0x03, 0x08, 0xa2, 0x02, 0x12, 0x03, 0x08, 0xa2, 0x02
  ])
})

test('rechecks only failed reads, their prerequisites and the original subtree scope', async () => {
  const requests: string[] = []
  const results = await probeTarget(
    TARGET,
    async (input, init) => {
      const url = String(input)
      requests.push(url.split('/').at(-1)!)
      return standardReadResponse(url) ?? subtreeResponse(init?.body, 1)
    },
    undefined,
    {
      only: [
        { check: 'GetTransaction' },
        { check: 'GetAddressUtxos' },
        { check: 'GetSubtreeRoots', pool: 'orchard', fullHistory: true }
      ]
    }
  )
  expect(requests.sort()).toEqual([
    'GetAddressUtxos',
    'GetBlock',
    'GetLatestBlock',
    'GetLightdInfo',
    'GetSubtreeRoots',
    'GetSubtreeRoots',
    'GetSubtreeRoots',
    'GetTransaction'
  ])
  expect(results.find(result => result.pool)).toMatchObject({
    pool: 'orchard',
    fullHistory: true,
    outcome: 'failure'
  })
})

function probeTimeouts(ms: number): ProbeTimeouts {
  return Object.fromEntries(CHECK_NAMES.map(check => [check, ms])) as ProbeTimeouts
}

test('samples a split mempool transaction without waiting for the stream to end and distinguishes idle from broken streams', async () => {
  const sample = async (response: () => Response) => {
    const results = await probeTarget(
      TARGET,
      async (input, init) => {
        const url = String(input)
        if (url.endsWith('/GetMempoolStream')) return response()
        return standardReadResponse(url) ?? subtreeResponse(init?.body)
      },
      probeTimeouts(50)
    )
    return results.find(result => result.check === 'GetMempoolStream')
  }
  let cancelled = 0
  const openStream = (bytes: Uint8Array) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          if (bytes.length) {
            controller.enqueue(bytes.slice(0, 2))
            controller.enqueue(bytes.slice(2, -1))
            controller.enqueue(bytes.slice(-1))
          }
        },
        cancel() {
          cancelled++
        }
      }),
      { headers: { 'content-type': 'application/grpc-web+proto' } }
    )
  const tx = frame(0, Uint8Array.from([0x0a, 1, 0x05]))
  expect(await sample(() => openStream(tx))).toMatchObject({
    outcome: 'success',
    firstMessageMs: expect.any(Number)
  })
  expect(await sample(() => openStream(new Uint8Array()))).toMatchObject({ outcome: 'skipped' })
  expect(cancelled).toBe(2)
  let attempts = 0
  expect(
    await sample(() =>
      attempts++ ? openStream(new Uint8Array()) : new Response(null, { status: 503 })
    )
  ).toMatchObject({ outcome: 'failure', error: 'HTTP 503' })
  expect(await sample(() => grpcResponse(tx.slice(0, -1)))).toMatchObject({ outcome: 'failure' })
  expect(await sample(() => grpcResponse(dataAndTrailers([])))).toMatchObject({
    outcome: 'failure'
  })
  expect(await sample(() => grpcResponse(trailer('grpc-status: 12\r\n')))).toMatchObject({
    outcome: 'failure',
    error: 'gRPC status 12'
  })
})

test('classifies aborts as timeout and skips the dependent range probe', async () => {
  const fetchFunction: FetchFunction = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener(
        'abort',
        () => reject(new DOMException('Aborted', 'AbortError')),
        { once: true }
      )
    })

  const results = await probeTarget(TARGET, fetchFunction, probeTimeouts(5))

  expect(results[0]).toMatchObject({
    check: 'GetLatestBlock',
    outcome: 'failure',
    error: 'Timed out after 5ms'
  })
  expect(results[1]).toMatchObject({
    check: 'GetBlockRange',
    outcome: 'skipped'
  })
  expect(results.find(result => result.check === 'GetSubtreeRoots')).toMatchObject({
    check: 'GetSubtreeRoots',
    outcome: 'failure',
    error: 'Timed out after 5ms'
  })
})

test('separates an incomplete first root from a stalled download and releases both streams', async () => {
  let cancelled = 0
  const fetchFunction: FetchFunction = async (input, init) => {
    const response = standardReadResponse(String(input))
    if (response) return response
    const { protocol } = subtreeRequest(init?.body)
    if (protocol === 2) return subtreeResponse(init?.body)
    const root = subtreeRootFrame()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(root.slice(0, 2))
        controller.enqueue(root.slice(2, -1))
        if (protocol === 1) controller.enqueue(root.slice(-1))
      },
      cancel() {
        cancelled++
      }
    })
    return new Response(stream, { headers: { 'content-type': 'application/grpc-web+proto' } })
  }
  const results = await probeTarget(
    TARGET,
    fetchFunction,
    { ...probeTimeouts(100), subtreeFirstMessageMs: 20 },
    { fullHistory: true }
  )
  const [sapling, orchard, ironwood] = results.filter(result => result.pool)
  expect(sapling).toMatchObject({ outcome: 'failure', error: 'First message timed out after 20ms' })
  expect(sapling.firstMessageMs).toBeUndefined()
  expect(orchard).toMatchObject({
    outcome: 'failure',
    error: 'Timed out after 100ms',
    firstMessageMs: expect.any(Number)
  })
  expect(ironwood.firstMessageMs).toBeUndefined()
  expect(sapling.attempts).toBe(3)
  expect(orchard.attempts).toBe(3)
  expect(cancelled).toBe(sapling.attempts + orchard.attempts)
})

test('rejects an HTTP success that carries a non-zero gRPC status', async () => {
  const fetchFunction: FetchFunction = async input => {
    if (String(input).endsWith('/GetLatestBlock')) {
      return grpcResponse(trailer('grpc-status: 14\r\ngrpc-message: unavailable\r\n'))
    }
    return grpcResponse(trailersOnly())
  }

  const results = await probeTarget(TARGET, fetchFunction)
  expect(results[0]).toMatchObject({
    check: 'GetLatestBlock',
    outcome: 'failure',
    error: 'gRPC status 14: unavailable'
  })
  expect(results[1].outcome).toBe('skipped')
})

test('preserves HTTP and incomplete-stream failures when a healthy retry succeeds', async () => {
  let subtreeCalls = 0
  const fetchFunction: FetchFunction = async (input, init) => {
    const url = String(input)
    const response = standardReadResponse(url)
    if (response) return response
    if (subtreeRequest(init?.body).protocol !== 0) return subtreeResponse(init?.body)
    subtreeCalls += 1
    if (subtreeCalls === 1) return new Response('unavailable', { status: 503 })
    if (subtreeCalls === 2) return subtreeResponse(init?.body, 3)
    return subtreeResponse(init?.body)
  }

  const results = await probeTarget(TARGET, fetchFunction)
  const subtree = results.find(result => result.check === 'GetSubtreeRoots')

  expect(subtree).toMatchObject({
    outcome: 'success',
    attempts: 3,
    attemptDetails: [
      { outcome: 'failure', error: 'HTTP 503' },
      {
        outcome: 'failure',
        error: 'Expected 4 sapling subtree roots, received 3',
        firstMessageMs: expect.any(Number)
      },
      { outcome: 'success', firstMessageMs: expect.any(Number) }
    ]
  })
  expect(subtreeCalls).toBe(3)
})

test('bounds concurrent targets and checks every endpoint in a single round', async () => {
  let subtreeInFlight = 0
  let maxSubtreeInFlight = 0
  const inFlightByEndpoint = new Set<string>()
  const fetchFunction: FetchFunction = async (input, init) => {
    const url = String(input)
    const response = standardReadResponse(url)
    if (response) return response

    subtreeInFlight += 1
    const origin = new URL(url).origin
    expect(inFlightByEndpoint.has(origin)).toBe(false)
    inFlightByEndpoint.add(origin)
    maxSubtreeInFlight = Math.max(maxSubtreeInFlight, subtreeInFlight)
    await new Promise(resolve => setTimeout(resolve, 5))
    subtreeInFlight -= 1
    inFlightByEndpoint.delete(origin)
    return subtreeResponse(init?.body)
  }

  const results = await probeAllTargets(
    Array.from({ length: 10 }, (_, index) => ({
      ...TARGET,
      id: `test-${index}`,
      url: `https://rpc-${index}.example.com`
    })),
    target => probeTarget(target, fetchFunction)
  )

  expect(maxSubtreeInFlight).toBe(4)
  expect(
    new Set(
      results.filter(result => result.check === 'GetLatestBlock').map(result => result.targetId)
    ).size
  ).toBe(10)
})

test('keeps retries scoped when chains reuse the same endpoint id', async () => {
  const secondChainTarget = {
    ...TARGET,
    chainId: 'zcash-testnet',
    network: 'testnet',
    url: 'https://testnet.example.com'
  }
  const subtreeCalls = new Map<string, number>()
  const fetchFunction: FetchFunction = async (input, init) => {
    const url = String(input)
    const response = standardReadResponse(url)
    if (response) return response

    if (subtreeRequest(init?.body).protocol !== 0) return subtreeResponse(init?.body)
    const origin = new URL(url).origin
    subtreeCalls.set(origin, (subtreeCalls.get(origin) ?? 0) + 1)
    return origin === TARGET.url
      ? new Response('unavailable', { status: 503 })
      : subtreeResponse(init?.body)
  }

  const results = await probeAllTargets([TARGET, secondChainTarget], target =>
    probeTarget(target, fetchFunction)
  )
  expect(
    results.some(result => result.network === 'testnet' && result.check === 'GetLightdInfo')
  ).toBe(false)

  expect(
    results.find(result => result.chainId === TARGET.chainId && result.pool === 'sapling')
  ).toMatchObject({ outcome: 'failure', attempts: 3, error: 'HTTP 503' })
  expect(
    results.find(
      result => result.chainId === secondChainTarget.chainId && result.pool === 'sapling'
    )
  ).toMatchObject({ outcome: 'success', attempts: 1 })
  expect(subtreeCalls.get(TARGET.url)).toBe(3)
  expect(subtreeCalls.get(secondChainTarget.url)).toBe(1)
})

test('distinguishes a partial mainnet history from the shorter expected testnet history', async () => {
  const fetchFunction: FetchFunction = async (input, init) => {
    const response = standardReadResponse(String(input))
    if (response) return response
    const { protocol, maxEntries } = subtreeRequest(init?.body)
    return subtreeResponse(init?.body, maxEntries === 0 ? (protocol === 1 ? 3 : 6) : undefined)
  }
  const mainnet = await probeTarget(TARGET, fetchFunction, undefined, { fullHistory: true })
  const testnet = await probeTarget(
    { ...TARGET, network: 'testnet', url: 'https://testnet.example.com' },
    fetchFunction,
    undefined,
    {
      fullHistory: true
    }
  )
  expect(mainnet.find(result => result.pool === 'orchard')).toMatchObject({
    outcome: 'failure',
    rootCount: 3,
    fullHistory: true
  })
  expect(testnet.find(result => result.pool === 'orchard')).toMatchObject({
    outcome: 'success',
    rootCount: 3,
    fullHistory: true
  })
})

test('distinguishes a broken wallet read from valid empty address streams', async () => {
  const results = await probeTarget(TARGET, async (input, init) => {
    const url = String(input)
    if (url.endsWith('/GetTransaction')) return grpcResponse(trailersOnly())
    if (url.endsWith('/GetTreeState')) return standardReadResponse(url, 301)!
    if (url.endsWith('/GetAddressUtxos')) return grpcResponse(dataAndTrailers([0x0a, 0]))
    if (url.endsWith('/GetTaddressTransactions')) return grpcResponse(dataAndTrailers([]))
    if (url.endsWith('/GetAddressUtxosStream')) {
      return new Response(null, {
        headers: { 'content-type': 'application/grpc-web+proto', 'grpc-status': '14' }
      })
    }
    return standardReadResponse(url) ?? subtreeResponse(init?.body)
  })

  expect(results.find(result => result.check === 'GetLatestBlock')?.outcome).toBe('success')
  expect(results.find(result => result.check === 'GetTransaction')?.outcome).toBe('failure')
  expect(results.find(result => result.check === 'GetTreeState')?.outcome).toBe('failure')
  expect(results.find(result => result.check === 'GetTaddressTxids')?.outcome).toBe('success')
  expect(results.find(result => result.check === 'GetAddressUtxos')?.outcome).toBe('failure')
  expect(results.find(result => result.check === 'GetTaddressTransactions')?.outcome).toBe(
    'failure'
  )
  expect(results.find(result => result.check === 'GetAddressUtxosStream')).toMatchObject({
    outcome: 'failure',
    error: 'gRPC status 14'
  })
})

test('reports missing PQ support without blaming the dependent address queries', async () => {
  const results = await probeTarget(TARGET, async (input, init) => {
    const url = String(input)
    if (url.endsWith('/GetLightdInfo')) {
      return grpcResponse(dataAndTrailers([0x22, 4, ...new TextEncoder().encode('main'), 0x38, 1]))
    }
    return standardReadResponse(url) ?? subtreeResponse(init?.body)
  })
  expect(results.find(result => result.check === 'GetLightdInfo')).toMatchObject({
    outcome: 'failure',
    error: 'Bonsai support not advertised'
  })
  expect(
    results.filter(result => result.outcome === 'skipped').map(result => result.check)
  ).toEqual(['GetAddressUtxos', 'GetTaddressTransactions'])
})

test('keeps a valid latest block response successful even when it lags behind peers', async () => {
  const targets = [
    TARGET,
    { ...TARGET, id: 'peer1', url: 'https://peer1.example.com' },
    { ...TARGET, id: 'peer2', url: 'https://peer2.example.com' },
    {
      ...TARGET,
      id: 'testnet',
      chainId: 'zcash-testnet',
      network: 'testnet',
      url: 'https://testnet.example.com'
    }
  ]
  const checkTips = async () =>
    (
      await probeAllTargets(targets, target =>
        probeTarget(target, async (input, init) => {
          const url = new URL(String(input))
          const heights: Record<string, number> = {
            'rpc.example.com': 300,
            'peer1.example.com': 1000,
            'peer2.example.com': 1001,
            'testnet.example.com': 2000
          }
          return (
            standardReadResponse(url.href, heights[url.hostname]) ?? subtreeResponse(init?.body)
          )
        })
      )
    ).filter(result => result.check === 'GetLatestBlock')

  const results = await checkTips()
  expect(results.map(result => result.outcome)).toEqual([
    'success',
    'success',
    'success',
    'success'
  ])
  expect(results[0]).toMatchObject({ targetId: TARGET.id, observedHeight: 300 })
  expect(results[0].error).toBeUndefined()
})

function standardReadResponse(url: string, tip = 300): Response | undefined {
  const blockHeight = encodeVarint(tip - 10)
  const txid = Array(32).fill(0x01)
  const network = new TextEncoder().encode(url.includes('testnet') ? 'test' : 'main')
  const method = url.split('/').at(-1)
  switch (method) {
    case 'GetLightdInfo':
      return grpcResponse(
        dataAndTrailers([0x22, 4, ...network, 0x38, ...encodeVarint(tip), 0x98, 1, 1])
      )
    case 'GetAddressUtxos':
      return grpcResponse(dataAndTrailers([]))
    case 'GetMempoolStream':
    case 'GetTaddressTransactions':
      return grpcResponse(trailersOnly())
    case 'GetLatestBlock':
      return grpcResponse(dataAndTrailers([0x08, ...encodeVarint(tip)]))
    case 'GetBlockRange':
    case 'GetBlock':
      return grpcResponse(dataAndTrailers([0x10, ...blockHeight, 0x3a, 34, 0x12, 32, ...txid]))
    case 'GetTreeState':
      return grpcResponse(
        dataAndTrailers([
          0x0a,
          4,
          ...network,
          0x10,
          ...blockHeight,
          0x1a,
          64,
          ...Array(64).fill(0x61),
          0x2a,
          2,
          0x30,
          0x30
        ])
      )
    case 'GetTransaction':
      return grpcResponse(dataAndTrailers([0x0a, 1, 0x05, 0x10, ...blockHeight]))
    case 'GetTaddressTxids':
      return new Response(null, {
        headers: { 'content-type': 'application/grpc-web+proto', 'grpc-status': '0' }
      })
    case 'GetAddressUtxosStream':
      return grpcResponse(trailersOnly())
  }
}

function subtreeRequest(body: RequestInit['body']): { protocol: number; maxEntries: number } {
  if (!(body instanceof Uint8Array)) throw new Error('Expected a binary subtree request')
  const fields = new Map<number, number>()
  for (let index = 5; index < body.length; index += 2) {
    fields.set(body[index], body[index + 1])
  }
  return { protocol: fields.get(0x10) ?? 0, maxEntries: fields.get(0x18) ?? 0 }
}

function subtreeResponse(body: RequestInit['body'], rootCount?: number): Response {
  const { protocol, maxEntries } = subtreeRequest(body)
  const count = rootCount ?? (protocol === 2 ? 0 : maxEntries)
  return grpcResponse(concat(...Array(count).fill(subtreeRootFrame()), trailersOnly()))
}

function subtreeRootFrame(): Uint8Array {
  return frame(
    0,
    Uint8Array.from([0x12, 32, ...Array(32).fill(1), 0x1a, 32, ...Array(32).fill(2), 0x20, 0x64])
  )
}

function grpcResponse(body: Uint8Array): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/grpc-web+proto' }
  })
}

function dataAndTrailers(payload: number[]): Uint8Array {
  return concat(frame(0x00, Uint8Array.from(payload)), trailersOnly())
}

function trailersOnly(): Uint8Array {
  return trailer('grpc-status: 0\r\n')
}

function trailer(value: string): Uint8Array {
  return frame(0x80, new TextEncoder().encode(value))
}

function frame(flags: number, payload: Uint8Array): Uint8Array {
  const result = new Uint8Array(5 + payload.length)
  result[0] = flags
  new DataView(result.buffer).setUint32(1, payload.length)
  result.set(payload, 5)
  return result
}

function concat(...values: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(values.reduce((total, value) => total + value.length, 0))
  let offset = 0
  for (const value of values) {
    result.set(value, offset)
    offset += value.length
  }
  return result
}
