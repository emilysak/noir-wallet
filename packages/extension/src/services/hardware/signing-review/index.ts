import type { SigningSummary } from '@/core/keyring/domain'
import { english, type Translator } from '@/i18n/translator'
import {
  bitcoinMessageReview,
  bitcoinPsbtReview,
  dashPsbtReview,
  evmPersonalMessageReview,
  evmTransactionReview,
  evmTypedDataReview,
  type EvmReviewPresentationOptions,
  nearDelegateActionReview,
  nearMessageReview,
  nearTransactionReview,
  solanaMessageReview,
  solanaTransactionReview,
  zcashMessageReview,
  zcashTransactionReview
} from './protocol-review'
import { tronMessageReview, tronTransactionReview } from './tron-review'
import {
  completeReviewModel,
  type SigningSummaryReviewModel,
  type SigningSummaryReviewPresentation
} from './review-model'

function assertNever(value: never): never {
  throw new Error(`Unsupported signing summary schema: ${JSON.stringify(value)}`)
}

function presentSigningSummary(
  summary: SigningSummary,
  evmOptions: EvmReviewPresentationOptions,
  t: Translator
): SigningSummaryReviewPresentation {
  switch (summary.schema) {
    case 'zcash.transaction.v1':
      return zcashTransactionReview(summary, t)
    case 'zcash.message.v1':
      return zcashMessageReview(summary, t)
    case 'evm.transaction.v1':
      return evmTransactionReview(summary, evmOptions, t)
    case 'evm.personal-message.v1':
      return evmPersonalMessageReview(summary, t)
    case 'evm.typed-data.v1':
      return evmTypedDataReview(summary, evmOptions, t)
    case 'bitcoin.psbt.v1':
      return bitcoinPsbtReview(summary, t)
    case 'bitcoin.bip322-message.v1':
      return bitcoinMessageReview(summary, t)
    case 'dash.psbt.v1':
      return dashPsbtReview(summary, t)
    case 'solana.transaction.v1':
      return solanaTransactionReview(summary, t)
    case 'solana.message.v1':
      return solanaMessageReview(summary, t)
    case 'tron.transaction.v1':
      return tronTransactionReview(summary, t)
    case 'tron.sign-message-v2.v1':
      return tronMessageReview(summary, t)
    case 'near.transaction.v1':
      return nearTransactionReview(summary, t)
    case 'near.nep413-message.v1':
      return nearMessageReview(summary, t)
    case 'near.delegate-action.v1':
      return nearDelegateActionReview(summary, t)
    default:
      return assertNever(summary)
  }
}

export function buildSigningSummaryReviewModel(
  summary: SigningSummary,
  evmOptions: EvmReviewPresentationOptions = {},
  t: Translator = english
): SigningSummaryReviewModel {
  return completeReviewModel(summary, presentSigningSummary(summary, evmOptions, t), t)
}

export type { EvmReviewPresentationOptions } from './protocol-review'
export { evmReviewLocalAccountsFromCatalog } from './protocol-review'
export type { SigningSummaryReviewRow, SigningSummaryReviewSection } from './review-model'
