import { resolveChainIconAlias } from '@/lib/chain-icon'
import { detectZcashAddressType } from '@/lib/zcash-memo'
import { resolveEvmChainIconAlias } from '@/config/icons'
import type { FundingSource } from '@/types'
import { isFundingSource } from '@/core/zcash/address'
import { getAccountAddress } from '@/core/chains/registry/addresses'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import type {
  AccountNetworkAddressView,
  AccountNetworkView,
  getIncognito
} from '@/services/account/account-networks-client'
import type { SetupStatus } from '@/store/incognito-setup-store'

export function accountNetworkLabel(network: AccountNetworkView): string {
  if (network.chain.family === 'zcash') return 'Zcash'
  if (network.chain.family === 'bitcoin') return 'Bitcoin'
  if (network.chain.family === 'dash') return 'Dash'
  return network.chain.displayName
}

export function accountNetworkIconChain(network: AccountNetworkView): string {
  if (network.chain.family === 'evm') return resolveEvmChainIconAlias(network.chain.id)
  return resolveChainIconAlias(network.chain.family, network.chain.displayName)
}

export function zcashSettingsPath(walletId: string, accountId: string): string {
  return `/zcash-settings?${new URLSearchParams({ walletId, accountId })}`
}

export function addIncognitoNetworkPath(
  walletId: string,
  accountId: string,
  add: AccountNetworkFamily
): string {
  return `/account-networks?${new URLSearchParams({ walletId, accountId, add })}`
}

export function incognitoPresentation(
  incognito: ReturnType<typeof getIncognito>,
  status: SetupStatus | 'unsupported',
  cached = false
) {
  const hasAddress = incognito.networks.length > 0
  const enabled = incognito.requiresBinding
    ? hasAddress
    : incognito.canSetup && (cached || status === 'complete')
  return {
    enabled,
    showAddresses: enabled && hasAddress,
    canStartSetup:
      incognito.canSetup && !enabled && (status === 'available' || status === 'complete')
  }
}

export const zcashFundingLabels: Readonly<Record<FundingSource, string>> = {
  transparent: 'Transparent',
  shielded: 'Shield',
  bonsai: 'Quantum-Safe'
}

export const bonsaiFundingLabels = { ...zcashFundingLabels, transparent: 'Legacy' }

export function publicZcashSource(value: string | null) {
  return isFundingSource(value) && value !== 'shielded' ? value : undefined
}

export const publicZcashSchemes = {
  transparent: 'zcash-transparent-p2pkh',
  bonsai: 'zcash-bonsai'
} as const satisfies Record<Exclude<FundingSource, 'shielded'>, string>

export function zcashAddressSource(address: AccountNetworkAddressView) {
  if (!address.scheme.startsWith('zcash-')) return undefined
  return detectZcashAddressType(address.value)
}

export function accountNetworkAddressLabel(
  network: AccountNetworkView,
  address: AccountNetworkAddressView,
  labels = zcashFundingLabels
): string {
  const source = zcashAddressSource(address)
  if (source) return labels[source]
  if (network.chain.family === 'bitcoin') {
    switch (address.scheme) {
      case 'bitcoin-p2pkh':
        return 'Legacy'
      case 'bitcoin-p2sh-p2wpkh':
        return 'Nested SegWit'
      case 'bitcoin-p2wpkh':
        return 'Native SegWit'
      case 'bitcoin-p2tr':
        return 'Taproot'
    }
  }
  if (address.privacy === 'shielded') return 'shielded'
  if (address.privacy === 'transparent') return 'transparent'
  return 'mixed'
}

export function receivingAddresses(
  network: AccountNetworkView | null | undefined,
  bonsai: string | undefined,
  legacyExpanded = true,
  preferredScheme?: AccountNetworkAddressView['scheme']
) {
  const storedAddresses = [...(network?.addresses ?? [])]
  const selectedNearAddress =
    network?.chain.family === 'near' ? getAccountAddress(network) : undefined
  const addresses = selectedNearAddress ? [selectedNearAddress] : storedAddresses
  const quantumSafe = network?.chain.family === 'zcash' && bonsai
  if (network?.chain.family === 'zcash')
    addresses.sort(
      (left, right) => Number(right.privacy === 'shielded') - Number(left.privacy === 'shielded')
    )
  if (quantumSafe)
    addresses.unshift({
      value: quantumSafe,
      scheme: publicZcashSchemes.bonsai,
      privacy: 'transparent',
      preferredForReceive: true
    })
  const preferredAddress = addresses.find(address => address.scheme === preferredScheme)
  const canToggleLegacy =
    Boolean(quantumSafe) &&
    preferredScheme !== publicZcashSchemes.transparent &&
    addresses.some(address => address.scheme === publicZcashSchemes.transparent)
  const visible =
    canToggleLegacy && !legacyExpanded
      ? addresses.filter(address => address.scheme !== publicZcashSchemes.transparent)
      : addresses
  return {
    addresses: preferredAddress
      ? [preferredAddress, ...visible.filter(address => address !== preferredAddress)]
      : visible,
    preferredAddress,
    legacyToggleAddress: canToggleLegacy ? quantumSafe : undefined
  }
}

export interface AccountNetworkDisplayGroup {
  readonly id: string
  readonly family: string
  readonly displayName: string
  readonly networks: readonly AccountNetworkView[]
  readonly addresses: readonly AccountNetworkAddressView[]
}

function evmAddressKey(network: AccountNetworkView): string {
  return network.addresses
    .map(address => address.value.toLowerCase())
    .sort()
    .join(':')
}

export function groupAccountNetworksForDisplay(
  networks: readonly AccountNetworkView[]
): readonly AccountNetworkDisplayGroup[] {
  const groups: AccountNetworkDisplayGroup[] = []
  const evmGroups = new Map<string, AccountNetworkDisplayGroup>()

  for (const network of networks) {
    if (network.chain.family !== 'evm') {
      groups.push(
        Object.freeze({
          id: network.chain.id,
          family: network.chain.family,
          displayName: accountNetworkLabel(network),
          networks: Object.freeze([network]),
          addresses: network.addresses
        })
      )
      continue
    }

    const key = evmAddressKey(network)
    const existing = evmGroups.get(key)
    if (existing) {
      const merged = Object.freeze({
        ...existing,
        networks: Object.freeze([...existing.networks, network])
      })
      evmGroups.set(key, merged)
      groups[groups.indexOf(existing)] = merged
      continue
    }

    const group = Object.freeze({
      id: `evm:${key}`,
      family: 'evm',
      displayName: 'EVM',
      networks: Object.freeze([network]),
      addresses: network.addresses
    })
    evmGroups.set(key, group)
    groups.push(group)
  }

  return Object.freeze(groups)
}
