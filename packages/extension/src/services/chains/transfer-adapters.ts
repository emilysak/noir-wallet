import { defineChainCapabilities } from '@/core/chains/registry/operations'
import type { TransactionAdapter } from '@/core/chains/contracts/transaction'
import { bitcoinTransferCapability } from './bitcoin/bitcoin-transfer-capability'
import { evmTransferCapability } from './evm/evm-transfer-capability'
import { nearTransferCapability } from './near/near-transfer-capability'
import { solanaTransferCapability } from './solana/solana-transfer-capability'
import { zcashTransferCapability } from './zcash/zcash-transfer-capability'
import { dashTransferCapability } from './dash/dash-transfer-capability'

const providers = {
  evm: evmTransferCapability,
  bitcoin: bitcoinTransferCapability,
  solana: solanaTransferCapability,
  near: nearTransferCapability,
  zcash: zcashTransferCapability,
  dash: dashTransferCapability
}

type Providers = typeof providers
type TransferContracts = {
  [Family in keyof Providers]: TransactionAdapter<
    Providers[Family]['buildTransaction'],
    Parameters<Providers[Family]['estimateFee']>
  >
}

export const transferAdapters = defineChainCapabilities(
  'transfer',
  providers satisfies TransferContracts
)

const publicOperations = [
  'estimateContractCallFee',
  'estimateFee',
  'estimateMax',
  'estimateReplacementFee',
  'estimateReviewedTransferFee',
  'getConfirmationEstimate',
  'getExternalSigningRequest',
  'getNonceRecovery',
  'getTokenAllowance',
  'getTransferActivity',
  'reject',
  'resumeBroadcast',
  'standardSend',
  'reviewFee'
] as const

export function selectTransferOperations<Provider extends object, Operation extends string>(
  provider: Provider,
  operations: readonly Operation[]
) {
  return Object.freeze(
    Object.fromEntries(
      operations.flatMap(operation =>
        Object.prototype.hasOwnProperty.call(provider, operation)
          ? [[operation, Reflect.get(provider, operation)]]
          : []
      )
    )
  ) as Readonly<Pick<Provider, Extract<keyof Provider, Operation>>>
}

type TransferAdapters = typeof transferAdapters
export const publicTransactions = Object.freeze(
  Object.fromEntries(
    Object.entries(transferAdapters).map(([family, provider]) => [
      family,
      selectTransferOperations(provider, publicOperations)
    ])
  )
) as {
  readonly [Family in keyof TransferAdapters]: Readonly<
    Pick<
      TransferAdapters[Family],
      Extract<keyof TransferAdapters[Family], (typeof publicOperations)[number]>
    >
  >
}
