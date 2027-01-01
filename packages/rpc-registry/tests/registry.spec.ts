import { expect, test } from '@playwright/test'
import { handleRegistryRequest } from '../src/api'
import { advanceMonitorState, createEmptySnapshot, markNotificationSent } from '../src/alert-state'
import {
  publishRpcRegistry,
  reconcileStoredAvailability,
  updateEndpointQuarantine,
  type EndpointQuarantine
} from '../src/endpoint-availability'
import { getMonitorTargets, RPC_REGISTRY, ZCASH_RPC_REGISTRY } from '../src/registry'
import { getRpcTargets, probeTarget } from '../src/probes'
import { formatSlackNotification } from '../src/slack'
import { serveStatusPage } from '../src/status-page'
import { resultKey, type ProbeResult } from '../src/types'
import { ZERO_INDEXER_REGISTRY } from '../src/zero-indexer-registry'

const loadEmptyStatus = async () => ({ snapshot: createEmptySnapshot(), quarantine: {} })

function expectPublicRegistry(actual: unknown, configured: typeof RPC_REGISTRY) {
  expect(actual).toEqual({
    ...configured,
    chains: configured.chains.map(chain => ({
      ...chain,
      endpoints: chain.endpoints.map(({ id, label, url }) => ({ id, label, url }))
    }))
  })
}

test('alerts on a private origin without exposing it or changing the public pool', async () => {
  const origin = { label: 'Internal', url: 'https://hidden.example.com' }
  const targets = getRpcTargets(JSON.stringify(origin))
  const target = targets.find(item => item.url === origin.url)!
  const results = await probeTarget(
    target,
    async () => {
      throw new Error(`gRPC status 14: upstream ${origin.url}`)
    },
    undefined,
    { only: [{ check: 'GetLatestBlock' }] }
  )
  const { snapshot, notifications } = advanceMonitorState(
    createEmptySnapshot(),
    results,
    1,
    targets
  )
  expect(notifications).toMatchObject([{ kind: 'opened', level: 'WARN', failed: 1, total: 1 }])
  const alert = formatSlackNotification(notifications[0], 1)
  expect(alert.text).toContain('Internal: GetLatestBlock (gRPC status 14)')
  expect(JSON.stringify({ results, snapshot, alert })).not.toContain('hidden.example.com')
  const load = async () => ({ snapshot, quarantine: {} })
  const page = await serveStatusPage(load)
  expect(await page.text()).toEqual(await (await serveStatusPage(loadEmptyStatus)).text())
  const response = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/v1/rpc-endpoints?scope=multichain'),
    load
  )
  expectPublicRegistry(await response.json(), RPC_REGISTRY)
  const sent = markNotificationSent(snapshot, notifications[0], 1)
  const healthy = [{ ...results[0], outcome: 'success' as const, attempts: 1, elapsedMs: 100 }]
  const once = advanceMonitorState(sent, healthy, 2, targets)
  expect(once.notifications).toEqual([])
  expect(advanceMonitorState(once.snapshot, healthy, 3, targets).notifications).toMatchObject([
    { kind: 'recovery', failed: 0 }
  ])
})

test('keeps the sole Dash Insight endpoint listed while reporting its failed health check', async () => {
  const dash = RPC_REGISTRY.chains.find(chain => chain.probe === 'dash-insight')!
  const target = getMonitorTargets().find(item => item.chainId === dash.id)!
  const failure: ProbeResult = {
    chainId: dash.id,
    chain: dash.chain,
    network: dash.network,
    targetId: target.id,
    targetLabel: target.label,
    check: 'DashGenesis',
    outcome: 'failure',
    attempts: 3,
    elapsedMs: 20,
    error: 'Dash Insight genesis hash does not match'
  }
  let snapshot = createEmptySnapshot()
  for (const time of [0, 120_000, 240_000, 360_000, 480_000]) {
    snapshot = advanceMonitorState(snapshot, [failure], time).snapshot
  }
  const { quarantine } = updateEndpointQuarantine(RPC_REGISTRY, {}, snapshot, [failure])
  expect(quarantine).toEqual({})
  expect(
    publishRpcRegistry(RPC_REGISTRY, { snapshot, quarantine }).chains.find(
      chain => chain.id === dash.id
    )?.endpoints
  ).toEqual(dash.endpoints)
  expect(await (await serveStatusPage(async () => ({ snapshot, quarantine }))).text()).toContain(
    'DashGenesis'
  )
})

