import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import { DASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'
import { parseDashAddress } from '@/core/chains/dash/address'
import { resolveDashRuntimeNetworkConfig } from '@/core/chains/dash/runtime-config'
import { FetchHttpError, FetchTimeoutError, request as httpRequest } from '@/lib/fetch'
import type { Network } from '@/types'
import { isPlainRecord as isRecord } from '@/lib/record'
import { DashRpcError } from './dash-insight-error'
import { parseDashTransaction } from './dash-transaction-codec'

const DASH_GENESIS = Object.freeze({
  [DASH_CHAIN_IDS.mainnet]: '00000ffd590b1485b3caadc19b22e6379c733355108f107a430458cdf3407ab6',
  [DASH_CHAIN_IDS.testnet]: '00000bafbc94add76cb75e2ec92894837288a481e5c005f6563d91623bf8bc2c'
} as const)

const DASH_HISTORY_PAGE_SIZE = 50
const DASH_HISTORY_LIMIT = 200

export interface DashInsightClientConfig {
  readonly chainId: string
  readonly baseUrl: string
  readonly timeoutMs?: number
}

export interface DashUtxo {
  readonly address: string
  readonly transactionId: string
  readonly outputIndex: number
  readonly valueDuffs: string
  readonly scriptPubKey: string
  readonly confirmations: number
}

export interface DashAddressActivity {
  readonly address: string
  readonly transactionCount: number
}

export interface DashTransactionStatus {
  readonly transactionId: string
  readonly confirmations: number
  readonly blockHeight: number | null
  readonly blockHash: string | null
  readonly instantSendLocked: boolean
}

export interface DashHistoryTransaction {
  readonly transactionId: string
  readonly confirmations: number
  readonly instantSendLocked: boolean
  readonly time: number | null
  readonly vin: readonly { readonly address: string | null; readonly valueDuffs: string }[]
  readonly vout: readonly { readonly address: string | null; readonly valueDuffs: string }[]
}

function parseBaseUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Invalid Dash Insight URL')
  }
  const localDevelopmentHost =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && localDevelopmentHost)) ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.hash.length > 0
  ) {
    throw new Error('Dash Insight URL must be a credential-free HTTPS endpoint')
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url.toString()
}

function duffsFromUnknown(value: unknown, label: string): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value)
  if (typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value)) return value
  throw new DashRpcError('invalid-response', `${label} is invalid`)
}

function dashToDuffs(value: unknown, label: string): string {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return BigInt(Math.round(value * 1e8)).toString()
  }
  if (typeof value === 'string' && /^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,8})?$/.test(value)) {
    const [whole, fraction = ''] = value.split('.')
    return (BigInt(whole) * 100_000_000n + BigInt(fraction.padEnd(8, '0'))).toString()
  }
  throw new DashRpcError('invalid-response', `${label} is invalid`)
}

export class DashInsightClient {
  readonly chainId: string
  readonly baseUrl: string
  private readonly timeoutMs: number

  constructor(config: DashInsightClientConfig) {
    if (config.chainId !== DASH_CHAIN_IDS.mainnet && config.chainId !== DASH_CHAIN_IDS.testnet) {
      throw new Error('Invalid Dash chain ID')
    }
    this.chainId = config.chainId
    this.baseUrl = parseBaseUrl(config.baseUrl)
    this.timeoutMs = config.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  }

