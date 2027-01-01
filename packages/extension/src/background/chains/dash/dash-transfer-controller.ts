import { DASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'
import { keySourceSupportsChainFamily } from '@/core/accounts/application/key-source-chain-policy'
import { parseDashAddress } from '@/core/chains/dash/address'
import { parseNearIntentsTransactionBinding } from '@/core/transactions/domain'
import { accountContextTransition } from '../../account/account-context-transition'
import type {
  PreparedDashTransferApproval,
  DashTransferOrchestrator
} from '@/services/chains/dash/dash-transfer-orchestrator'
import {
  BackgroundNativeTransferController,
  projectNativeTransferReview,
  type ActiveNativeTransferContext,
  type BackgroundNativeTransferReview,
  type NativeTransferControllerOptions
} from '../native/native-transfer-controller'

export type ActiveDashTransferContext = ActiveNativeTransferContext
export type BackgroundDashTransferReview = BackgroundNativeTransferReview

type PrepareInput = Parameters<DashTransferOrchestrator['prepare']>[0]

function parseDashRecipient(value: string): string {
  for (const chainId of Object.values(DASH_CHAIN_IDS)) {
    try {
      return parseDashAddress(value, chainId).address
    } catch {
      // Try the other Dash network.
    }
  }
  throw new Error('Invalid Dash address')
}

export class BackgroundDashTransferController extends BackgroundNativeTransferController<
  ActiveDashTransferContext,
  PrepareInput,
  PreparedDashTransferApproval,
  BackgroundDashTransferReview
> {
  constructor(
    private readonly dashOptions: NativeTransferControllerOptions<
      ActiveDashTransferContext,
      PrepareInput,
      PreparedDashTransferApproval
    >
  ) {
    super(dashOptions, {
      family: 'dash',
      maximumAmount: 2_100_000_000_000_000n,
      parseRecipient: parseDashRecipient,
      toPrepareInput(context, intent, nearIntentsBinding) {
        return {
          chainAccount: context.chainAccount,
          accountIndex: context.accountIndex,
          recipient: intent.recipient,
          amountRaw: intent.amountRaw,
          ...(nearIntentsBinding === undefined ? {} : { nearIntentsBinding })
        }
      },
      toReview: projectNativeTransferReview
    })
  }

  override async prepare(
    intentValue: unknown,
    nearIntentsBindingValue?: unknown,
    options?: Readonly<{ stationPaysGas?: boolean; maximum?: boolean }>
  ): Promise<BackgroundDashTransferReview> {
    if (options?.maximum !== true) {
      return super.prepare(intentValue, nearIntentsBindingValue, options)
    }
    const intent = this.parseDashIntent(intentValue)
    const binding =
      nearIntentsBindingValue === undefined
        ? undefined
        : parseNearIntentsTransactionBinding(nearIntentsBindingValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.dashOptions.loadActiveContext()
      if (!context) throw new Error('The active Account has no Dash ChainAccount')
      if (!keySourceSupportsChainFamily(context.keyDomainSource, 'dash')) {
        throw new Error('The active key domain cannot sign Dash transactions')
      }
      if (intent.assetId !== `${context.chainAccount.scope.chainId}/slip44:5`) {
        throw new Error('Dash transfer asset does not match the active network')
      }
      const prepared = await this.dashOptions.orchestrator.prepare({
        chainAccount: context.chainAccount,
        accountIndex: context.accountIndex,
        recipient: intent.recipient,
        amountRaw: intent.amountRaw,
        maximum: true,
        ...(binding === undefined ? {} : { nearIntentsBinding: binding })
      })
      return projectNativeTransferReview(prepared)
    })
  }

  private parseDashIntent(value: unknown): {
    readonly assetId: string
    readonly recipient: string
    readonly amountRaw: string
  } {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error('Invalid Dash transfer intent')
    }
    const record = value as Record<string, unknown>
    if (
      typeof record.assetId !== 'string' ||
      typeof record.recipient !== 'string' ||
      typeof record.amountRaw !== 'string'
    ) {
      throw new Error('Invalid Dash transfer intent')
    }
    return {
      assetId: record.assetId,
      recipient: parseDashRecipient(record.recipient),
      amountRaw: record.amountRaw
    }
  }
}
