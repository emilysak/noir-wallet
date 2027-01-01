import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { resolveDashRuntimeNetworkConfig } from '@/core/chains/dash/runtime-config'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  type AssetDefinitionInput
} from '@/core/chains/registry'
import {
  ChromeSessionDashPendingTransferStore,
  createConfiguredDashInsightClient,
  IndexedDbDashDiscoveryRepository
} from '@/infrastructure/chains/dash'
import { DashMultichainDerivationClient } from '@/infrastructure/keyring/multichain/dash-derivation-client'
import { DashMultichainSigningClient } from '@/infrastructure/keyring/multichain/dash-signing-client'
import { DashTransferOrchestrator } from '@/services/chains/dash/dash-transfer-orchestrator'
import {
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { credentialSession } from '../../wallet/credential-session'
import {
  readActiveNativeAccount,
  type NativeAccountRepository
} from '../native/active-native-account'
import { DASH_TRANSACTION_MONITOR_ALARM } from '../native/native-transaction-monitor'
import {
  isSelectedTransferScope,
  requireSelectedTransferNetwork
} from '../../account/transfer-account-network-selection'
import {
  BackgroundDashTransferController,
  type ActiveDashTransferContext
} from './dash-transfer-controller'

export async function loadActiveDashTransferContext(
  repository: NativeAccountRepository,
  chainId: string
): Promise<ActiveDashTransferContext | null> {
  const active = await readActiveNativeAccount(repository, chainId, 'Dash')
  if (!active) return null
  return Object.freeze({
    chainAccount: active.chainAccount,
    accountIndex: active.account.accountIndex,
    keyDomainSource: active.keyDomain.source
  })
}

export function createDashDerivationClient() {
  return new DashMultichainDerivationClient({ credentials: credentialSession })
}

export function createDashSigner() {
  return new DashMultichainSigningClient({ credentials: credentialSession })
}

export function createBackgroundDashTransferController(
  protocolAssets: readonly AssetDefinitionInput[] = [],
  endpointSettings?: ChainEndpointSettings
): BackgroundDashTransferController {
  const network = resolveDashRuntimeNetworkConfig(DEFAULT_NETWORK, endpointSettings)
  const storageRepository = new IndexedDbStorageV2Repository()
  const chains = createInitialProductChainRegistry(DEFAULT_NETWORK)
  const assets = createAssetRegistry(chains, [
    ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK),
    ...protocolAssets
  ])
  const scheduleMonitor = () =>
    chrome.alarms.create(DASH_TRANSACTION_MONITOR_ALARM, { delayInMinutes: 0.1 })
  const orchestrator = new DashTransferOrchestrator({
    chainId: network.chainId,
    repository: new IndexedDbTransactionRepository(),
    pendingStore: new ChromeSessionDashPendingTransferStore(),
    signer: createDashSigner(),
    rpc: createConfiguredDashInsightClient(DEFAULT_NETWORK, network.rpcUrl),
    derivation: createDashDerivationClient(),
    discovery: new IndexedDbDashDiscoveryRepository(),
    assets,
    canBroadcastSigned: scope => isSelectedTransferScope(storageRepository, scope, 'dash'),
    onPendingBroadcast: scheduleMonitor,
    onMonitoringRequired: scheduleMonitor
  })
  return new BackgroundDashTransferController({
    orchestrator,
    loadActiveContext: async () =>
      requireSelectedTransferNetwork(
        await loadActiveDashTransferContext(storageRepository, network.chainId),
        'dash'
      )
  })
}

export { BackgroundDashTransferController } from './dash-transfer-controller'
