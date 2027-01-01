/**
 * Decides from a request's URL, method and text body whether it leaves through the private tunnel,
 * and names what kind of request it is. Only requests about a transaction or an account's
 * transactions are routed: on every chain the wallet sends from, the estimate or quote that
 * carries a transaction's content, its broadcast and the lookups that name it, and the reads of
 * the account's activity history. Everything else is sent directly.
 */

import { PRIVATE_TRANSPORT, transportProvider } from '../../config/private-transport.ts'
import {
  TRANSPORT_CATEGORY_GROUPS,
  type TransportRouteCategory,
  TRANSPORT_UNAVAILABLE_ERROR,
  lightwalletdMethod,
  routesThroughTunnel,
  type TransportRouting,
  type TransportRouteGroup
} from './protocol'

export type RequestPurpose = 'metadata' | 'history' | 'transaction'

export const TRANSPORT_KIND_GROUPS = Object.freeze({
  ...TRANSPORT_CATEGORY_GROUPS,
  evmEstimate: 'estimate',
  solanaEstimate: 'estimate',
  nearEstimate: 'estimate',
  swapQuote: 'estimate',
  evmBroadcast: 'broadcast',
  solanaBroadcast: 'broadcast',
  nearBroadcast: 'broadcast',
  bitcoinBroadcast: 'broadcast',
  dashBroadcast: 'broadcast',
  swapOrder: 'broadcast',
  swapPreparation: 'broadcast',
  evmTransactionLookup: 'broadcast',
  solanaTransactionLookup: 'broadcast',
  nearTransactionLookup: 'broadcast',
  bitcoinTransactionLookup: 'broadcast',
  dashTransactionLookup: 'broadcast',
  swapStatus: 'broadcast',
  evmHistory: 'history',
  bitcoinHistory: 'history',
  dashHistory: 'history',
  solanaHistory: 'history',
  nearHistory: 'history'
} satisfies Record<string, TransportRouteGroup>)

export type TransportRequestKind = keyof typeof TRANSPORT_KIND_GROUPS

export function selectTransportProvider(
  routing: TransportRouting,
  group: TransportRouteGroup,
  otherGroups?: readonly TransportRouteGroup[]
): string | null {
  if (
    !routing.enabled ||
    !(routing.groups[group] || otherGroups?.some(name => routing.groups[name]))
  )
    return null
  if (!transportProvider(routing.providerId)) throw new Error(TRANSPORT_UNAVAILABLE_ERROR)
  return routing.providerId
}

/** Sent once, on a user's confirmation. */
const SUBMISSION_KINDS: ReadonlySet<TransportRequestKind> = new Set([
  'broadcast',
  'evmBroadcast',
  'solanaBroadcast',
  'nearBroadcast',
  'bitcoinBroadcast',
  'dashBroadcast',
  'swapOrder'
])

export function isSubmissionKind(kind: TransportRequestKind): boolean {
  return SUBMISSION_KINDS.has(kind)
}

/**
 * Whether a user is waiting on requests of `kind`: the estimate or quote on the form in front
 * of them, or the broadcast they just confirmed. Status lookups and history reads run
 * unattended.
 */
export function isUserAwaitedTransportKind(kind: TransportRequestKind): boolean {
  return TRANSPORT_KIND_GROUPS[kind] === 'estimate' || needsProvenDestination(kind)
}

/**
 * Whether the tunnel must have just reached the destination before a request of `kind` enters
 * it. A submission cannot be repeated once it was sent, so it gets that proof. A read reports
 * an unreachable destination itself: with a pool of nodes behind it, proving each node first
 * holds every read behind a queue of checks its caller has long stopped waiting for.
 */
export function needsProvenDestination(kind: TransportRequestKind): boolean {
  return isSubmissionKind(kind) || kind === 'swapPreparation'
}

/**
 * The limits a Zcash wallet gives its lightwalletd nodes while its requests may leave through
 * the tunnel; a wallet takes them when it is built. `null` is a choice that could not be read
 * and counts as routed: too long a bound only slows a failover, while the direct bound gives up
 * on every routed answer.
 */
export function routedLightwalletdLimits(routing: TransportRouting | null): {
  requestTimeoutMs?: number
  transparentHistoryConcurrency?: number
} {
  if (routing && !routesThroughTunnel(routing)) return {}
  return {
    requestTimeoutMs: PRIVATE_TRANSPORT.lightwalletdRequestTimeoutMs,
    transparentHistoryConcurrency: PRIVATE_TRANSPORT.lightwalletdHistoryConcurrency
  }
}