  private url(path: string): string {
    return new URL(path.replace(/^\//, ''), this.baseUrl).toString()
  }

  private async get(path: string, signal?: AbortSignal, purpose?: 'history' | 'transaction') {
    try {
      return await httpRequest(this.url(path), {
        timeoutMs: this.timeoutMs,
        signal,
        ...(purpose === undefined ? {} : { purpose })
      })
    } catch (error) {
      throw this.mapError(error)
    }
  }

  private mapError(error: unknown): DashRpcError {
    if (error instanceof DashRpcError) return error
    if (error instanceof FetchTimeoutError) {
      return new DashRpcError('timeout', 'Dash Insight request timed out')
    }
    if (error instanceof FetchHttpError) {
      if (error.status === 404)
        return new DashRpcError('not-found', 'Dash Insight resource was not found')
      if (error.status === 429) return new DashRpcError('rate-limited', 'Dash Insight rate limited')
      if (error.status === 401 || error.status === 403) {
        return new DashRpcError('unauthorized', 'Dash Insight rejected the request')
      }
      return new DashRpcError('rpc-error', 'Dash Insight request failed')
    }
    if (error instanceof DOMException && error.name === 'AbortError') {
      return new DashRpcError('cancelled', 'Dash Insight request was cancelled')
    }
    return new DashRpcError('network-unavailable', 'Dash Insight is unavailable')
  }

  async assertExpectedChain(signal?: AbortSignal): Promise<void> {
    const expected = DASH_GENESIS[this.chainId as keyof typeof DASH_GENESIS]
    const value = await this.get('block-index/0', signal)
    if (!isRecord(value) || value.blockHash !== expected) {
      throw new DashRpcError('chain-mismatch', 'Dash Insight genesis hash does not match')
    }
  }

  async getTipHeight(signal?: AbortSignal): Promise<number> {
    const value = await this.get('status?q=getInfo', signal)
    if (!isRecord(value) || !isRecord(value.info) || !Number.isSafeInteger(value.info.blocks)) {
      throw new DashRpcError('invalid-response', 'Dash Insight tip height is invalid')
    }
    return value.info.blocks as number
  }

  async getRelayFeeDuffsPerByte(signal?: AbortSignal): Promise<number> {
    const value = await this.get('status?q=getInfo', signal)
    if (!isRecord(value) || !isRecord(value.info) || typeof value.info.relayfee !== 'number') {
      throw new DashRpcError('invalid-response', 'Dash Insight relay fee is invalid')
    }
    const duffsPerKb = Math.round(value.info.relayfee * 1e8)
    if (!Number.isSafeInteger(duffsPerKb) || duffsPerKb <= 0) {
      throw new DashRpcError('invalid-response', 'Dash Insight relay fee is invalid')
    }
    return Math.max(1, Math.ceil(duffsPerKb / 1000))
  }

  async getAddressActivity(address: string, signal?: AbortSignal): Promise<DashAddressActivity> {
    parseDashAddress(address, this.chainId)
    const value = await this.get(`addr/${address}`, signal)
    if (!isRecord(value) || value.addrStr !== address) {
      throw new DashRpcError('invalid-response', 'Dash address activity is invalid')
    }
    const appearances =
      typeof value.txApperances === 'number'
        ? value.txApperances
        : typeof value.txAppearances === 'number'
          ? value.txAppearances
          : Array.isArray(value.transactions)
            ? value.transactions.length
            : null
    if (appearances === null || !Number.isSafeInteger(appearances) || appearances < 0) {
      throw new DashRpcError('invalid-response', 'Dash address activity is invalid')
    }
    return Object.freeze({ address, transactionCount: appearances })
  }

  async getAddressUtxos(address: string, signal?: AbortSignal): Promise<readonly DashUtxo[]> {
    parseDashAddress(address, this.chainId)
    const value = await this.get(`addr/${address}/utxo`, signal)
    if (!Array.isArray(value) || value.length > 10_000) {
      throw new DashRpcError('invalid-response', 'Dash UTXO list is invalid')
    }
    return Object.freeze(
      value.map((item, index) => {
        if (!isRecord(item)) throw new DashRpcError('invalid-response', 'Dash UTXO is invalid')
        const transactionId = typeof item.txid === 'string' ? item.txid : ''
        if (!/^[0-9a-f]{64}$/.test(transactionId)) {
          throw new DashRpcError('invalid-response', `Dash UTXO ${index} txid is invalid`)
        }
        const outputIndex = item.vout ?? item.n
        if (!Number.isSafeInteger(outputIndex) || (outputIndex as number) < 0) {
          throw new DashRpcError('invalid-response', `Dash UTXO ${index} index is invalid`)
        }
        const scriptPubKey =
          typeof item.scriptPubKey === 'string'
            ? item.scriptPubKey
            : isRecord(item.scriptPubKey) && typeof item.scriptPubKey.hex === 'string'
              ? item.scriptPubKey.hex
              : ''
        if (!/^[0-9a-f]+$/.test(scriptPubKey)) {
          throw new DashRpcError('invalid-response', `Dash UTXO ${index} script is invalid`)
        }
        return Object.freeze({
          address,
          transactionId,
          outputIndex: outputIndex as number,
          valueDuffs:
            item.satoshis !== undefined
              ? duffsFromUnknown(item.satoshis, 'Dash UTXO amount')
              : dashToDuffs(item.amount, 'Dash UTXO amount'),
          scriptPubKey: `0x${scriptPubKey}`,
          confirmations:
            typeof item.confirmations === 'number' && Number.isSafeInteger(item.confirmations)
              ? item.confirmations
              : 0
        })
      })
    )
  }

  async getAddressTransactions(
    address: string,
    signal?: AbortSignal
  ): Promise<readonly DashHistoryTransaction[]> {
    parseDashAddress(address, this.chainId)
    const transactions: DashHistoryTransaction[] = []
    for (let from = 0; from < DASH_HISTORY_LIMIT; from += DASH_HISTORY_PAGE_SIZE) {
      const value = await this.get(
        `addrs/${address}/txs?from=${from}&to=${from + DASH_HISTORY_PAGE_SIZE}`,
        signal,
        'history'
      )
      const items = isRecord(value) ? value.items : value
      if (!Array.isArray(items) || items.length > DASH_HISTORY_PAGE_SIZE) {
        throw new DashRpcError('invalid-response', 'Dash address history is invalid')
      }
      transactions.push(...items.map(item => this.parseHistoryTransaction(item)))
      if (items.length < DASH_HISTORY_PAGE_SIZE) break
    }
    return Object.freeze(transactions)
  }

  async getTransactionStatus(
    transactionId: string,
    signal?: AbortSignal
  ): Promise<DashTransactionStatus> {
    if (!/^[0-9a-f]{64}$/.test(transactionId)) {
      throw new DashRpcError('invalid-response', 'Dash transaction ID is invalid')
    }
    const value = await this.get(`tx/${transactionId}`, signal, 'transaction')
    if (!isRecord(value) || value.txid !== transactionId) {
      throw new DashRpcError('invalid-response', 'Dash transaction status is invalid')
    }
    const confirmations =
      typeof value.confirmations === 'number' && Number.isSafeInteger(value.confirmations)
        ? value.confirmations
        : 0
    return Object.freeze({
      transactionId,
      confirmations,
      blockHeight:
        typeof value.blockheight === 'number' && Number.isSafeInteger(value.blockheight)
          ? value.blockheight
          : null,
      blockHash: typeof value.blockhash === 'string' ? value.blockhash : null,
      instantSendLocked: value.txlock === true
    })
  }

  async getRawTransaction(transactionId: string, signal?: AbortSignal): Promise<string> {
    if (!/^[0-9a-f]{64}$/.test(transactionId)) {
      throw new DashRpcError('invalid-response', 'Dash transaction ID is invalid')
    }
    const value = await this.get(`rawtx/${transactionId}`, signal, 'transaction')
    const raw =
      typeof value === 'string'
        ? value
        : isRecord(value) && typeof value.rawtx === 'string'
          ? value.rawtx
          : ''
    if (!/^[0-9a-f]+$/.test(raw)) {
      throw new DashRpcError('invalid-response', 'Dash raw transaction is invalid')
    }
    const parsed = parseDashTransaction(raw)
    if (parsed.transactionId !== transactionId) {
      throw new DashRpcError('invalid-response', 'Dash raw transaction ID does not match')
    }
    return raw
  }

  async broadcastRawTransaction(rawTransactionHex: string, signal?: AbortSignal): Promise<string> {
    if (!/^[0-9a-f]+$/.test(rawTransactionHex)) {
      throw new DashRpcError('invalid-response', 'Dash raw transaction is invalid')
    }
    try {
      const value = await httpRequest(this.url('tx/send'), {
        method: 'POST',
        json: { rawtx: rawTransactionHex },
        timeoutMs: this.timeoutMs,
        signal,
        purpose: 'transaction'
      })
      const txid =
        typeof value === 'string'
          ? value
          : isRecord(value) && typeof value.txid === 'string'
            ? value.txid
            : ''
      if (!/^[0-9a-f]{64}$/.test(txid)) {
        throw new DashRpcError('invalid-response', 'Dash broadcast response is invalid')
      }
      return txid
    } catch (error) {
      throw this.mapError(error)
    }
  }

  private parseHistoryTransaction(value: unknown): DashHistoryTransaction {
    if (!isRecord(value) || typeof value.txid !== 'string' || !/^[0-9a-f]{64}$/.test(value.txid)) {
      throw new DashRpcError('invalid-response', 'Dash history transaction is invalid')
    }
    const parseIo = (entry: unknown, isInput: boolean) => {
      if (!isRecord(entry)) throw new DashRpcError('invalid-response', 'Dash history IO is invalid')
      const addresses =
        isRecord(entry.scriptPubKey) && Array.isArray(entry.scriptPubKey.addresses)
          ? entry.scriptPubKey.addresses
          : []
      return Object.freeze({
        address:
          typeof entry.addr === 'string'
            ? entry.addr
            : typeof addresses[0] === 'string'
              ? addresses[0]
              : null,
        valueDuffs:
          entry.valueSat !== undefined
            ? duffsFromUnknown(entry.valueSat, 'Dash history amount')
            : entry.value !== undefined
              ? dashToDuffs(entry.value, 'Dash history amount')
              : isInput && typeof entry.coinbase === 'string'
                ? '0'
                : dashToDuffs(entry.value, 'Dash history amount')
      })
    }
    return Object.freeze({
      transactionId: value.txid,
      confirmations:
        typeof value.confirmations === 'number' && Number.isSafeInteger(value.confirmations)
          ? value.confirmations
          : 0,
      instantSendLocked: value.txlock === true,
      time: typeof value.time === 'number' && Number.isSafeInteger(value.time) ? value.time : null,
      vin: Object.freeze(
        Array.isArray(value.vin) ? value.vin.map(entry => parseIo(entry, true)) : []
      ),
      vout: Object.freeze(
        Array.isArray(value.vout) ? value.vout.map(entry => parseIo(entry, false)) : []
      )
    })
  }
}

export function createConfiguredDashInsightClient(
  network: Network,
  customRpcUrl?: string
): DashInsightClient {
  const config = resolveDashRuntimeNetworkConfig(
    network,
    customRpcUrl === undefined
      ? undefined
      : {
          schemaVersion: 1,
          overrides: [
            {
              chainId: DASH_CHAIN_IDS[network],
              rpc: { protocol: 'dash-insight', label: 'Custom', url: customRpcUrl }
            }
          ]
        }
  )
  return new DashInsightClient({ chainId: config.chainId, baseUrl: customRpcUrl ?? config.rpcUrl })
}

export async function attestDashInsightEndpoint(
  chainId: string,
  rpcUrl: string,
  signal?: AbortSignal
): Promise<void> {
  const client = new DashInsightClient({ chainId, baseUrl: rpcUrl })
  await client.assertExpectedChain(signal)
}