test('serves broadcast nodes separately from sync RPC monitoring', async () => {
  const response = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/v1/zero-indexer-endpoints'),
    loadEmptyStatus
  )
  expect(response.status).toBe(200)
  await expect(response.json()).resolves.toEqual(ZERO_INDEXER_REGISTRY)
  expect(Date.parse(ZERO_INDEXER_REGISTRY.updatedAt)).toBeGreaterThan(0)
  for (const endpoints of Object.values(ZERO_INDEXER_REGISTRY.networks)) {
    expect(endpoints.length).toBeGreaterThan(0)
    expect(new Set(endpoints.map(endpoint => endpoint.id)).size).toBe(endpoints.length)
    expect(new Set(endpoints.map(endpoint => endpoint.url)).size).toBe(endpoints.length)
    for (const endpoint of endpoints) expect(new URL(endpoint.url).protocol).toBe('https:')
  }
  const targets = getMonitorTargets()
  expect(new Set(targets.map(target => target.chainId))).toEqual(
    new Set([
      'zcash-mainnet',
      'zcash-testnet',
      ...RPC_REGISTRY.chains.filter(chain => chain.probe === 'dash-insight').map(chain => chain.id)
    ])
  )
  const monitoredUrls = new Set(targets.map(endpoint => endpoint.url))
  for (const endpoint of [
    ...ZERO_INDEXER_REGISTRY.networks.mainnet,
    ...ZERO_INDEXER_REGISTRY.networks.testnet
  ]) {
    expect(monitoredUrls.has(endpoint.url)).toBe(false)
  }
})

test('preserves the V1 response and publishes the multi-chain registry on request', async () => {
  const legacy = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/v1/rpc-endpoints'),
    loadEmptyStatus
  )
  const response = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/v1/rpc-endpoints?scope=multichain'),
    loadEmptyStatus
  )

  expect(legacy.status).toBe(200)
  expectPublicRegistry(await legacy.json(), ZCASH_RPC_REGISTRY)
  expect(response.status).toBe(200)
  expect(response.headers.get('access-control-allow-origin')).toBe('*')
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('cloudflare-cdn-cache-control')).toBe('no-store')
  const published = (await response.json()) as typeof RPC_REGISTRY
  expectPublicRegistry(published, RPC_REGISTRY)
  expect(published.chains.filter(chain => chain.bonsaiEnabled).map(chain => chain.id)).toEqual([
    'zcash-mainnet'
  ])

  const zcash = published.chains.find(chain => chain.id === 'zcash-mainnet')
  expect(zcash?.endpoints[0].id).toBe('deltarpc-web-2')
  expect(zcash?.endpoints.at(-1)?.id).toBe('zec-rocks')
  expect(
    RPC_REGISTRY.chains.find(chain => chain.id === 'eip155:1')?.endpoints.length
  ).toBeGreaterThan(1)
  expect(
    RPC_REGISTRY.chains.find(chain => chain.id === 'eip155:9745')?.endpoints.length
  ).toBeGreaterThan(1)
  expect(
    RPC_REGISTRY.chains.find(chain => chain.id === 'near:testnet')?.endpoints.length
  ).toBeGreaterThan(1)
})

