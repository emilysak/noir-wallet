import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NETWORKS } from '../../../../src/config/networks.ts'
import {
  describeTransportDestination,
  parseTransportDestinationContext,
  transportRequestLabel
} from '../../../../src/core/transport/protocol.ts'
import {
  TRANSPORT_KIND_GROUPS,
  classifyTransportRequest,
  needsProvenDestination,
  routedLightwalletdLimits
} from '../../../../src/core/transport/route-policy.ts'

const SERVICE = 'cash.z.wallet.sdk.rpc.CompactTxStreamer'
const NODE = 'https://node.example'
const RHEA = 'https://api.rhea.finance'
const ONE_CLICK = `${RHEA}/proxy/1click/v0`
const FASTNEAR = 'https://transfers.main.fastnear.com'

const rpcCall = (method, params = []) => ({ jsonrpc: '2.0', id: 1, method, params })
const rpc = (...methods) =>
  JSON.stringify(methods.length === 1 ? rpcCall(methods[0]) : methods.map(m => rpcCall(m)))
const ethCall = blockTag =>
  JSON.stringify(rpcCall('eth_call', [{ to: `0x${'11'.repeat(20)}`, data: '0x' }, blockTag]))
const nearQuery = params => JSON.stringify(rpcCall('query', params))
const nearAccount = finality =>
  nearQuery({ request_type: 'view_account', finality, account_id: 'bob.near' })
const nearView = (methodName, finality) =>
  nearQuery({
    request_type: 'call_function',
    finality,
    account_id: 'token.near',
    method_name: methodName,
    args_base64: 'e30='
  })
const grpc = (method, origin = NODE) => ({ url: `${origin}/${SERVICE}/${method}`, method: 'POST' })
const post = (url, bodyText) => ({ url, method: 'POST', bodyText })
const get = url => ({ url, method: 'GET' })
const describe = request => `${request.method} ${request.url} ${request.bodyText ?? ''}`

function routed(request) {
  const decision = classifyTransportRequest(request)
  assert.equal(decision.route, 'private', describe(request))
  assert.equal(decision.unavailable, undefined, describe(request))
  assert.equal(decision.group, TRANSPORT_KIND_GROUPS[decision.kind], describe(request))
  return decision
}

