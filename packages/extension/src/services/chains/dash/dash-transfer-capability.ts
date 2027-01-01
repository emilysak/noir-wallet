import { scopedTransfer, type TransferScope } from '../account-transfer'
import { maximumProbeIntent, type TransferMaximumInput } from '@/services/send/transfer-maximum'
import { reviewedTransfer, type ReviewedTransferClient } from '../wallet-runtime-client'
import {
  dashWalletClient,
  type DashTransferReview,
  type DashWalletClient
} from './dash-wallet-client'
import { matchesDashReview } from '@/services/send/dash-send-validation'
import {
  getDashSendApprovalError,
  getDashSendPrepareError
} from '@/services/send/dash-send-validation'

function createDashTransferCapability(client: ReviewedTransferClient<DashWalletClient>) {
  const { probe, ...transfer } = reviewedTransfer(client)
  const reviewFee = (review: DashTransferReview) => review.graph.root.intent?.feeLimit
  return {
    ...transfer,
    estimateFee: (intent: Parameters<typeof transfer.buildTransaction>[0]) =>
      probe(
        [intent],
        review => {
          const feeLimit = reviewFee(review)
          if (!feeLimit || !/^(?:0|[1-9][0-9]*)$/.test(feeLimit.amountRaw)) {
            throw new Error('Invalid Dash fee estimate')
          }
          return Object.freeze({ fee: feeLimit.amountRaw })
        },
        true
      ),
    reviewFee,
    estimateMaximum: (input: TransferMaximumInput, availableRaw: bigint) =>
      probe([maximumProbeIntent(input, availableRaw), { maximum: true }], review => {
        const amountRaw = review.graph.root.intent?.primaryAmount?.amountRaw
        const feeRaw = reviewFee(review)?.amountRaw
        if (!amountRaw || !feeRaw) throw new Error('Invalid Dash maximum estimate')
        return Object.freeze({
          amountRaw,
          networkFeeRaw: feeRaw,
          networkFeeSymbol: input.source.networkFeeAsset.metadata.symbol,
          networkFeeDecimals: input.source.networkFeeAsset.metadata.decimals
        })
      })
  }
}

const transfer = createDashTransferCapability(dashWalletClient)

export const dashTransferCapability = {
  ...transfer,
  standardSend: {
    feeDecimals: 8,
    feeSymbol: 'DASH',
    feeKind: 'exact',
    allowMaximumFallback: true,
    matchesReview: matchesDashReview,
    reviewSender: (value: DashTransferReview) => value.review.summary.fields.signer,
    prepareError: getDashSendPrepareError,
    approvalError: getDashSendApprovalError
  } as const,
  forAccount: (scope: TransferScope) =>
    scopedTransfer(scope, transfer, transfer.estimateMaximum, transfer.buildTransaction, intent =>
      transfer.estimateFee(intent)
    ),
  withClient: createDashTransferCapability,
  getTransferActivity: dashWalletClient.getTransferActivity,
  resumeBroadcast: dashWalletClient.resumeTransfer
}