test('delists repeated full-stream failures and relists after that same check recovers', async () => {
  const endpoint = ZCASH_RPC_REGISTRY.chains[0].endpoints.find(
    endpoint => endpoint.id === 'deltarpc-web'
  )!
  const healthy: ProbeResult = {
    chainId: 'zcash-mainnet',
    chain: 'zcash',
    network: 'mainnet',
    targetId: endpoint.id,
    targetLabel: endpoint.label,
    check: 'GetSubtreeRoots',
    pool: 'sapling',
    outcome: 'success',
    attempts: 1,
    elapsedMs: 100
  }
  const history = { ...healthy, fullHistory: true }
  const failed = { ...history, outcome: 'failure', attempts: 3 } as const
  let snapshot = createEmptySnapshot()
  let quarantine: EndpointQuarantine = {}
  let time = 0
  const record = (result: ProbeResult) => {
    snapshot = advanceMonitorState(snapshot, [result], ++time * 120_000).snapshot
    const transition = updateEndpointQuarantine(RPC_REGISTRY, quarantine, snapshot, [result])
    quarantine = transition.quarantine
    return transition.changes.map(change => change.action)
  }
  const publishedIds = async (query = '') => {
    const response = await handleRegistryRequest(
      new Request(`https://rpc.zknoir.com/v1/rpc-endpoints${query}`),
      async () => ({ snapshot, quarantine })
    )
    const registry = (await response.json()) as typeof RPC_REGISTRY
    return registry.chains
      .find(chain => chain.id === healthy.chainId)
      ?.endpoints.map(endpoint => endpoint.id)
  }

  expect(record({ ...history, attempts: 2 })).toEqual([])
  expect(record(failed)).toEqual([])
  expect(record(failed)).toEqual([])
  expect(record(failed)).toEqual([])
  expect(record(failed)).toEqual([])
  expect(record(failed)).toEqual([])
  expect(record(failed)).toEqual(['delisted'])
  expect(await publishedIds()).not.toContain(endpoint.id)
  expect(await publishedIds('?scope=multichain')).not.toContain(endpoint.id)
  expect(getMonitorTargets().some(target => target.id === endpoint.id)).toBe(true)

  expect(record(healthy)).toEqual([])
  expect(record(healthy)).toEqual([])
  expect(record(history)).toEqual([])
  expect(await publishedIds()).not.toContain(endpoint.id)
  expect(record(history)).toEqual(['relisted'])
  expect(await publishedIds()).toEqual(
    ZCASH_RPC_REGISTRY.chains[0].endpoints.map(endpoint => endpoint.id)
  )
})

test('keeps ordinary RPC ordering and availability during sustained Bonsai and mempool failures', () => {
  const mainnet = ZCASH_RPC_REGISTRY.chains[0]
  const endpoint = mainnet.endpoints.find(entry => !entry.fallback)!
  const failure: ProbeResult = {
    chainId: mainnet.id,
    chain: mainnet.chain,
    network: mainnet.network,
    targetId: endpoint.id,
    targetLabel: endpoint.label,
    check: 'GetAddressUtxos',
    outcome: 'failure',
    attempts: 3,
    elapsedMs: 100,
    error: 'gRPC status 14'
  }
  const failures: ProbeResult[] = [failure, { ...failure, check: 'GetMempoolStream' }]
  let snapshot = createEmptySnapshot()
  for (const round of [1, 2, 3]) {
    const next = advanceMonitorState(snapshot, failures, round * 300_000)
    expect(next.notifications).toMatchObject([
      {
        kind: round === 1 ? 'opened' : 'reminder',
        failed: 1,
        counts: { rpc: 0, bonsai: 1, mempool: 1 }
      }
    ])
    snapshot = markNotificationSent(next.snapshot, next.notifications[0], round * 300_000)
  }
  const { quarantine } = updateEndpointQuarantine(RPC_REGISTRY, {}, snapshot, failures)
  expect(quarantine).toEqual({})
  expectPublicRegistry(publishRpcRegistry(RPC_REGISTRY, { snapshot, quarantine }), RPC_REGISTRY)
})

