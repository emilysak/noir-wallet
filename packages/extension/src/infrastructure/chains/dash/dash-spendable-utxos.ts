import type { DerivedDashAddress } from '@/infrastructure/keyring/multichain/dash-derivation-client'
import type { DashInsightClient } from './dash-insight-client'
import type { DashSpendableUtxo } from './dash-coin-selection'
import { assertDashScriptMatchesAddress } from './dash-psbt'

export async function collectDashSpendableUtxos(input: {
  readonly chainId: string
  readonly addresses: readonly DerivedDashAddress[]
  readonly rpc: Pick<DashInsightClient, 'getAddressUtxos'>
  readonly signal?: AbortSignal
}): Promise<readonly DashSpendableUtxo[]> {
  const utxos: DashSpendableUtxo[] = []
  for (const address of input.addresses) {
    const found = await input.rpc.getAddressUtxos(address.address, input.signal)
    for (const utxo of found) {
      assertDashScriptMatchesAddress(utxo.scriptPubKey, address.address, input.chainId)
      utxos.push(
        Object.freeze({
          transactionId: utxo.transactionId,
          outputIndex: utxo.outputIndex,
          valueDuffs: utxo.valueDuffs,
          scriptPubKey: utxo.scriptPubKey,
          address: address.address,
          change: address.change,
          addressIndex: address.addressIndex,
          confirmations: utxo.confirmations
        })
      )
    }
  }
  return Object.freeze(utxos)
}

export function sumDashUtxos(utxos: readonly DashSpendableUtxo[], confirmedOnly = false): bigint {
  return utxos.reduce((sum, utxo) => {
    if (confirmedOnly && utxo.confirmations < 1) return sum
    return sum + BigInt(utxo.valueDuffs)
  }, 0n)
}
