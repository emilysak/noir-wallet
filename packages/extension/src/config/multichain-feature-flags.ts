export type ChainFeatureFlagValue = `chain.${string}`

export const ZCASH_CHAIN_FEATURE_FLAG = 'chain.zcash' as const
export const EVM_CHAIN_FEATURE_FLAG = 'chain.evm' as const
export const BITCOIN_CHAIN_FEATURE_FLAG = 'chain.bitcoin' as const
export const SOLANA_CHAIN_FEATURE_FLAG = 'chain.solana' as const
export const NEAR_CHAIN_FEATURE_FLAG = 'chain.near' as const
export const DASH_CHAIN_FEATURE_FLAG = 'chain.dash' as const
export const CHAIN_FAMILY_POLICY = Object.freeze({
  zcash: {
    flag: ZCASH_CHAIN_FEATURE_FLAG,
    label: 'Zcash',
    namespace: 'bip122',
    rpcProtocol: 'zcash-lightwalletd',
    portfolio: { model: 'shielded', swap: true, publicTransfer: false },
    privateKey: null,
    defaultEnabled: true,
    deferred: false,
    legacy: true,
    managed: true,
    multichainSend: false
  },
  evm: {
    flag: EVM_CHAIN_FEATURE_FLAG,
    quoteDeposit: true,
    label: 'EVM',
    namespace: 'eip155',
    rpcProtocol: 'evm-json-rpc',
    fastRecheck: 'scoped',
    portfolio: { model: 'independent', swap: true, publicTransfer: true },
    privateKey: 'eip155',
    defaultEnabled: true,
    deferred: false,
    legacy: true,
    managed: true,
    multichainSend: true
  },
  bitcoin: {
    flag: BITCOIN_CHAIN_FEATURE_FLAG,
    quoteDeposit: true,
    label: 'Bitcoin',
    fallbackReserveUsd: '1.50',
    namespace: 'bip122',
    rpcProtocol: 'bitcoin-esplora',
    portfolio: { model: 'public', swap: true, publicTransfer: true },
    privateKey: 'bip122',
    defaultEnabled: false,
    deferred: true,
    legacy: true,
    managed: false,
    multichainSend: true
  },
  solana: {
    flag: SOLANA_CHAIN_FEATURE_FLAG,
    quoteDeposit: true,
    label: 'Solana',
    namespace: 'solana',
    rpcProtocol: 'solana-json-rpc',
    fastRecheck: 'global',
    portfolio: { model: 'public', swap: false, publicTransfer: false },
    privateKey: 'solana',
    defaultEnabled: false,
    deferred: true,
    legacy: true,
    managed: false,
    multichainSend: true
  },
  tron: {
    flag: null,
    label: 'TRON',
    namespace: 'tron',
    rpcProtocol: 'tron-http-api',
    portfolio: { model: 'public', swap: false, publicTransfer: false },
    privateKey: null,
    defaultEnabled: false,
    deferred: false,
    legacy: true,
    managed: false,
    multichainSend: false
  },
  near: {
    flag: NEAR_CHAIN_FEATURE_FLAG,
    quoteDeposit: true,
    label: 'NEAR',
    namespace: 'near',
    rpcProtocol: 'near-json-rpc',
    fastRecheck: 'global',
    portfolio: { model: 'embedded', swap: true, publicTransfer: true },
    privateKey: 'near',
    defaultEnabled: true,
    deferred: true,
    legacy: false,
    managed: true,
    multichainSend: true
  },
  dash: {
    flag: DASH_CHAIN_FEATURE_FLAG,
    label: 'Dash',
    namespace: 'bip122',
    rpcProtocol: 'dash-insight',
    portfolio: { model: 'public', swap: false, publicTransfer: true },
    privateKey: null,
    defaultEnabled: false,
    deferred: true,
    legacy: true,
    managed: false,
    multichainSend: true
  }
} as const)

export type ChainFamily = keyof typeof CHAIN_FAMILY_POLICY
export const CHAIN_FAMILIES = Object.freeze(Object.keys(CHAIN_FAMILY_POLICY) as ChainFamily[])
export type AdapterFamily = {
  [Family in ChainFamily]: (typeof CHAIN_FAMILY_POLICY)[Family]['flag'] extends null
    ? never
    : Family
}[ChainFamily]