test('a transaction request is routed with its kind and group', () => {
  for (const [request, kind, group] of [
    [grpc('GetStandardFee'), 'feeQuote', 'estimate'],
    [grpc('SendTransaction'), 'broadcast', 'broadcast'],
    [grpc('SendTransaction', `${NODE}/prefix`), 'broadcast', 'broadcast'],
    [grpc('GetTransaction'), 'transactionLookup', 'broadcast'],
    [grpc('GetTaddressTxids'), 'transparentHistory', 'history'],
    [grpc('GetTaddressTransactions'), 'transparentHistory', 'history'],
    [post(NODE, rpc('getrawtransaction')), 'transactionLookup', 'broadcast'],
    [post(NODE, rpc('getblockcount')), 'transactionLookup', 'broadcast'],
    [post(NODE, rpc('getaddresstxids')), 'transparentHistory', 'history'],
    [post(NODE, rpc('eth_estimateGas')), 'evmEstimate', 'estimate'],
    [post(NODE, rpc('eth_getCode')), 'evmEstimate', 'estimate'],
    [post(NODE, ethCall('pending')), 'evmEstimate', 'estimate'],
    [post(NODE, rpc('eth_sendRawTransaction')), 'evmBroadcast', 'broadcast'],
    [post(NODE, rpc('eth_getTransactionReceipt')), 'evmTransactionLookup', 'broadcast'],
    [post(NODE, rpc('eth_getTransactionByHash')), 'evmTransactionLookup', 'broadcast'],
    [post(`${NODE}/v1/history`, '{"kind":"transfers"}'), 'evmHistory', 'history'],
    [get(`${NODE}/api/?module=account&action=txlist&address=0x1`), 'evmHistory', 'history'],
    [get(`${NODE}/api/?module=account&action=tokentx&address=0x1`), 'evmHistory', 'history'],
    [post(NODE, rpc('simulateTransaction')), 'solanaEstimate', 'estimate'],
    [post(NODE, rpc('getFeeForMessage')), 'solanaEstimate', 'estimate'],
    [post(NODE, rpc('sendTransaction')), 'solanaBroadcast', 'broadcast'],
    [post(NODE, rpc('getSignatureStatuses')), 'solanaTransactionLookup', 'broadcast'],
    // The recipient of a NEAR transfer being prepared is asked about at optimistic finality.
    [post(NODE, nearAccount('optimistic')), 'nearEstimate', 'estimate'],
    [{ ...post(NODE, nearAccount('final')), purpose: 'transaction' }, 'nearEstimate', 'estimate'],
    [post(NODE, nearView('storage_balance_of', 'optimistic')), 'nearEstimate', 'estimate'],
    [post(NODE, rpc('broadcast_tx_async')), 'nearBroadcast', 'broadcast'],
    [post(NODE, rpc('broadcast_tx_commit')), 'nearBroadcast', 'broadcast'],
    [post(NODE, rpc('tx')), 'nearTransactionLookup', 'broadcast'],
    [post(`${NODE}/api/tx`, '0200000001'), 'bitcoinBroadcast', 'broadcast'],
    [post(`${NODE}/tx`, '02000000AB'), 'bitcoinBroadcast', 'broadcast'],
    [post(`${NODE}/insight-api/tx/send`, '{"rawtx":"0200000001"}'), 'dashBroadcast', 'broadcast'],
    [get(`${NODE}/insight-api/tx/${'ab'.repeat(32)}`), 'dashTransactionLookup', 'broadcast'],
    [get(`${NODE}/insight-api/rawtx/${'ab'.repeat(32)}`), 'dashTransactionLookup', 'broadcast'],
    [get(`${NODE}/insight-api/addrs/Xexample/txs`), 'dashHistory', 'history'],
    [get(`${NODE}/api/tx/${'ab'.repeat(32)}/status`), 'bitcoinTransactionLookup', 'broadcast'],
    [get(`${NODE}/api/tx/${'ab'.repeat(32)}/outspend/3`), 'bitcoinTransactionLookup', 'broadcast'],
    [post(NODE, rpc('getSignaturesForAddress')), 'solanaHistory', 'history'],
    [post(NODE, rpc('getTransaction')), 'solanaHistory', 'history'],
    [get(`${NODE}/api/address/bc1qexample/txs`), 'bitcoinHistory', 'history'],
    [get(`${NODE}/address/bc1qexample/txs/mempool`), 'bitcoinHistory', 'history'],
    [
      get(`${NODE}/api/address/bc1qexample/txs/chain/${'ab'.repeat(32)}`),
      'bitcoinHistory',
      'history'
    ],
    [post(`${FASTNEAR}/v0/transfers`, '{"account_id":"a.near"}'), 'nearHistory', 'history'],
    [get('https://api.nearblocks.io/v1/account/a.near/txns?page=1'), 'nearHistory', 'history'],
    [get('https://api.nearblocks.io/v3/txns/hash'), 'nearHistory', 'history'],
    [post(`${RHEA}/crosschain/swap/quote`, '{}'), 'swapQuote', 'estimate'],
    [get('https://lite-api.jup.ag/swap/v1/quote?inputMint=token'), 'swapQuote', 'estimate'],
    [post('https://lite-api.jup.ag/swap/v1/swap', '{}'), 'swapPreparation', 'broadcast'],
    [post(`${ONE_CLICK}/quote`, '{"dry":false}'), 'swapQuote', 'estimate'],
    [post(`${RHEA}/crosschain/swap/swap`, '{}'), 'swapPreparation', 'broadcast'],
    [post(`${RHEA}/crosschain/swap/report`, '{}'), 'swapPreparation', 'broadcast'],
    [post(`${RHEA}/api/swap/report`, '{}'), 'swapPreparation', 'broadcast'],
    [post(`${RHEA}/api/swap/order-submit`, '{}'), 'swapOrder', 'broadcast'],
    // A Confidential account's swap is an intent the wallet prepares, signs and submits.
    [post(`${ONE_CLICK}/generate-intent`, '{}'), 'swapPreparation', 'broadcast'],
    [post(`${ONE_CLICK}/submit-intent`, '{}'), 'swapOrder', 'broadcast'],
    [get(`${RHEA}/api/swap/order-status?recordId=1`), 'swapStatus', 'broadcast'],
    [get(`${ONE_CLICK}/status/owner?depositAddress=example`), 'swapStatus', 'broadcast'],
    [post(`${RHEA}/api/1click/status/auth/challenge`, '{}'), 'swapStatus', 'broadcast'],
    [post(`${RHEA}/api/1click/status/auth/verify`, '{}'), 'swapStatus', 'broadcast'],
    // A batch is as sensitive as its most sensitive member.
    [
      post(NODE, rpc('eth_chainId', 'eth_sendRawTransaction', 'eth_getBalance')),
      'evmBroadcast',
      'broadcast'
    ],
    [post(NODE, rpc('getrawtransaction', 'eth_sendRawTransaction')), 'evmBroadcast', 'broadcast'],
    // A chain endpoint URL that imitates the lightwalletd path keeps its JSON-RPC routed.
    [
      post(`${NODE}/${SERVICE}/GetLatestBlock`, rpc('eth_sendRawTransaction')),
      'evmBroadcast',
      'broadcast'
    ]
  ]) {
    const decision = routed(request)
    assert.equal(decision.kind, kind, describe(request))
    assert.equal(decision.group, group, describe(request))
  }
})

