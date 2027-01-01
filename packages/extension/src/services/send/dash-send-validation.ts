import { DashWalletClientError } from '@/services/chains/dash/dash-wallet-client'
import { formatInsufficientBalance } from '@/lib/format'

export function getDashSendPrepareError(
  error: unknown,
  networkName: string,
  symbol: string
): string {
  if (!(error instanceof DashWalletClientError)) {
    return 'The transfer could not be prepared. Please try again.'
  }
  if (error.code === 'network-unavailable') {
    return `${networkName} is unavailable. Check your connection and try again.`
  }
  if (error.code === 'account-unavailable') return 'This Wallet does not have a Dash account.'
  if (error.code === 'insufficient-funds') return formatInsufficientBalance(symbol)
  if (error.code === 'invalid-request') return 'Check the amount and Dash address.'
  if (error.code === 'expired') return 'The review expired. Prepare the transfer again.'
  return 'The transfer could not be prepared. Please try again.'
}

export function getDashSendApprovalError(error: unknown): string {
  if (error instanceof DashWalletClientError && error.code === 'expired') {
    return 'The review expired. Prepare the transfer again.'
  }
  return 'The transaction could not be signed. Prepare the transfer again and retry.'
}

export function matchesDashReview(
  value: {
    readonly graph: {
      root: {
        intent?: {
          recipient?: { address: string }
          primaryAmount?: { assetId: string; amountRaw: string }
        }
      }
    }
    review: {
      summary: {
        schema: string
        fields: {
          outputs: readonly {
            address: string | null
            amountDuffs: string
            classification: string
          }[]
        }
      }
    }
  },
  asset: { readonly asset: { readonly id: string } },
  recipient: string,
  amountRaw: string
): boolean {
  const recipientOutput = value.review.summary.fields.outputs.find(
    output => output.classification === 'recipient' && output.address === recipient
  )
  return (
    value.review.summary.schema === 'dash.psbt.v1' &&
    value.graph.root.intent?.primaryAmount?.assetId === asset.asset.id &&
    value.graph.root.intent?.recipient?.address === recipient &&
    recipientOutput?.amountDuffs === amountRaw
  )
}
