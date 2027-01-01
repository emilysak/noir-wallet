import {
  decodeBlockHeight,
  decodeBonsaiHeight,
  encodeBlockRequest,
  encodeBlockRangeRequest,
  encodeGrpcWebRequest,
  encodeSubtreeRootsRequest,
  encodeTransactionRequest,
  encodeTransparentRequest,
  firstDataFrameSize,
  GRPC_FRAME_HEADER_BYTES,
  parseGrpcWebResponse,
  validateAddressUtxo,
  validateCompactBlock,
  validateMempoolSample,
  validateRawTransaction,
  validateSubtreeRoot,
  validateTreeState
} from './grpc-web'
import {
  DASH_GENESIS_HASHES,
  PRIVATE_MAINNET,
  SUBTREE_POOLS,
  isBonsaiCheck,
  probeErrorReason,
  type CheckName,
  type ProbeCheck,
  type ProbeAttempt,
  type ProbeResult,
  type RpcTarget,
  type SubtreePool
} from './types'
import { getMonitorTargets } from './registry'

const SERVICE_PATH = '/cash.z.wallet.sdk.rpc.CompactTxStreamer/'
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const FAILURE_RETRY_COUNT = 2
const TARGET_CONCURRENCY = 4
const SUBTREE_SAMPLE_SIZE = 4
const MAINNET_HISTORY_FLOOR = { sapling: 1_000, orchard: 700 }

const CHECK_TIMEOUTS: Record<CheckName, number> = {
  DashGenesis: 8_000,
  DashTip: 8_000,
  GetLatestBlock: 8_000,
  GetBlockRange: 12_000,
  GetBlock: 8_000,
  GetTreeState: 12_000,
  GetTransaction: 12_000,
  GetTaddressTxids: 12_000,
  GetAddressUtxosStream: 12_000,
  GetMempoolStream: 10_000,
  GetLightdInfo: 10_000,
  GetAddressUtxos: 10_000,
  GetTaddressTransactions: 10_000,
  GetSubtreeRoots: 20_000
}

export type FetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

interface RpcResponse {
  dataFrames: Uint8Array[]
  idle?: boolean
  firstMessageMs?: number
}

export type ProbeTimeouts = Record<CheckName, number> & { subtreeFirstMessageMs?: number }

type RpcRequest = (
  method: CheckName,
  payload: Uint8Array,
  onFirstMessage?: (elapsedMs: number) => void
) => Promise<RpcResponse>

export function getRpcTargets(privateOrigin?: string): RpcTarget[] {
  const targets = getMonitorTargets().map(target => ({
    ...target,
    url:
      target.probe === 'dash-insight'
        ? validateDashInsightUrl(target.url, `${target.chainId}:${target.id}`)
        : validateRpcUrl(target.url, `${target.chainId}:${target.id}`)
  }))
  if (!privateOrigin) return targets
  try {
    const { label, url } = JSON.parse(privateOrigin)
    if (typeof label !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(label)) {
      throw new Error('Invalid private origin label')
    }
    targets.push({
      chainId: PRIVATE_MAINNET,
      chain: 'zcash',
      network: 'mainnet',
      probe: 'zcash-lightwalletd-grpc-web',
      id: 'origin',
      label,
      url: validateRpcUrl(url, 'PRIVATE_RPC_ORIGIN')
    })
  } catch {
    console.error(JSON.stringify({ event: 'invalid_private_rpc_origin' }))
  }
  return targets
}

export async function probeAllTargets(
  targets: RpcTarget[],
  probe: (target: RpcTarget) => Promise<ProbeResult[]>
): Promise<ProbeResult[]> {
  const results: ProbeResult[][] = []
  let nextIndex = 0
  await Promise.all(
    Array.from({ length: Math.min(TARGET_CONCURRENCY, targets.length) }, async () => {
      while (nextIndex < targets.length) {
        const index = nextIndex++
        results[index] = await probe(targets[index])
      }
    })
  )
  return results.flat()
}