export function isTransportRequestKind(value: unknown): value is TransportRequestKind {
  return (
    typeof value === 'string' && Object.prototype.hasOwnProperty.call(TRANSPORT_KIND_GROUPS, value)
  )
}

interface TransportClassifiableRequest {
  readonly url: string
  readonly method: string
  readonly purpose?: RequestPurpose
  /** The request body when it is text (JSON-RPC, JSON); absent for binary or empty bodies. */
  readonly bodyText?: string | null
}

type TransportRouteDecision =
  | { readonly route: 'direct' }
  | {
      readonly route: 'private'
      readonly kind: TransportRequestKind
      readonly group: TransportRouteGroup
      readonly otherGroups?: readonly TransportRouteGroup[]
      readonly unavailable?: 'not-https' | 'local-host'
    }

/**
 * EVM, Solana and NEAR JSON-RPC methods by kind, most consequential first: a batch takes the
 * kind listed first among its members. Chain endpoints come from the RPC registry and from
 * users, so the method names the request, never the host. `eth_call` and NEAR's `query` are
 * classified by their parameters.
 */
const RPC_METHODS: readonly (readonly [TransportRequestKind, readonly string[]])[] = [
  ['evmBroadcast', ['eth_sendRawTransaction']],
  ['solanaBroadcast', ['sendTransaction']],
  ['nearBroadcast', ['broadcast_tx_async', 'broadcast_tx_commit']],
  // `eth_getCode` asks about the recipient of the transfer being prepared.
  ['evmEstimate', ['eth_estimateGas', 'eth_getCode', 'eth_simulateV1']],
  ['solanaEstimate', ['simulateTransaction', 'getFeeForMessage']],
  ['evmTransactionLookup', ['eth_getTransactionReceipt', 'eth_getTransactionByHash']],
  ['solanaTransactionLookup', ['getSignatureStatuses']],
  ['nearTransactionLookup', ['tx']],
  // Only the activity list reads a whole Solana transaction; it lists them by address first.
  ['solanaHistory', ['getSignaturesForAddress', 'getTransaction']],
  ['transactionLookup', ['getrawtransaction', 'getblockcount']],
  ['transparentHistory', ['getaddresstxids']]
]

const RPC_KIND_PRIORITY: readonly TransportRequestKind[] = [
  ...RPC_METHODS.map(([kind]) => kind),
  'evmHistory',
  'nearEstimate'
]

const RPC_METHOD_KINDS: ReadonlyMap<string, TransportRequestKind> = new Map(
  RPC_METHODS.flatMap(([kind, methods]) => methods.map(method => [method, kind] as const))
)

interface PathRule {
  readonly method: 'GET' | 'POST'
  readonly path: RegExp
  readonly kind: TransportRequestKind
}

/**
 * Paths of the swap services. Their origins are build settings, so the path names the request
 * on whichever host serves it. A Confidential account's intent is its order: preparing and
 * submitting it are routed like any other order. The account's sign-in, balances and order
 * list are not listed: they carry no transaction.
 */
const SWAP_PATH_RULES: readonly PathRule[] = [
  { method: 'GET', path: /\/swap\/v1\/quote$/, kind: 'swapQuote' },
  { method: 'POST', path: /\/swap\/v1\/swap$/, kind: 'swapPreparation' },
  {
    method: 'POST',
    path: /\/(?:crosschain\/swap|1click(?:\/v0)?|v0)\/quote\/?$/,
    kind: 'swapQuote'
  },
  {
    method: 'POST',
    path: /\/crosschain\/swap\/(?:swap|report)$|\/generate-intent$/,
    kind: 'swapPreparation'
  },
  {
    method: 'POST',
    path: /\/api\/swap\/report$/,
    kind: 'swapPreparation'
  },
  {
    method: 'POST',
    path: /\/api\/swap\/order-submit$|\/submit-intent$/,
    kind: 'swapOrder'
  },
  {
    method: 'GET',
    path: /\/api\/swap\/order-status$|\/status\/owner$/,
    kind: 'swapStatus'
  },
  {
    method: 'POST',
    path: /\/status\/auth\/(?:challenge|verify)$/,
    kind: 'swapStatus'
  }
]

const ETHERSCAN_HISTORY_ACTIONS: ReadonlySet<string> = new Set(['txlist', 'tokentx'])