test('a request that is not about a transaction is sent directly', () => {
  const cdn = NETWORKS.mainnet.compactBlockCdn.baseUrl
  for (const request of [
    // Wallet sync and balances.
    ...[
      'GetBlockRange',
      'GetTreeState',
      'GetSubtreeRoots',
      'GetLatestBlock',
      'GetLightdInfo',
      'GetAddressUtxos',
      'GetTaddressBalance',
      'FutureMethod'
    ].map(method => grpc(method)),
    get(`${cdn}/manifest.json`),
    ...[
      'eth_chainId',
      'eth_blockNumber',
      'eth_getBalance',
      'eth_getTransactionCount',
      'eth_gasPrice',
      'eth_maxPriorityFeePerGas',
      'eth_feeHistory',
      'eth_getBlockByNumber',
      'eth_getLogs',
      'getblockchaininfo',
      'constructor',
      // Solana and NEAR balances, token holdings and chain reads.
      'getGenesisHash',
      'getLatestBlockhash',
      'getBalance',
      'getTokenAccountsByOwner',
      'getMultipleAccounts',
      'query',
      'block',
      'gas_price',
      'status'
    ].map(method => post(NODE, rpc(method))),
    // NEAR reads of the wallet's own accounts and token registrations, and other views.
    post(NODE, nearAccount('final')),
    post(NODE, nearView('storage_balance_of', 'final')),
    post(NODE, nearView('ft_balance_of', 'final')),
    post(NODE, nearView('get_mca_by_wallet', 'optimistic')),
    post(
      NODE,
      nearQuery({
        request_type: 'view_access_key',
        finality: 'optimistic',
        account_id: 'alice.near',
        public_key: 'ed25519:1'
      })
    ),
    post(NODE, nearQuery(['account/bob.near', ''])),
    // A contract read, as opposed to the simulation of a transaction.
    post(NODE, ethCall('latest')),
    { ...post(NODE, rpc('eth_getCode')), purpose: 'metadata' },
    post(NODE, JSON.stringify(rpcCall('eth_call', { to: '0x1' }))),
    // Bitcoin address summaries, UTXOs, fees and parent transactions.
    get(`${NODE}/api/address/bc1qexample`),
    get(`${NODE}/api/address/bc1qexample/utxo`),
    post(`${NODE}/api/address/bc1qexample/txs`, '{}'),
    get(`${NODE}/api/fee-estimates`),
    get(`${NODE}/api/blocks/tip/height`),
    get(`${NODE}/api/tx/${'ab'.repeat(32)}/hex`),
    // Only a hex body posted to `/tx` is a Bitcoin broadcast.
    post(`${NODE}/api/tx`, '{"hex":"02"}'),
    post(`${NODE}/api/tx`, 'not hex'),
    get(`${NODE}/api/tx`),
    // NEAR token holdings, and the transfer index read any other way.
    get('https://api.fastnear.com/v1/account/a.near/ft'),
    get(`${FASTNEAR}/v0/transfers`),
    get(`${NODE}/api/?module=account&action=balance&address=0x1`),
    get(`${NODE}/api/?module=contract&action=txlist`),
    // The Confidential account's sign-in and reads, and the services' other reads.
    post(`${ONE_CLICK}/auth/authenticate`, '{}'),
    post(`${ONE_CLICK}/auth/refresh`, '{}'),
    get('https://1click.chaindefuser.com/v0/account/balances'),
    get(`${RHEA}/v3/private/orders?signer_id=0x1`),
    post(`${RHEA}/api/swap/history/auth/challenge`, '{}'),
    get('https://api.nearblocks.io/v3/keys/hash'),
    get(`${NODE}/v3/txns/hash`),
    get(`${NODE}/v1/history/capabilities`),
    get(`${RHEA}/api/swap/confidential-app-fee`),
    get(`${RHEA}/get_chain_prices?chain=near`),
    get(`${RHEA}/api/swap/supported_to_tokens?chain=near`),
    get(`${RHEA}/quote/latest`),
    get('https://api.coingecko.com/api/v3/coins/markets'),
    get('https://rpc.zknoir.com/v1/rpc-endpoints'),
    get('https://unknown.example/anything'),
    post('https://unknown.example/', '{"method":'),
    post('https://unknown.example/', '[]'),
    post('https://unknown.example/', null),
    get('not a url'),
    // Only a gRPC-web call of the lightwalletd service is read as one.
    { url: `${NODE}/SendTransaction`, method: 'POST' },
    { url: `${NODE}/${SERVICE}/SendTransaction/extra`, method: 'POST' },
    get(`${NODE}/${SERVICE}/SendTransaction`),
    post(`${NODE}/${SERVICE}/SendTransaction`, rpc('eth_getBalance'))
  ]) {
    assert.equal(classifyTransportRequest(request).route, 'direct', describe(request))
  }
})

