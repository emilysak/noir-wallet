import type { Network } from '@/types'
import { DASH_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import type { AssetDefinitionInput } from '../registry/asset-registry'
import type { ChainDefinitionInput } from '../registry/chain-registry'
import { DASH_CHAIN_IDS } from '../registry/chain-ids'
import { DASH_ADDRESS_SCHEME } from './address'

function dashDefinition(network: Network): ChainDefinitionInput {
  return {
    id: DASH_CHAIN_IDS[network],
    family: 'dash',
    network: { kind: network, name: network },
    displayName: network === 'mainnet' ? 'Dash' : 'Dash Testnet',
    featureFlag: DASH_CHAIN_FEATURE_FLAG,
    capabilities: {
      address: {
        status: 'available',
        addressSchemes: [DASH_ADDRESS_SCHEME],
        derivationSchemes: ['bip44'],
        supportsRotation: false,
        supportsChange: true
      },
      signing: {
        status: 'available',
        transactionFormats: ['psbt-v0'],
        messageFormats: []
      },
      transaction: {
        status: 'available',
        model: 'utxo',
        actions: ['native-transfer']
      }
    }
  }
}

export const dashProductDefinitions = {
  chains: (network: Network) => [dashDefinition(network)],
  assets: (network: Network): readonly AssetDefinitionInput[] => [
    {
      chainId: DASH_CHAIN_IDS[network],
      namespace: 'slip44',
      reference: '5',
      kind: 'native',
      metadata: {
        name: 'Dash',
        symbol: 'DASH',
        decimals: 8
      },
      source: 'bundled',
      verification: 'trusted'
    }
  ]
}
