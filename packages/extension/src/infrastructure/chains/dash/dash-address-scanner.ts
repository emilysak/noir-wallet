import type { KeyDomainId } from '@/core/keyring/domain'
import type { TransactionAccountScope } from '@/core/transactions/domain'
import type {
  DashMultichainDerivationClient,
  DerivedDashAddress
} from '@/infrastructure/keyring/multichain/dash-derivation-client'
import type { DashInsightClient } from './dash-insight-client'
import type { DashDiscoveryRepository, DashDiscoveryState } from './dash-discovery-repository'

export const DASH_GAP_LIMIT = 20

export interface DashAddressDerivationPort {
  readonly deriveAddresses: DashMultichainDerivationClient['deriveAddresses']
}

export async function scanDashAccount(input: {
  readonly keyDomainId: KeyDomainId
  readonly chainId: string
  readonly accountIndex: number
  readonly scope: TransactionAccountScope
  readonly derivation: DashAddressDerivationPort
  readonly rpc: Pick<DashInsightClient, 'assertExpectedChain' | 'getAddressActivity'>
  readonly repository: DashDiscoveryRepository
  readonly signal?: AbortSignal
}): Promise<DashDiscoveryState> {
  await input.rpc.assertExpectedChain(input.signal)
  const discovered: DerivedDashAddress[] = []
  for (const change of [false, true]) {
    let unused = 0
    let index = 0
    while (unused < DASH_GAP_LIMIT) {
      input.signal?.throwIfAborted()
      const batch = await input.derivation.deriveAddresses(
        input.keyDomainId,
        {
          chainId: input.chainId,
          accountIndex: input.accountIndex,
          change,
          startAddressIndex: index,
          count: Math.min(DASH_GAP_LIMIT, 20)
        },
        input.signal
      )
      for (const address of batch) {
        const activity = await input.rpc.getAddressActivity(address.address, input.signal)
        discovered.push(address)
        unused = activity.transactionCount > 0 ? 0 : unused + 1
        index = address.addressIndex + 1
        if (unused >= DASH_GAP_LIMIT) break
      }
    }
  }
  if (!discovered.some(address => !address.change && address.addressIndex === 0)) {
    const [receive] = await input.derivation.deriveAddresses(
      input.keyDomainId,
      {
        chainId: input.chainId,
        accountIndex: input.accountIndex,
        change: false,
        startAddressIndex: 0,
        count: 1
      },
      input.signal
    )
    discovered.unshift(receive)
  }
  const state: DashDiscoveryState = Object.freeze({
    schemaVersion: 1,
    scope: input.scope,
    chainId: input.chainId,
    accountIndex: input.accountIndex,
    addresses: Object.freeze(discovered),
    updatedAt: Date.now()
  })
  await input.repository.put(state)
  return state
}

export async function loadOrScanDashAccount(
  input: Parameters<typeof scanDashAccount>[0] & { readonly refresh?: boolean }
): Promise<DashDiscoveryState> {
  if (input.refresh !== true) {
    const cached = await input.repository.get(input.scope, input.chainId)
    if (cached && cached.accountIndex === input.accountIndex) return cached
  }
  return scanDashAccount(input)
}