test('keeps the primary and backup listed and moves unavailable endpoints behind healthy ones', async () => {
  const mainnet = ZCASH_RPC_REGISTRY.chains[0]
  const defaults = mainnet.endpoints.filter(endpoint => endpoint.fallback)
  const otherEndpoints = mainnet.endpoints.filter(endpoint => !endpoint.fallback)
  const results = defaults.map(
    (endpoint): ProbeResult => ({
      chainId: mainnet.id,
      chain: mainnet.chain,
      network: mainnet.network,
      targetId: endpoint.id,
      targetLabel: endpoint.label,
      check: 'GetLatestBlock',
      outcome: 'failure',
      attempts: 3,
      elapsedMs: 100,
      error: 'gRPC status 14'
    })
  )
  let snapshot = advanceMonitorState(createEmptySnapshot(), results, 1).snapshot
  const delta = defaults[0]
  const oldQuarantine = {
    [`${mainnet.id}:${delta.id}`]: { url: delta.url, blockedChecks: [], cleanRounds: 0 }
  }
  const request = new Request('https://rpc.zknoir.com/v1/rpc-endpoints')
  const loadStatus = async () => ({ snapshot, quarantine: oldQuarantine })
  const published = async () => {
    const response = await handleRegistryRequest(request, loadStatus)
    const registry = (await response.json()) as typeof RPC_REGISTRY
    return registry.chains[0].endpoints.map(endpoint => endpoint.id)
  }

  expect(await published()).toEqual([
    ...otherEndpoints.map(endpoint => endpoint.id),
    'deltarpc-web-2',
    'zec-rocks'
  ])
  const statusPage = await serveStatusPage(loadStatus)
  expect(statusPage.status).toBe(200)
  const html = await statusPage.text()
  const listedUrls = Array.from(
    html.matchAll(
      /<th scope="row" class="endpoint">([^<]+)<span class="subtle">mainnet<\/span><\/th>\s*<td><span class="badge \w+">\w+<\/span><span class="subtle">Listed<\/span>/g
    ),
    match => match[1]
  )
  expect(listedUrls).toEqual([
    ...RPC_REGISTRY.chains
      .filter(chain => chain.probe === 'dash-insight' && chain.network === 'mainnet')
      .flatMap(chain => chain.endpoints.map(endpoint => endpoint.url)),
    ...otherEndpoints.map(endpoint => endpoint.url),
    ...defaults.map(endpoint => endpoint.url)
  ])

  snapshot = advanceMonitorState(snapshot, results, 2).snapshot
  snapshot = advanceMonitorState(snapshot, results, 3).snapshot
  expect(updateEndpointQuarantine(RPC_REGISTRY, oldQuarantine, snapshot, results)).toEqual({
    quarantine: {},
    changes: []
  })

  const recovered = results.map(result => ({
    ...result,
    outcome: 'success' as const,
    attempts: 1,
    error: undefined,
    observedHeight: 1_358_644
  }))
  snapshot = advanceMonitorState(snapshot, [recovered[1]], 4).snapshot
  expect(await published()).toEqual([
    ...otherEndpoints.map(endpoint => endpoint.id),
    'zec-rocks',
    'deltarpc-web-2'
  ])
  snapshot = advanceMonitorState(snapshot, [recovered[0]], 5).snapshot
  expect(await published()).toEqual(mainnet.endpoints.map(endpoint => endpoint.id))
})

test('keeps only marked Zcash endpoints when every endpoint is blocked', () => {
  const registry: typeof RPC_REGISTRY = {
    ...RPC_REGISTRY,
    chains: RPC_REGISTRY.chains.map(chain =>
      chain.id === 'zcash-testnet'
        ? {
            ...chain,
            endpoints: [
              { id: 'first', label: 'First', url: 'https://first.example.com' },
              ...chain.endpoints
            ]
          }
        : chain
    )
  }
  const quarantine = Object.fromEntries(
    getMonitorTargets(registry).map(target => [
      `${target.chainId}:${target.id}`,
      { url: target.url, blockedChecks: [], cleanRounds: 0 }
    ])
  )
  const published = publishRpcRegistry(registry, { snapshot: createEmptySnapshot(), quarantine })
  const ids = (chainId: string) =>
    published.chains.find(chain => chain.id === chainId)?.endpoints.map(endpoint => endpoint.id)
  expect(ids('zcash-mainnet')).toEqual(['deltarpc-web-2', 'zec-rocks'])
  expect(ids('zcash-testnet')).toEqual(['deltarpc'])
})

