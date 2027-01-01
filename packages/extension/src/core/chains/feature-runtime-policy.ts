import {
  privateKeyAdapterFamily,
  isChainFamilyEnabled,
  type ChainFeatureFlagValue
} from '@/config/multichain-feature-flags'

export interface EvmFeatureRuntimePolicy {
  readonly newOperationsEnabled: boolean
  readonly transactionRecoveryEnabled: true
}

export function resolveEvmFeatureRuntimePolicy(
  enabledFlags: readonly ChainFeatureFlagValue[]
): EvmFeatureRuntimePolicy {
  return Object.freeze({
    newOperationsEnabled: isChainFamilyEnabled('evm', enabledFlags),
    transactionRecoveryEnabled: true
  })
}

export interface BitcoinFeatureRuntimePolicy {
  readonly newOperationsEnabled: boolean
  readonly transactionRecoveryEnabled: true
}

export function resolveBitcoinFeatureRuntimePolicy(
  enabledFlags: readonly ChainFeatureFlagValue[]
): BitcoinFeatureRuntimePolicy {
  return Object.freeze({
    newOperationsEnabled: isChainFamilyEnabled('bitcoin', enabledFlags),
    transactionRecoveryEnabled: true
  })
}

export interface SolanaFeatureRuntimePolicy {
  readonly newOperationsEnabled: boolean
}

export function resolveSolanaFeatureRuntimePolicy(
  enabledFlags: readonly ChainFeatureFlagValue[]
): SolanaFeatureRuntimePolicy {
  return Object.freeze({
    newOperationsEnabled: isChainFamilyEnabled('solana', enabledFlags)
  })
}

export interface NearFeatureRuntimePolicy {
  readonly newOperationsEnabled: boolean
}

export function resolveNearFeatureRuntimePolicy(
  enabledFlags: readonly ChainFeatureFlagValue[]
): NearFeatureRuntimePolicy {
  return Object.freeze({
    newOperationsEnabled: isChainFamilyEnabled('near', enabledFlags)
  })
}

export interface DashFeatureRuntimePolicy {
  readonly newOperationsEnabled: boolean
  readonly transactionRecoveryEnabled: true
}

export function resolveDashFeatureRuntimePolicy(
  enabledFlags: readonly ChainFeatureFlagValue[]
): DashFeatureRuntimePolicy {
  return Object.freeze({
    newOperationsEnabled: isChainFamilyEnabled('dash', enabledFlags),
    transactionRecoveryEnabled: true
  })
}

export function isNewWalletFamilyEnabled(
  family: string,
  enabledFlags: readonly ChainFeatureFlagValue[]
): boolean {
  return isChainFamilyEnabled(privateKeyAdapterFamily(family) ?? family, enabledFlags)
}

export function areNewHardwareWalletFamiliesEnabled(
  families: readonly string[],
  enabledFlags: readonly ChainFeatureFlagValue[]
): boolean {
  return (
    families.length > 0 && families.every(family => isNewWalletFamilyEnabled(family, enabledFlags))
  )
}