export async function probeTarget(
  target: RpcTarget,
  fetchFunction: FetchFunction = fetch,
  timeouts: ProbeTimeouts = CHECK_TIMEOUTS,
  { fullHistory = false, only }: { fullHistory?: boolean; only?: ProbeCheck[] } = {}
): Promise<ProbeResult[]> {
  if (target.probe === 'dash-insight') {
    const needs = (check: CheckName) => !only || only.some(item => item.check === check)
    const check = (method: CheckName, path: string, validate: (value: unknown) => number | void) =>
      runWithRetries(() =>
        runCheck(target, method, async () => {
          const value = await requestDashInsight(target, path, timeouts[method], fetchFunction)
          return validate(value)
        })
      )
    const results: ProbeResult[] = []
    if (needs('DashGenesis')) {
      results.push(
        await check('DashGenesis', 'block-index/0', value => {
          if (
            !DASH_GENESIS_HASHES[target.chainId] ||
            !value ||
            typeof value !== 'object' ||
            (value as { blockHash?: unknown }).blockHash !== DASH_GENESIS_HASHES[target.chainId]
          ) {
            throw new Error('Dash Insight genesis hash does not match')
          }
        })
      )
    }
    if (needs('DashTip')) {
      results.push(
        await check('DashTip', 'status?q=getInfo', value => {
          const info =
            value && typeof value === 'object' ? (value as { info?: unknown }).info : null
          const height =
            info && typeof info === 'object' ? (info as { blocks?: unknown }).blocks : null
          if (!Number.isSafeInteger(height) || (height as number) < 0) {
            throw new Error('Dash Insight tip height is invalid')
          }
          return height as number
        })
      )
    }
    return results
  }
  const selected = new Set(only?.map(item => item.check))
  const needs = (method: CheckName) => !only || selected.has(method)
  const needsTip =
    !only ||
    only.some(
      ({ check }) =>
        !isBonsaiCheck(check) && check !== 'GetMempoolStream' && check !== 'GetSubtreeRoots'
    )
  const request: RpcRequest = (method, payload, onFirstMessage) =>
    requestRpc(target, method, payload, timeouts, fetchFunction, onFirstMessage)
  const check = (method: CheckName, operation: () => Promise<number | void>) =>
    runWithRetries(() => runCheck(target, method, operation))
  const latest = needsTip
    ? await check('GetLatestBlock', async () =>
        decodeBlockHeight(await expectUnary(request('GetLatestBlock', new Uint8Array())))
      )
    : undefined
  const tip = latest?.observedHeight
  const height = tip === undefined ? undefined : Math.max(1, tip - 10)
  let txid: Uint8Array | undefined
  const skipped = (method: CheckName, reason: string): ProbeResult => ({
    chainId: target.chainId,
    chain: target.chain,
    network: target.network,
    targetId: target.id,
    targetLabel: target.label,
    check: method,
    outcome: 'skipped',
    attempts: 0,
    elapsedMs: 0,
    error: reason
  })
  const atHeight = async (
    method: CheckName,
    operation: (height: number) => Promise<void>
  ): Promise<ProbeResult> =>
    height === undefined
      ? skipped(method, 'Skipped because GetLatestBlock failed')
      : { ...(await check(method, () => operation(height))), observedHeight: tip }

  const results = latest ? [latest] : []
  if (needs('GetBlockRange'))
    results.push(
      await atHeight('GetBlockRange', async height => {
        validateCompactBlock(
          await expectUnary(request('GetBlockRange', encodeBlockRangeRequest(height))),
          height
        )
      })
    )
  if (needs('GetBlock') || needs('GetTransaction'))
    results.push(
      await atHeight('GetBlock', async height => {
        txid = validateCompactBlock(
          await expectUnary(request('GetBlock', encodeBlockRequest(height))),
          height
        )
      })
    )
  if (needs('GetTreeState'))
    results.push(
      await atHeight('GetTreeState', async height => {
        validateTreeState(
          await expectUnary(request('GetTreeState', encodeBlockRequest(height))),
          height,
          target.network
        )
      })
    )
  const minedTxid = txid
  if (needs('GetTransaction'))
    results.push(
      minedTxid === undefined
        ? skipped('GetTransaction', 'Skipped because GetBlock did not provide a transaction ID')
        : await atHeight('GetTransaction', async height => {
            const transaction = await expectUnary(
              request('GetTransaction', encodeTransactionRequest(minedTxid))
            )
            validateRawTransaction(transaction, height)
          })
    )
  if (needs('GetTaddressTxids'))
    results.push(
      await atHeight('GetTaddressTxids', async height => {
        const { dataFrames } = await request(
          'GetTaddressTxids',
          encodeTransparentRequest('GetTaddressTxids', target.network, height)
        )
        dataFrames.forEach(transaction => validateRawTransaction(transaction, height))
      })
    )
  if (needs('GetAddressUtxosStream'))
    results.push(
      await atHeight('GetAddressUtxosStream', async height => {
        const { dataFrames } = await request(
          'GetAddressUtxosStream',
          encodeTransparentRequest('GetAddressUtxosStream', target.network, height)
        )
        if (dataFrames.length > 1) throw new Error('UTXO stream exceeded requested entry limit')
        dataFrames.forEach(validateAddressUtxo)
      })
    )
  if (needs('GetMempoolStream'))
    results.push(
      await runWithRetries(async () => {
        const method = 'GetMempoolStream'
        let sample: RpcResponse | undefined
        const result = await runCheck(target, method, async () => {
          sample = await request(method, new Uint8Array())
        })
        if (sample?.idle) return skipped(method, 'No mempool data during sample')
        return { ...result, firstMessageMs: sample?.firstMessageMs, observedHeight: tip }
      })
    )
  if (target.network === 'mainnet' && (!only || only.some(item => isBonsaiCheck(item.check)))) {
    const info = await check('GetLightdInfo', async () =>
      decodeBonsaiHeight(await expectUnary(request('GetLightdInfo', new Uint8Array())))
    )
    results.push(info)
    const bonsaiHeight = info.observedHeight
    const probeBonsai = async (method: 'GetAddressUtxos' | 'GetTaddressTransactions') => {
      if (bonsaiHeight === undefined) return skipped(method, 'Skipped because GetLightdInfo failed')
      const result = await check(method, async () => {
        const response = request(
          method,
          encodeTransparentRequest(method, target.network, bonsaiHeight)
        )
        const count =
          method === 'GetAddressUtxos'
            ? (await expectUnary(response)).length
            : (await response).dataFrames.length
        if (count !== 0) throw new Error('Unexpected data for empty Bonsai receiver')
      })
      return { ...result, observedHeight: bonsaiHeight }
    }
    const queries = ['GetAddressUtxos', 'GetTaddressTransactions'] as const
    results.push(...(await Promise.all(queries.filter(needs).map(probeBonsai))))
  }
  const roots = only
    ? only.filter(item => item.check === 'GetSubtreeRoots')
    : SUBTREE_POOLS.map(pool => ({ pool, fullHistory }))
  for (const root of roots) {
    const pool = root.pool
    if (!pool) continue
    results.push(
      await runWithRetries(() =>
        probeSubtree(target, tip, request, pool, Boolean(root.fullHistory))
      )
    )
  }
  return results
}