test('clears saved height-only failures and preserves independent RPC outages', async () => {
  const results = [
    { targetId: 'deltarpc-web', targetLabel: 'DeltaRPC Singapore Proxy' },
    { targetId: 'deltarpc-web-1', targetLabel: 'DeltaRPC Singapore Proxy 1' }
  ].map(
    (target): ProbeResult => ({
      ...target,
      chainId: 'zcash-mainnet',
      chain: 'zcash',
      network: 'mainnet',
      check: 'GetLatestBlock',
      outcome: 'failure',
      error: 'Chain tip 1358644 is 2289595 blocks behind peer RPCs',
      observedHeight: 1_358_644,
      attempts: 1,
      elapsedMs: 250
    })
  )
  const subtreeFailure: ProbeResult = {
    ...results[1],
    check: 'GetSubtreeRoots',
    pool: 'sapling',
    fullHistory: true,
    error: 'Timed out after 20000ms'
  }
  const observations = [...results, subtreeFailure]
  let snapshot = createEmptySnapshot()
  let quarantine: EndpointQuarantine = {}
  for (const checkedAt of [0, 300_000, 600_000]) {
    snapshot = advanceMonitorState(snapshot, observations, checkedAt).snapshot
    quarantine = updateEndpointQuarantine(
      RPC_REGISTRY,
      quarantine,
      snapshot,
      observations
    ).quarantine
  }

  const status = reconcileStoredAvailability({ snapshot, quarantine })
  expect(status.snapshot.checks[resultKey(results[0])]).toMatchObject({
    lastHeight: 1_358_644,
    lastSuccessAt: 600_000,
    lastFailureAt: undefined,
    incidentOpen: false
  })
  expect(status.quarantine).not.toHaveProperty('zcash-mainnet:deltarpc-web')
  expect(status.quarantine['zcash-mainnet:deltarpc-web-1'].blockedChecks).toEqual([
    resultKey(subtreeFailure)
  ])
  const request = new Request('https://rpc.zknoir.com/v1/rpc-endpoints?scope=multichain')
  const response = await handleRegistryRequest(request, async () => status)
  const registry = (await response.json()) as typeof RPC_REGISTRY
  const managedIds = registry.chains[0].endpoints.map(endpoint => endpoint.id)
  expect(managedIds).toContain('deltarpc-web')
  expect(managedIds).not.toContain('deltarpc-web-1')
})

test('serves the configured lists without caching when quarantine state is unavailable', async () => {
  for (const [query, registry] of [
    ['', ZCASH_RPC_REGISTRY],
    ['?scope=multichain', RPC_REGISTRY]
  ] as const) {
    const response = await handleRegistryRequest(
      new Request(`https://rpc.zknoir.com/v1/rpc-endpoints${query}`),
      async () => {
        throw new Error('Storage unavailable')
      }
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('cloudflare-cdn-cache-control')).toBe('no-store')
    expectPublicRegistry(await response.json(), registry)
  }
})

test('rejects unknown routes and supports CORS preflight', async () => {
  const notFound = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/'),
    loadEmptyStatus
  )
  const preflight = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/v1/rpc-endpoints', { method: 'OPTIONS' }),
    loadEmptyStatus
  )

  expect(notFound.status).toBe(404)
  expect(preflight.status).toBe(204)
  expect(preflight.headers.get('access-control-allow-methods')).toBe('GET, OPTIONS')
})
