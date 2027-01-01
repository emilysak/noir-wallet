import type { ChainAccount } from '@/core/accounts/domain'
import type { AssetRegistry } from '@/core/chains/registry'
import type { PortfolioReadErrorCode, PortfolioSourceSnapshot } from '@/core/portfolio'
import { logger } from '@/lib/logger'
import type { KeyDomainId } from '@/core/keyring/domain'
import { DashRpcError } from './dash-insight-error'
import type { DashInsightClient } from './dash-insight-client'
import type { DashDiscoveryRepository } from './dash-discovery-repository'
import { loadOrScanDashAccount, type DashAddressDerivationPort } from './dash-address-scanner'
import { collectDashSpendableUtxos, sumDashUtxos } from './dash-spendable-utxos'

export interface ReadDashPortfolioSourceInput {
  readonly chainAccount: ChainAccount
  readonly accountIndex: number
  readonly assets: AssetRegistry
  readonly rpc: Pick<
    DashInsightClient,
    'assertExpectedChain' | 'getAddressActivity' | 'getAddressUtxos'
  >
  readonly derivation: DashAddressDerivationPort
  readonly repository: DashDiscoveryRepository
  readonly signal?: AbortSignal
  readonly now?: () => number
}

function mapErrorCode(code: DashRpcError['code']): PortfolioReadErrorCode {
  switch (code) {
    case 'rate-limited':
      return 'rate-limited'
    case 'unauthorized':
      return 'unauthorized'
    case 'invalid-response':
    case 'chain-mismatch':
      return 'invalid-response'
    case 'network-unavailable':
    case 'timeout':
      return 'network-unavailable'
    default:
      return 'unknown'
  }
}

export async function readDashPortfolioSource(
  input: ReadDashPortfolioSourceInput
): Promise<PortfolioSourceSnapshot> {
  const chainId = input.chainAccount.scope.chainId
  const nativeAssetId = `${chainId}/slip44:5`
  const nativeAsset = input.assets.resolve(nativeAssetId)
  if (
    nativeAsset.asset.chainId !== chainId ||
    nativeAsset.asset.kind !== 'native' ||
    nativeAsset.metadata.decimals !== 8
  ) {
    throw new Error('Dash Portfolio native asset binding is invalid')
  }
  try {
    const discovery = await loadOrScanDashAccount({
      keyDomainId: input.chainAccount.scope.keyDomainId as KeyDomainId,
      chainId,
      accountIndex: input.accountIndex,
      scope: input.chainAccount.scope,
      derivation: input.derivation,
      rpc: input.rpc,
      repository: input.repository,
      refresh: true,
      ...(input.signal === undefined ? {} : { signal: input.signal })
    })
    const utxos = await collectDashSpendableUtxos({
      chainId,
      addresses: discovery.addresses,
      rpc: input.rpc,
      ...(input.signal === undefined ? {} : { signal: input.signal })
    })
    const total = sumDashUtxos(utxos)
    const spendable = sumDashUtxos(utxos, true)
    const updatedAt = (input.now ?? Date.now)()
    return Object.freeze({
      chainAccount: input.chainAccount,
      status: 'ready',
      balances: Object.freeze([
        Object.freeze({
          assetId: nativeAssetId,
          totalRaw: total.toString(),
          spendableRaw: spendable.toString(),
          availableRaw: spendable.toString(),
          pendingRaw: (total - spendable).toString(),
          updatedAt
        })
      ])
    })
  } catch (error) {
    if (error instanceof DashRpcError && error.code === 'cancelled') throw error
    const errorCode = error instanceof DashRpcError ? mapErrorCode(error.code) : 'unknown'
    logger.warn(
      `Dash Portfolio refresh failed code=${errorCode}`,
      input.chainAccount.scope.keyDomainId,
      input.chainAccount.scope.accountId
    )
    return Object.freeze({
      chainAccount: input.chainAccount,
      status: 'error',
      balances: Object.freeze([]),
      errorCode
    })
  }
}