async function expectUnary(response: Promise<RpcResponse>): Promise<Uint8Array> {
  const { dataFrames } = await response
  if (dataFrames.length !== 1) {
    throw new Error(`Expected one gRPC data frame, received ${dataFrames.length}`)
  }
  return dataFrames[0]
}

async function runWithRetries(operation: () => Promise<ProbeResult>): Promise<ProbeResult> {
  const attemptDetails: ProbeAttempt[] = []
  let result = await operation()
  while (result.outcome !== 'skipped') {
    const { outcome, elapsedMs, firstMessageMs, error } = result
    attemptDetails.push({ outcome, elapsedMs, firstMessageMs, error })
    if (outcome === 'success' || attemptDetails.length > FAILURE_RETRY_COUNT) break
    const retry = await operation()
    if (retry.outcome === 'skipped') break
    result = retry
  }
  return { ...result, attempts: attemptDetails.length, attemptDetails }
}

async function probeSubtree(
  target: RpcTarget,
  observedHeight: number | undefined,
  request: RpcRequest,
  pool: SubtreePool,
  fullHistory: boolean
): Promise<ProbeResult> {
  const check = 'GetSubtreeRoots'
  const checkFullHistory = fullHistory && pool !== 'ironwood'
  const sampleSize = target.network === 'testnet' && pool === 'orchard' ? 3 : SUBTREE_SAMPLE_SIZE
  const minRoots =
    pool === 'ironwood'
      ? 0
      : checkFullHistory && target.network === 'mainnet'
        ? MAINNET_HISTORY_FLOOR[pool]
        : sampleSize
  const maxEntries = checkFullHistory ? 0 : sampleSize
  let rootCount: number | undefined
  let firstMessageMs: number | undefined
  const result = await runCheck(target, check, async () => {
    const { dataFrames } = await request(check, encodeSubtreeRootsRequest(pool, maxEntries), ms => {
      firstMessageMs = ms
    })
    rootCount = dataFrames.length
    if (rootCount < minRoots || (maxEntries > 0 && rootCount > maxEntries)) {
      const expected = checkFullHistory
        ? `at least ${minRoots}`
        : minRoots === 0
          ? `at most ${maxEntries}`
          : `${minRoots}`
      throw new Error(`Expected ${expected} ${pool} subtree roots, received ${rootCount}`)
    }
    dataFrames.forEach(validateSubtreeRoot)
  })
  if (observedHeight !== undefined) result.observedHeight = observedHeight
  return {
    ...result,
    pool,
    rootCount,
    firstMessageMs,
    ...(checkFullHistory ? { fullHistory: true } : {})
  }
}

