import {
  isNewWalletFamilyEnabled,
  resolveBitcoinFeatureRuntimePolicy,
  resolveEvmFeatureRuntimePolicy,
  resolveNearFeatureRuntimePolicy,
  resolveSolanaFeatureRuntimePolicy,
  resolveDashFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'
import {
  CHAIN_FAMILY_POLICY,
  privateKeyAdapterFamily,
  type PrivateKeyFamily,
  NEAR_CHAIN_FEATURE_FLAG
} from '@/config/multichain-feature-flags'

export const evmFeatureRuntimePolicy = resolveEvmFeatureRuntimePolicy(
  __ENABLED_CHAIN_FEATURE_FLAGS__
)
export const bitcoinFeatureRuntimePolicy = resolveBitcoinFeatureRuntimePolicy(
  __ENABLED_CHAIN_FEATURE_FLAGS__
)
export const nearBetaEnabled = __ENABLED_CHAIN_FEATURE_FLAGS__.includes(NEAR_CHAIN_FEATURE_FLAG)

export function areSolanaOperationsEnabled(): boolean {
  return resolveSolanaFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled
}

export function areNearOperationsEnabled(): boolean {
  return resolveNearFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled
}

export function areDashOperationsEnabled(): boolean {
  return resolveDashFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled
}

export type EnabledPrivateKeyChainFamily = PrivateKeyFamily

export function resolveEnabledPrivateKeyChainFamily(value: unknown): EnabledPrivateKeyChainFamily {
  const family = privateKeyAdapterFamily(value)
  if (family && isNewWalletFamilyEnabled(family, __ENABLED_CHAIN_FEATURE_FLAGS__)) {
    const keyFamily = CHAIN_FAMILY_POLICY[family].privateKey
    if (keyFamily) return keyFamily
  }
  throw new Error('Private-key chain is not enabled in this build')
}

export function resolveEnabledPrivateKeyExportChainId(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Private-key export chain is invalid')
  const namespace = value.split(':', 1)[0]
  const family = privateKeyAdapterFamily(namespace)
  if (family && namespace === family && value.startsWith(`${namespace}:`)) {
    resolveEnabledPrivateKeyChainFamily(namespace)
  }
  return value
}
