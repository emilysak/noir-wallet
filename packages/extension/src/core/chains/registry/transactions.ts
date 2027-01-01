import { isAdapterFamily, type AdapterFamily } from '@/config/multichain-feature-flags'
import { projectEvmSpeedUpFees } from '@/core/transactions/domain/evm-speed-up'
import { hasBase58ByteLength } from '@/lib/base58'
import type { TransactionEvidenceAdapter } from '../contracts/transaction'
import { chainFamilyForId } from './chain-ids'
import { defineChainCapabilities } from './operations'

const canonicalTxId = (hash: string) => /^[0-9a-f]{64}$/.test(hash)
const normalizeHex = (hash: string) =>
  /^(?:0x)?[0-9a-fA-F]+$/.test(hash) ? hash.toLowerCase() : hash
const resultOnly = (_hash: string, context: 'result' | 'activity') => context === 'result'

const evidenceAdapters = defineChainCapabilities('evidence', {
  bitcoin: {
    validateTransactionHash: canonicalTxId,
    normalizeHash: normalizeHex,
    canRetryBroadcast: () => true
  },
  dash: {
    validateTransactionHash: canonicalTxId,
    normalizeHash: normalizeHex,
    canRetryBroadcast: () => true
  },
  evm: {
    projectReplacementFees: projectEvmSpeedUpFees,
    validateTransactionHash: hash => /^0x[0-9a-fA-F]{64}$/.test(hash),
    normalizeHash: normalizeHex,
    supportsAssetEffects: true,
    canRetryBroadcast: (hash, context) => context === 'result' || hash === hash.toLowerCase()
  },
  near: {
    validateTransactionHash: hash => hasBase58ByteLength(hash, 32),
    canRetryBroadcast: resultOnly
  },
  solana: {
    validateTransactionHash: hash => hasBase58ByteLength(hash, 64),
    canRetryBroadcast: resultOnly
  },
  zcash: { validateTransactionHash: canonicalTxId, normalizeHash: normalizeHex }
} satisfies Record<AdapterFamily, TransactionEvidenceAdapter>)

export function transactionEvidenceForChain(
  chainId: string
): (TransactionEvidenceAdapter & { readonly family: AdapterFamily }) | undefined {
  const family = chainFamilyForId(chainId)
  return isAdapterFamily(family) ? evidenceAdapters[family] : undefined
}

export function normalizeTransactionHash(chainId: string, hash: string): string {
  const adapter = transactionEvidenceForChain(chainId)
  if (!adapter && chainId.startsWith('bip122:')) return normalizeHex(hash)
  return adapter?.normalizeHash?.(hash) ?? hash
}

export function isDisplayTransactionHash(chainId: string, hash: string): boolean {
  const adapter = transactionEvidenceForChain(chainId)
  if (adapter) return adapter.validateTransactionHash(adapter.normalizeHash?.(hash) ?? hash)
  if (chainId.startsWith('bip122:')) return canonicalTxId(normalizeHex(hash))
  return hash.length > 0 && !/^0x[0-9a-fA-F]{8}$/.test(hash)
}

export function broadcastRetryFamily(
  chainId: string,
  hash: string | undefined,
  context: 'result' | 'activity'
): AdapterFamily | undefined {
  const adapter = transactionEvidenceForChain(chainId)
  return hash &&
    adapter?.validateTransactionHash(hash) &&
    adapter.canRetryBroadcast?.(hash, context)
    ? adapter.family
    : undefined
}