async function requestDashInsight(
  target: RpcTarget,
  path: string,
  timeoutMs: number,
  fetchFunction: FetchFunction
): Promise<unknown> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchFunction(new URL(path, target.url).toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal
    })
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {})
      throw new Error(`HTTP ${response.status}`)
    }
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
    if (!/^application\/json(?:;|$)/.test(contentType)) {
      void response.body?.cancel().catch(() => {})
      throw new Error('Unexpected Dash Insight content type')
    }
    const contentLength = Number(response.headers.get('content-length'))
    if (contentLength > 64_000) {
      void response.body?.cancel().catch(() => {})
      throw new Error('Dash Insight response too large')
    }
    const reader = response.body?.getReader()
    if (!reader) throw new Error('Dash Insight response body is missing')
    const chunks: Uint8Array[] = []
    let bytes = 0
    const cancel = () => void reader.cancel().catch(() => {})
    controller.signal.addEventListener('abort', cancel, { once: true })
    try {
      while (true) {
        const { done, value } = await reader.read()
        controller.signal.throwIfAborted()
        if (done) break
        bytes += value.length
        if (bytes > 64_000) throw new Error('Dash Insight response too large')
        chunks.push(value)
      }
    } finally {
      controller.signal.removeEventListener('abort', cancel)
      reader.releaseLock()
      if (!controller.signal.aborted) void response.body?.cancel().catch(() => {})
    }
    const data = new Uint8Array(bytes)
    let offset = 0
    for (const chunk of chunks) {
      data.set(chunk, offset)
      offset += chunk.length
    }
    return JSON.parse(new TextDecoder().decode(data)) as unknown
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`Timed out after ${timeoutMs}ms`)
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