/** Hosts only this device or its own network can reach, so a remote exit cannot. */
function isLocalHost(host: string): boolean {
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  // The URL parser has already normalized every IPv4 spelling to a dotted quad.
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host)
  if (ipv4) {
    const first = Number(ipv4[1])
    const second = Number(ipv4[2])
    return (
      first === 127 ||
      first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 169 && second === 254)
    )
  }
  // Loopback, unique local (fc00::/7) and link-local (fe80::/10) IPv6 literals.
  return host === '[::1]' || /^\[(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host)
}

export function lightwalletdKind(
  url: URL,
  purpose?: RequestPurpose,
  syncing = false
): TransportRouteCategory | null {
  switch (lightwalletdMethod(url)) {
    case 'SendTransaction':
      return 'broadcast'
    case 'GetStandardFee':
      return 'feeQuote'
    case 'GetTransaction':
      if (syncing || purpose === 'metadata') return null
      return purpose === 'history' ? 'transparentHistory' : 'transactionLookup'
    case 'GetTaddressTxids':
      return syncing ? null : 'transparentHistory'
    case 'GetTaddressTransactions':
      return 'transparentHistory'
    default:
      return null
  }
}

const ARBITRUM_NODE_INTERFACE = '0x00000000000000000000000000000000000000c8'
const GAS_ESTIMATE_L1_COMPONENT_SELECTOR = '0x77d488a2'
const OP_STACK_GAS_PRICE_ORACLE = '0x420000000000000000000000000000000000000f'
const GET_L1_FEE_UPPER_BOUND_SELECTOR = '0xf1c7a58b'

function evmCallKind(params: unknown): TransportRequestKind | null {
  if (!Array.isArray(params)) return null
  if (params[1] === 'pending') return 'evmEstimate'
  const call = params[0]
  if (!call || typeof call !== 'object' || Array.isArray(call)) return null
  const { to, data } = call as Record<string, unknown>
  if (typeof to !== 'string' || typeof data !== 'string') return null
  const target = to.toLowerCase()
  const selector = data.slice(0, 10).toLowerCase()
  return (target === ARBITRUM_NODE_INTERFACE && selector === GAS_ESTIMATE_L1_COMPONENT_SELECTOR) ||
    (target === OP_STACK_GAS_PRICE_ORACLE && selector === GET_L1_FEE_UPPER_BOUND_SELECTOR)
    ? 'evmEstimate'
    : null
}

function nearQueryKind(
  params: unknown,
  purpose: TransportClassifiableRequest['purpose']
): TransportRequestKind | null {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null
  const query = params as Record<string, unknown>
  if (purpose !== 'transaction' && query.finality !== 'optimistic') return null
  const asksAboutRecipient =
    query.request_type === 'view_account' ||
    (query.request_type === 'call_function' && query.method_name === 'storage_balance_of')
  return asksAboutRecipient ? 'nearEstimate' : null
}

function jsonRpcCallKind(
  call: unknown,
  purpose: TransportClassifiableRequest['purpose']
): TransportRequestKind | null {
  if (!call || typeof call !== 'object' || Array.isArray(call)) return null
  const { method, params } = call as Record<string, unknown>
  if (typeof method !== 'string') return null
  if (purpose === 'metadata' && (method === 'eth_getCode' || method === 'eth_call')) return null
  if (purpose === 'history') {
    if (method === 'getrawtransaction') return 'transparentHistory'
    if (method === 'eth_getTransactionReceipt' || method === 'eth_getTransactionByHash')
      return 'evmHistory'
  }
  if (method === 'eth_call') return evmCallKind(params)
  if (method === 'query') return nearQueryKind(params, purpose)
  return RPC_METHOD_KINDS.get(method) ?? null
}

