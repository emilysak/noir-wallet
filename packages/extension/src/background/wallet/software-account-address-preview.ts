import {
  createBuildAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  getBitcoinChainId,
  getDashChainId
} from '@/core/chains/registry'
import { nearImplicitAccountIdFromPublicKey, parseNearPublicKey } from '@/core/chains/near'
import type { KeyringCommandPayload } from '@/core/keyring/ports'
import {
  isSoftwareAccountPathFamily,
  type SoftwareAccountPathFamily
} from '@/core/wallet/software-account-path'
import { softwareAccountPreviewIndexes } from '@/core/wallet/account-index'
import {
  getEvmNetworkConfig,
  getNearNetworkConfig,
  getSolanaNetworkConfig
} from '@/config/networks'
import { readRecord } from '@/core/keyring/protocol/raw-wallet-engine'
import { BackgroundMultichainTransport } from '@/infrastructure/keyring/multichain/background-transport'
import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'

import { credentialSession } from './credential-session'

type PreviewFamily = Exclude<SoftwareAccountPathFamily, 'zcash'>

export function releasedSoftwareAccountFamilies(): ReadonlySet<SoftwareAccountPathFamily> {
  const families = createBuildAddressGatedChainRegistry(
    createInitialProductChainRegistry(DEFAULT_NETWORK)
  )
    .list()
    .map(chain => chain.family)
    .filter(isSoftwareAccountPathFamily)
  return new Set(families)
}

export function readDerivedAddress(
  value: unknown,
  chainId: string
): {
  readonly address: string
  readonly publicKey: string | null
} {
  const account = readRecord(value, 'Preview account')
  if (
    account.chainId !== chainId ||
    !Array.isArray(account.addresses) ||
    account.addresses.length !== 1
  ) {
    throw new Error('Invalid preview account')
  }
  const address = readRecord(account.addresses[0], 'Preview address')
  if (
    typeof address.value !== 'string' ||
    address.value.length === 0 ||
    address.value.length > 256
  ) {
    throw new Error('Invalid preview address')
  }
  if (account.publicKey !== undefined && typeof account.publicKey !== 'string') {
    throw new Error('Invalid preview account')
  }
  return {
    address: address.value,
    publicKey: typeof account.publicKey === 'string' ? account.publicKey : null
  }
}

interface SoftwareDerivation {
  chainId: (network: typeof DEFAULT_NETWORK) => string
  payload: (chainId: string, index: number) => KeyringCommandPayload
  receiveAddress: (derived: ReturnType<typeof readDerivedAddress>) => string
}

const softwareDerivations: Record<PreviewFamily, SoftwareDerivation> = {
  evm: {
    chainId: network => getEvmNetworkConfig(network).chainId,
    payload: (chainId, addressIndex) => ({ family: 'evm', chainId, addressIndex }),
    receiveAddress({ address }) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error('Invalid preview account')
      return address
    }
  },
  bitcoin: {
    chainId: getBitcoinChainId,
    payload: (chainId, accountIndex) => ({
      family: 'bitcoin',
      chainId,
      addressType: 'p2wpkh',
      accountIndex,
      change: false,
      addressIndex: 0
    }),
    receiveAddress: derived => derived.address
  },
  dash: {
    chainId: getDashChainId,
    payload: (chainId, accountIndex) => ({
      family: 'dash',
      chainId,
      accountIndex,
      change: false,
      addressIndex: 0
    }),
    receiveAddress: derived => derived.address
  },
  solana: {
    chainId: network =>
      getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet').chainId,
    payload: (chainId, accountIndex) => ({ family: 'solana', chainId, accountIndex }),
    receiveAddress: derived => derived.address
  },
  near: {
    chainId: network => getNearNetworkConfig(network).chainId,
    payload: (chainId, accountIndex) => ({ family: 'near', chainId, accountIndex }),
    receiveAddress({ address, publicKey }) {
      if (publicKey === null) throw new Error('Invalid preview account')
      const implicit = nearImplicitAccountIdFromPublicKey(parseNearPublicKey(publicKey))
      if (implicit !== address) throw new Error('Invalid preview account')
      return implicit
    }
  }
}

export function softwareDerivation(family: string, network: typeof DEFAULT_NETWORK) {
  if (!Object.prototype.hasOwnProperty.call(softwareDerivations, family))
    throw new Error('Selected network is unavailable')
  const adapter = softwareDerivations[family as PreviewFamily]
  const chainId = adapter.chainId(network)
  return {
    chainId,
    payload: (index: number) => adapter.payload(chainId, index),
    receiveAddress: adapter.receiveAddress
  }
}

export async function previewSoftwareAccountFamilyAddresses(input: {
  readonly walletId: string
  readonly family: PreviewFamily
  readonly indexes: readonly number[]
}): Promise<readonly { readonly index: number; readonly address: string }[]> {
  const indexes = softwareAccountPreviewIndexes(input.indexes)
  const { chainId, payload, receiveAddress } = softwareDerivation(input.family, DEFAULT_NETWORK)
  const binding = await credentialSession.getCredentialBinding(input.walletId)
  const client = new MultichainCommandClient(new BackgroundMultichainTransport(), {
    defaultTimeoutMs: 60_000,
    maxTimeoutMs: 60_000
  })
  try {
    const rows: { index: number; address: string }[] = []
    for (const index of indexes) {
      const derived = await client.execute(
        {
          operation: 'account.derive-public',
          binding,
          payload: payload(index)
        },
        value => readDerivedAddress(value, chainId)
      )
      rows.push({ index, address: receiveAddress(derived) })
    }
    return rows
  } finally {
    await client.destroy().catch(() => undefined)
  }
}