test('a transaction to an unreachable destination retains its group and cannot enter the tunnel', () => {
  for (const [request, reason] of [
    [post('http://node.example/', rpc('eth_sendRawTransaction')), 'not-https'],
    [{ url: `http://node.example/${SERVICE}/SendTransaction`, method: 'POST' }, 'not-https'],
    ...[
      'localhost:8545',
      'dev.localhost',
      '127.0.0.1',
      '127.8.9.1',
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.1',
      '192.168.1.1',
      '169.254.10.10',
      '2130706433',
      '[::1]',
      '[fd00::1]',
      '[fe80::1]'
    ].map(host => [post(`https://${host}/`, rpc('eth_sendRawTransaction')), 'local-host'])
  ]) {
    const decision = classifyTransportRequest(request)
    assert.equal(decision.group, 'broadcast', describe(request))
    assert.equal(decision.unavailable, reason, describe(request))
  }
  for (const host of [
    'localhost.example',
    '10.example.com',
    '172.32.0.1',
    '192.169.1.1',
    '[2001:db8::1]'
  ]) {
    const request = post(`https://${host}/`, rpc('eth_sendRawTransaction'))
    assert.equal(routed(request).kind, 'evmBroadcast', host)
  }
})

test('only a request that cannot be repeated waits for a proven destination', () => {
  assert.deepEqual(Object.keys(TRANSPORT_KIND_GROUPS).filter(needsProvenDestination).sort(), [
    'bitcoinBroadcast',
    'broadcast',
    'dashBroadcast',
    'evmBroadcast',
    'nearBroadcast',
    'solanaBroadcast',
    'swapOrder',
    'swapPreparation'
  ])
})