function jsonRpcKinds({ bodyText, purpose }: TransportClassifiableRequest): TransportRequestKind[] {
  if (!bodyText || !/^\s*[[{]/.test(bodyText)) return []
  let body: unknown
  try {
    body = JSON.parse(bodyText)
  } catch {
    return []
  }
  const kinds = new Set<TransportRequestKind>()
  for (const call of Array.isArray(body) ? body : [body]) {
    const kind = jsonRpcCallKind(call, purpose)
    if (kind) kinds.add(kind)
  }
  return RPC_KIND_PRIORITY.filter(kind => kinds.has(kind))
}

/**
 * The Esplora REST requests about a Bitcoin transaction: posting its hex, its status, and the
 * spends of its inputs that settle it; and an address's transaction history. Endpoints are
 * configurable, so the path and body name the request; the rest of the API (address summaries,
 * UTXOs, parent transactions, fees, the tip) stays direct.
 */
function dashInsightKind(
  url: URL,
  method: string,
  bodyText: string | null | undefined
): TransportRequestKind | null {
  if (method === 'POST') {
    if (!/\/tx\/send$/.test(url.pathname) || bodyText == null) return null
    try {
      const body = JSON.parse(bodyText) as { rawtx?: unknown }
      return typeof body.rawtx === 'string' && /^(?:[0-9a-f]{2})+$/i.test(body.rawtx)
        ? 'dashBroadcast'
        : null
    } catch {
      return null
    }
  }
  if (method !== 'GET') return null
  if (/\/(?:tx|rawtx)\/[0-9a-f]{64}$/.test(url.pathname)) return 'dashTransactionLookup'
  return /\/addrs\/[^/]+\/txs$/.test(url.pathname) ? 'dashHistory' : null
}

function bitcoinEsploraKind(
  url: URL,
  method: string,
  bodyText: string | null | undefined
): TransportRequestKind | null {
  if (method === 'POST') {
    return /\/tx$/.test(url.pathname) && /^(?:[0-9a-f]{2})+$/i.test(bodyText ?? '')
      ? 'bitcoinBroadcast'
      : null
  }
  if (method !== 'GET') return null
  if (/\/tx\/[0-9a-f]{64}\/(?:status|outspend\/\d+)$/.test(url.pathname)) {
    return 'bitcoinTransactionLookup'
  }
  // Esplora pages an address's history by confirmed and mempool transactions.
  return /\/address\/[^/]+\/txs(?:\/mempool|\/chain(?:\/[0-9a-f]{64})?)?$/.test(url.pathname)
    ? 'bitcoinHistory'
    : null
}

/** The NEAR activity list reads FastNear transfers and NearBlocks key transactions. */
function isNearHistory(url: URL, method: string): boolean {
  if (method === 'POST') return /\/v0\/transfers$/.test(url.pathname)
  return (
    method === 'GET' &&
    /^(?:api|api-testnet)\.nearblocks\.io$/.test(url.hostname) &&
    /^\/(?:v1\/account\/[^/]+\/txns|v3\/txns\/[^/]+)$/.test(url.pathname)
  )
}

/** The account history reads of an Etherscan-compatible explorer. */
function isEtherscanHistory(url: URL): boolean {
  return (
    url.searchParams.get('module') === 'account' &&
    ETHERSCAN_HISTORY_ACTIONS.has(url.searchParams.get('action') ?? '')
  )
}

function endpointKind(
  url: URL,
  request: TransportClassifiableRequest
): TransportRequestKind | null {
  const method = request.method.toUpperCase()
  if (method === 'POST' && !/^\s*[[{]/.test(request.bodyText ?? '')) {
    const kind = lightwalletdKind(url, request.purpose)
    if (kind) return kind
  }
  if (method === 'POST' && url.pathname === '/v1/history') return 'evmHistory'
  return (
    SWAP_PATH_RULES.find(rule => rule.method === method && rule.path.test(url.pathname))?.kind ??
    bitcoinEsploraKind(url, method, request.bodyText) ??
    dashInsightKind(url, method, request.bodyText) ??
    (isNearHistory(url, method) ? 'nearHistory' : null) ??
    (method === 'GET' && isEtherscanHistory(url) ? 'evmHistory' : null)
  )
}

export function classifyTransportRequest(
  request: TransportClassifiableRequest
): TransportRouteDecision {
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return { route: 'direct' }
  }
  const kinds = jsonRpcKinds(request)
  const kind = kinds[0] ?? endpointKind(url, request)
  if (kind === null) return { route: 'direct' }
  const group = TRANSPORT_KIND_GROUPS[kind]
  const otherGroups = new Set(kinds.map(member => TRANSPORT_KIND_GROUPS[member]))
  otherGroups.delete(group)
  const unavailable =
    url.protocol !== 'https:'
      ? 'not-https'
      : isLocalHost(url.hostname.replace(/\.$/, ''))
        ? 'local-host'
        : undefined
  return {
    route: 'private',
    kind,
    group,
    ...(otherGroups.size ? { otherGroups: [...otherGroups] } : {}),
    ...(unavailable ? { unavailable } : {})
  }
}
