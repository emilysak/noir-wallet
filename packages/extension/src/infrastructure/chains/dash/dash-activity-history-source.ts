import type { ActivityItem, ActivityScope } from '@/core/activity'
import { parseDashAddress } from '@/core/chains/dash/address'
import { parseAssetId, parseChainId } from '@/core/chains/registry'
import type { DashHistoryTransaction, DashInsightClient } from './dash-insight-client'

export interface ReadDashAddressActivityInput {
  readonly scope: ActivityScope
  readonly ownedAddresses: readonly string[]
  readonly signal?: AbortSignal
}

export interface DashActivityHistorySource {
  readonly readAddressActivity: (
    input: ReadDashAddressActivityInput
  ) => Promise<readonly ActivityItem[]>
}

function sumOwned(
  entries: readonly { readonly address: string | null; readonly valueDuffs: string }[],
  owned: ReadonlySet<string>
): bigint {
  return entries.reduce(
    (sum, entry) =>
      entry.address && owned.has(entry.address) ? sum + BigInt(entry.valueDuffs) : sum,
    0n
  )
}

function uniqueAddress(
  entries: readonly { readonly address: string | null }[]
): string | undefined {
  const addresses = new Set(entries.flatMap(entry => (entry.address ? [entry.address] : [])))
  return addresses.size === 1 ? [...addresses][0] : undefined
}

export function createDashActivityHistorySource(config: {
  readonly chainId: string
  readonly assetId: string
  readonly requiredConfirmations: number
  readonly rpc: Pick<DashInsightClient, 'getAddressTransactions' | 'getTipHeight'>
  readonly now?: () => number
}): DashActivityHistorySource {
  const chainId = parseChainId(config.chainId).id
  const assetId = parseAssetId(config.assetId).id
  if (parseAssetId(config.assetId).chainId !== chainId) {
    throw new Error('Dash history asset does not match its chain')
  }
  const now = config.now ?? Date.now
  return {
    async readAddressActivity(input) {
      const owned = new Set(
        input.ownedAddresses.map(address => parseDashAddress(address, chainId).address)
      )
      const seen = new Map<string, DashHistoryTransaction>()
      for (const address of owned) {
        const transactions = await config.rpc.getAddressTransactions(address, input.signal)
        for (const transaction of transactions) seen.set(transaction.transactionId, transaction)
      }
      const items: ActivityItem[] = []
      for (const transaction of seen.values()) {
        const walletInputs = transaction.vin.filter(
          entry => entry.address !== null && owned.has(entry.address)
        )
        const walletOutputs = transaction.vout.filter(
          entry => entry.address !== null && owned.has(entry.address)
        )
        const walletInputValue = sumOwned(transaction.vin, owned)
        const walletOutputValue = sumOwned(transaction.vout, owned)
        if (walletInputValue === 0n && walletOutputValue === 0n) continue
        const direction =
          walletInputValue === 0n
            ? ('incoming' as const)
            : walletOutputValue >= walletInputValue
              ? ('self' as const)
              : ('outgoing' as const)
        const amount =
          direction === 'incoming'
            ? walletOutputValue
            : direction === 'outgoing'
              ? transaction.vout.reduce(
                  (sum, entry) =>
                    entry.address !== null && owned.has(entry.address)
                      ? sum
                      : sum + BigInt(entry.valueDuffs),
                  0n
                )
              : walletInputValue
        const confirmed =
          transaction.instantSendLocked || transaction.confirmations >= config.requiredConfirmations
        const status = confirmed ? ('final' as const) : ('confirming' as const)
        const timestamp = (transaction.time ?? Math.floor(now() / 1000)) * 1000
        const id = `rpc:dash:${transaction.transactionId}`
        const sender =
          direction === 'incoming'
            ? uniqueAddress(
                transaction.vin.filter(entry => entry.address && !owned.has(entry.address))
              )
            : uniqueAddress(walletInputs)
        const recipient =
          direction === 'outgoing'
            ? uniqueAddress(
                transaction.vout.filter(entry => entry.address && !owned.has(entry.address))
              )
            : uniqueAddress(walletOutputs)
        items.push(
          Object.freeze({
            id,
            source: 'rpc' as const,
            scope: input.scope,
            kind: 'transfer' as const,
            status,
            snapshot: Object.freeze({
              schemaVersion: 1 as const,
              direction,
              primaryAmount: Object.freeze({
                assetId,
                amountRaw: amount.toString()
              }),
              ...(sender === undefined
                ? {}
                : { sender: Object.freeze({ chainId, address: sender }) }),
              ...(recipient === undefined
                ? {}
                : { recipient: Object.freeze({ chainId, address: recipient }) })
            }),
            segments: Object.freeze([
              Object.freeze({
                id: `${id}:origin`,
                role: 'origin' as const,
                target: Object.freeze({ kind: 'onchain' as const, chainId }),
                status,
                evidence: Object.freeze({
                  transactionHash: transaction.transactionId,
                  confirmations: transaction.confirmations,
                  requiredConfirmations: transaction.instantSendLocked
                    ? 1
                    : config.requiredConfirmations
                })
              })
            ]),
            completeness: sender && recipient ? ('complete' as const) : ('partial' as const),
            createdAt: timestamp,
            updatedAt: timestamp
          })
        )
      }
      items.sort((left, right) => right.updatedAt - left.updatedAt)
      return Object.freeze(items.slice(0, 200))
    }
  }
}