async function requestRpc(
  target: RpcTarget,
  method: CheckName,
  payload: Uint8Array,
  timeouts: ProbeTimeouts,
  fetchFunction: FetchFunction,
  onFirstMessage?: (elapsedMs: number) => void
): Promise<RpcResponse> {
  const startedAt = Date.now()
  const controller = new AbortController()
  const timeoutMs = timeouts[method]
  const timeout = setTimeout(
    () => controller.abort(new Error(`Timed out after ${timeoutMs}ms`)),
    timeoutMs
  )
  const firstMs = timeouts.subtreeFirstMessageMs ?? 10_000
  const firstTimeout =
    onFirstMessage && firstMs < timeoutMs
      ? setTimeout(
          () => controller.abort(new Error(`First message timed out after ${firstMs}ms`)),
          firstMs
        )
      : null
  try {
    const response = await fetchFunction(`${target.url}${SERVICE_PATH}${method}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/grpc-web+proto',
        'x-grpc-web': '1'
      },
      body: encodeGrpcWebRequest(payload),
      redirect: 'manual',
      signal: controller.signal
    })

    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {})
      throw new Error(`HTTP ${response.status}`)
    }
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
    if (!/^application\/grpc-web(?:\+proto)?(?:;|$)/.test(contentType)) {
      void response.body?.cancel().catch(() => {})
      throw new Error(`Unexpected content type: ${contentType || 'missing'}`)
    }

    const mempool = method === 'GetMempoolStream'
    if (
      mempool &&
      response.headers.has('grpc-status') &&
      response.headers.get('grpc-status') !== '0'
    ) {
      void response.body?.cancel().catch(() => {})
      parseGrpcWebResponse(new Uint8Array(), response.headers)
    }
    const body = await readResponseBody(
      response,
      controller.signal,
      mempool,
      onFirstMessage &&
        (() => {
          clearTimeout(firstTimeout)
          onFirstMessage(Date.now() - startedAt)
        })
    )
    if (!body) return { dataFrames: [], idle: true }
    if (mempool) {
      const received = validateMempoolSample(body, response.headers)
      return { dataFrames: [], firstMessageMs: received ? Date.now() - startedAt : undefined }
    }
    const parsed = parseGrpcWebResponse(body, response.headers)
    return { dataFrames: parsed.dataFrames }
  } catch (error) {
    controller.signal.throwIfAborted()
    throw error
  } finally {
    clearTimeout(firstTimeout)
    clearTimeout(timeout)
  }
}

async function runCheck(
  target: RpcTarget,
  check: CheckName,
  operation: () => Promise<number | void>
): Promise<ProbeResult> {
  const startedAt = Date.now()
  try {
    const observedHeight = await operation()
    return {
      chainId: target.chainId,
      chain: target.chain,
      network: target.network,
      targetId: target.id,
      targetLabel: target.label,
      check,
      outcome: 'success',
      attempts: 1,
      elapsedMs: Date.now() - startedAt,
      ...(observedHeight === undefined ? {} : { observedHeight })
    }
  } catch (error) {
    return {
      chainId: target.chainId,
      chain: target.chain,
      network: target.network,
      targetId: target.id,
      targetLabel: target.label,
      check,
      outcome: 'failure',
      attempts: 1,
      elapsedMs: Date.now() - startedAt,
      error:
        target.chainId === PRIVATE_MAINNET
          ? (probeErrorReason(safeErrorMessage(error)) ?? 'Private RPC probe failed')
          : safeErrorMessage(error)
    }
  }
}

async function readResponseBody(
  response: Response,
  signal: AbortSignal,
  mempool: boolean,
  onFirstMessage?: () => void
): Promise<Uint8Array | undefined> {
  signal.throwIfAborted()
  if (!response.body) {
    return new Uint8Array()
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  const header = (onFirstMessage || mempool) && new Uint8Array(GRPC_FRAME_HEADER_BYTES)
  let firstFrameBytes: number | undefined
  let totalBytes = 0
  const cancel = () => void reader.cancel().catch(() => undefined)
  signal.addEventListener('abort', cancel, { once: true })

  try {
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      if (totalBytes + value.length > MAX_RESPONSE_BYTES) {
        throw new Error(`Response exceeds ${MAX_RESPONSE_BYTES} bytes`)
      }
      if (header && totalBytes < header.length) {
        header.set(value.subarray(0, header.length - totalBytes), totalBytes)
        if (totalBytes + value.length >= header.length) {
          firstFrameBytes = firstDataFrameSize(header)
          if (
            mempool &&
            firstFrameBytes !== undefined &&
            firstFrameBytes > GRPC_FRAME_HEADER_BYTES + 2 * 1024 * 1024
          ) {
            throw new Error('Mempool transaction exceeds size limit')
          }
        }
      }
      totalBytes += value.length
      chunks.push(value)
      if (firstFrameBytes !== undefined && totalBytes >= firstFrameBytes) {
        if (mempool) {
          cancel()
          break
        }
        onFirstMessage?.()
        firstFrameBytes = undefined
      }
    }
  } catch (error) {
    if (mempool && signal.aborted && totalBytes === 0) return undefined
    if (!signal.aborted) cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }

  const body = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.length
  }
  return body
}

function validateDashInsightUrl(value: string, label: string): string {
  const url = new URL(value)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    !url.pathname.endsWith('/insight-api/')
  ) {
    throw new Error(`${label} must be an HTTPS Dash Insight endpoint`)
  }
  return url.toString()
}

function validateRpcUrl(value: string, variableName: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${variableName} must be a valid URL`)
  }

  if (url.protocol !== 'https:') {
    throw new Error(`${variableName} must use HTTPS`)
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(`${variableName} must not contain credentials, a query, or a fragment`)
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new Error(`${variableName} must not contain a path`)
  }
  return url.origin
}

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, 500)
}
