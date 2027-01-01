import type { KeyDomainId } from '@/core/keyring/domain'
import type { TransactionAccountScope } from '@/core/transactions/domain'
import { parseDashAddress } from '@/core/chains/dash/address'
import type { DashInsightClient } from './dash-insight-client'
import type { DashDiscoveryRepository } from './dash-discovery-repository'
import { loadOrScanDashAccount, type DashAddressDerivationPort } from './dash-address-scanner'
import { collectDashSpendableUtxos } from './dash-spendable-utxos'
import { selectDashCoins, DashTransactionBuildError } from './dash-coin-selection'
import { buildDashPsbt } from './dash-psbt'
import type { PreparedDashTransfer } from './dash-pending-transfer-store'

export async function prepareDashTransfer(input: {
  readonly chainId: string
  readonly accountIndex: number
  readonly keyDomainId: KeyDomainId
  readonly scope: TransactionAccountScope
  readonly recipient: string
  readonly amountDuffs: string
  readonly maximum?: boolean
  readonly rpc: Pick<
    DashInsightClient,
    | 'assertExpectedChain'
    | 'getAddressActivity'
    | 'getAddressUtxos'
    | 'getRelayFeeDuffsPerByte'
    | 'getRawTransaction'
  >
  readonly derivation: DashAddressDerivationPort
  readonly repository: DashDiscoveryRepository
  readonly signal?: AbortSignal
}): Promise<PreparedDashTransfer> {
  parseDashAddress(input.recipient, input.chainId)
  const discovery = await loadOrScanDashAccount({
    keyDomainId: input.keyDomainId,
    chainId: input.chainId,
    accountIndex: input.accountIndex,
    scope: input.scope,
    derivation: input.derivation,
    rpc: input.rpc,
    repository: input.repository,
    refresh: true,
    ...(input.signal === undefined ? {} : { signal: input.signal })
  })
  const changeAddress = discovery.addresses.find(
    address => !address.change && address.addressIndex === 0
  )
  if (!changeAddress) throw new Error('Dash receive address is missing')
  const utxos = await collectDashSpendableUtxos({
    chainId: input.chainId,
    addresses: discovery.addresses,
    rpc: input.rpc,
    ...(input.signal === undefined ? {} : { signal: input.signal })
  })
  const feeDuffsPerByte = await input.rpc.getRelayFeeDuffsPerByte(input.signal)
  const selection = selectDashCoins({
    utxos,
    amountDuffs: input.amountDuffs,
    feeDuffsPerByte,
    maximum: input.maximum === true
  })
  const previousTransactions = new Map<string, string>()
  for (const utxo of selection.inputs) {
    if (!previousTransactions.has(utxo.transactionId)) {
      previousTransactions.set(
        utxo.transactionId,
        await input.rpc.getRawTransaction(utxo.transactionId, input.signal)
      )
    }
  }
  const prepared = buildDashPsbt({
    chainId: input.chainId,
    accountIndex: input.accountIndex,
    recipient: input.recipient,
    selection,
    ownedAddresses: discovery.addresses,
    changeAddress,
    previousTransactions
  })
  return Object.freeze({ ...prepared, maximum: input.maximum === true })
}

export { DashTransactionBuildError }