export function isAdapterFamily(value: unknown): value is AdapterFamily {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(CHAIN_FAMILY_POLICY, value) &&
    CHAIN_FAMILY_POLICY[value as ChainFamily].flag !== null
  )
}

export const ADAPTER_FAMILIES = Object.freeze(CHAIN_FAMILIES.filter(isAdapterFamily))

export function fastRecheckMode(family: unknown) {
  if (!isAdapterFamily(family)) return undefined
  const policy = CHAIN_FAMILY_POLICY[family]
  return 'fastRecheck' in policy ? policy.fastRecheck : undefined
}

export type PrivateKeyFamily = NonNullable<
  (typeof CHAIN_FAMILY_POLICY)[AdapterFamily]['privateKey']
>

export function privateKeyAdapterFamily(value: unknown): AdapterFamily | undefined {
  if (typeof value !== 'string') return undefined
  return ADAPTER_FAMILIES.find(family => CHAIN_FAMILY_POLICY[family].privateKey === value)
}

export const ALL_CHAIN_FEATURE_FLAGS = Object.freeze(
  ADAPTER_FAMILIES.map(family => CHAIN_FAMILY_POLICY[family].flag)
)

export function isChainFamilyEnabled(
  family: string,
  enabledFlags: readonly ChainFeatureFlagValue[]
): boolean {
  return isAdapterFamily(family) && enabledFlags.includes(CHAIN_FAMILY_POLICY[family].flag)
}

export const DEFAULT_ENABLED_CHAIN_FEATURE_FLAGS = Object.freeze(
  ADAPTER_FAMILIES.filter(family => CHAIN_FAMILY_POLICY[family].defaultEnabled).map(
    family => CHAIN_FAMILY_POLICY[family].flag
  )
)

const CHAIN_FEATURE_FLAG_PATTERN = /^chain\.[a-z0-9][a-z0-9.-]*$/

export function isChainFeatureFlag(value: string): value is ChainFeatureFlagValue {
  return CHAIN_FEATURE_FLAG_PATTERN.test(value)
}

function validateAllowedFlags(
  allowedFlags: readonly ChainFeatureFlagValue[]
): ReadonlySet<ChainFeatureFlagValue> {
  const allowed = new Set<ChainFeatureFlagValue>()
  for (const flag of allowedFlags) {
    if (!isChainFeatureFlag(flag)) {
      throw new Error(`Invalid allowed chain feature flag: ${flag}`)
    }
    if (allowed.has(flag)) {
      throw new Error(`Duplicate allowed chain feature flag: ${flag}`)
    }
    allowed.add(flag)
  }
  if (!allowed.has(ZCASH_CHAIN_FEATURE_FLAG)) {
    throw new Error('The Zcash V1 feature flag must always be allowed')
  }
  return allowed
}

export function parseEnabledChainFeatureFlags(
  raw: string | undefined,
  allowedFlags: readonly ChainFeatureFlagValue[]
): readonly ChainFeatureFlagValue[] {
  const allowed = validateAllowedFlags(allowedFlags)
  const requested =
    raw === undefined
      ? DEFAULT_ENABLED_CHAIN_FEATURE_FLAGS.filter(
          flag => flag !== ZCASH_CHAIN_FEATURE_FLAG && allowed.has(flag)
        )
      : raw.trim().length === 0
        ? []
        : raw.split(',').map(value => value.trim())
  const requestedFlags = new Set<ChainFeatureFlagValue>()
  const enabled = new Set<ChainFeatureFlagValue>([ZCASH_CHAIN_FEATURE_FLAG])

  for (const flag of requested) {
    if (!isChainFeatureFlag(flag)) {
      throw new Error(`Invalid enabled chain feature flag: ${flag}`)
    }
    if (!allowed.has(flag)) {
      throw new Error(`Chain feature flag is not releaseable: ${flag}`)
    }
    if (requestedFlags.has(flag)) {
      throw new Error(`Duplicate enabled chain feature flag: ${flag}`)
    }
    requestedFlags.add(flag)
    enabled.add(flag)
  }

  return Object.freeze([...enabled])
}
