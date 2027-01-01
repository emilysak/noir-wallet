import type { DashInsightClient, DashTransactionStatus } from './dash-insight-client'

export const dashTransactionNetworkAdapter = {
  async broadcastTransaction(input: {
    readonly rpc: Pick<DashInsightClient, 'broadcastRawTransaction'>
    readonly rawTransactionHex: string
    readonly expectedTransactionHash: string
    readonly signal?: AbortSignal
  }): Promise<string> {
    const hash = await input.rpc.broadcastRawTransaction(input.rawTransactionHex, input.signal)
    if (hash !== input.expectedTransactionHash) {
      throw new Error('Dash RPC returned a different transaction hash')
    }
    return hash
  },
  getTransactionStatus: (
    rpc: Pick<DashInsightClient, 'getTransactionStatus'>,
    transactionId: string,
    signal?: AbortSignal
  ): Promise<DashTransactionStatus> => rpc.getTransactionStatus(transactionId, signal)
}
