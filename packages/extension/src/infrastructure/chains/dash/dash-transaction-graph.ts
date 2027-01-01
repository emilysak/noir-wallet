import { parseChainId, type AssetRegistry } from '@/core/chains/registry'
import type { TransactionGraph } from '@/core/transactions/domain'
import {
  createPreparedTransferGraph,
  type PreparedTransferGraphReference
} from '../pending-transaction-graph'
import type { PreparedDashTransfer } from './dash-pending-transfer-store'

export function createDashTransferGraph(
  input: PreparedTransferGraphReference & {
    readonly prepared: PreparedDashTransfer
    readonly assets: AssetRegistry
  }
): TransactionGraph {
  const chainId = parseChainId(input.prepared.chainId)
  const nativeAsset = input.assets.get(`${chainId.id}/slip44:5`)
  if (!nativeAsset || nativeAsset.asset.kind !== 'native' || nativeAsset.metadata.decimals !== 8) {
    throw new Error('Invalid Dash native asset definition')
  }
  return createPreparedTransferGraph(input, {
    chainId: chainId.id,
    sender: input.prepared.sender,
    recipient: input.prepared.recipient,
    primaryAmount: { assetId: nativeAsset.asset.id, amountRaw: input.prepared.amountDuffs },
    feeLimit: { assetId: nativeAsset.asset.id, amountRaw: input.prepared.feeDuffs }
  })
}