test('a wallet built while anything is routed, or the choice is unknown, takes the tunnel limits', () => {
  const routing = (enabled, routed) => ({
    providerId: 'first',
    enabled,
    groups: { estimate: false, broadcast: false, history: false, ...routed }
  })
  const limits = routedLightwalletdLimits(routing(true, { history: true }))
  // Above the wallet's direct 10 s per request, and within the concurrency it accepts.
  assert.ok(limits.requestTimeoutMs > 10_000)
  assert.ok(limits.transparentHistoryConcurrency >= 1 && limits.transparentHistoryConcurrency < 6)
  assert.deepEqual(routedLightwalletdLimits(null), limits)
  assert.deepEqual(routedLightwalletdLimits(routing(true, {})), {})
  assert.deepEqual(
    routedLightwalletdLimits(routing(false, { estimate: true, broadcast: true, history: true })),
    {}
  )
})

test('a log names the node and its RPC, and nothing else of the request', () => {
  assert.equal(
    transportRequestLabel(`${NODE}/${SERVICE}/GetTaddressTxids`),
    'node.example GetTaddressTxids'
  )
  assert.equal(
    transportRequestLabel('https://api.example/v1/address/t1example/txs?apikey=secret'),
    'api.example'
  )
  assert.equal(transportRequestLabel('not a url'), 'unknown host')
})

test('a destination is matched to the chain whose node it addresses and to nodes to compare with', () => {
  const shared = 'https://rpc.provider.example'
  const chains = [
    { chainId: 'eip155:1', urls: [`${shared}/eth`, 'https://eth.example', 'not a url'] },
    {
      chainId: 'eip155:56',
      urls: [
        `${shared}/bsc?key=secret`,
        'https://bsc-a.example/v1',
        'https://bsc-b.example',
        'https://bsc-c.example',
        'http://insecure.example'
      ]
    },
    { chainId: 'solana:mainnet', urls: ['https://solana.example'] }
  ]
  const fallback = ['https://fallback.example/path']
  const describe = url => describeTransportDestination(url, chains, fallback)

  // Providers that serve every chain from one origin tell the chains apart by path.
  assert.deepEqual(describe(`${shared}/bsc`), {
    chainId: 'eip155:56',
    controls: ['https://bsc-a.example', 'https://bsc-b.example', 'https://bsc-c.example']
  })
  assert.deepEqual(describe(`${shared}/eth/`), {
    chainId: 'eip155:1',
    controls: ['https://eth.example']
  })
  assert.equal(describe(`${shared}/ethereum`).chainId, null)
  // The node's own origin is no comparison, and only origins leave the wallet's settings.
  assert.deepEqual(describe('https://bsc-a.example/v1/extra?x=1').controls, [
    shared,
    'https://bsc-b.example',
    'https://bsc-c.example'
  ])
  // A chain with one node, and a service that is no chain's node, use the fallback.
  assert.deepEqual(describe('https://solana.example/'), {
    chainId: 'solana:mainnet',
    controls: ['https://fallback.example']
  })
  assert.deepEqual(describe('https://quotes.example/v0/quote'), {
    chainId: null,
    controls: ['https://fallback.example']
  })
  assert.deepEqual(describe('not a url'), { chainId: null, controls: [] })

  // What crosses between extension contexts is checked again on arrival.
  assert.deepEqual(
    parseTransportDestinationContext({
      chainId: 'eip155:56',
      controls: [
        'https://a.example/rpc?key=secret',
        'http://b.example',
        'https://c.example',
        'https://d.example',
        'https://e.example',
        'https://f.example'
      ],
      url: 'https://ignored.example'
    }),
    {
      chainId: 'eip155:56',
      controls: ['https://a.example', 'https://c.example', 'https://d.example', 'https://e.example']
    }
  )
  for (const invalid of [null, [], { chainId: 'eip155:56' }, { chainId: 'a b', controls: [] }]) {
    assert.throws(() => parseTransportDestinationContext(invalid), /Invalid private request/)
  }
})
