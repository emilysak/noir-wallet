export const DASH_GENESIS_HASHES: Record<string, string> = {
  'bip122:00000ffd590b1485b3caadc19b22e637':
    '00000ffd590b1485b3caadc19b22e6379c733355108f107a430458cdf3407ab6',
  'bip122:00000bafbc94add76cb75e2ec9289483':
    '00000bafbc94add76cb75e2ec92894837288a481e5c005f6563d91623bf8bc2c'
}

export const DASH_CHECKS = ['DashGenesis', 'DashTip'] as const

export const BONSAI_CHECKS = [
  'GetLightdInfo',
  'GetAddressUtxos',
  'GetTaddressTransactions'
] as const

export const PRIVATE_MAINNET = 'zcash-mainnet-private'

export function probeErrorReason(message?: string): string | undefined {
  return message?.match(
    /^(?:HTTP \d+|gRPC status \d+|(?:First message timed out|Timed out) after \d+ms)/
  )?.[0]
}

export const CHECK_NAMES = [
  'GetLatestBlock',
  'GetBlockRange',
  'GetBlock',
  'GetTreeState',
  'GetTransaction',
  'GetTaddressTxids',
  'GetAddressUtxosStream',
  'GetMempoolStream',
  'GetSubtreeRoots',
  ...BONSAI_CHECKS,
  ...DASH_CHECKS
] as const

export type CheckName = (typeof CHECK_NAMES)[number]
export function isBonsaiCheck(check: CheckName): boolean {
  return BONSAI_CHECKS.some(method => method === check)
}

export function isMonitoringOnly(check: CheckName): boolean {
  return check === 'GetMempoolStream' || isBonsaiCheck(check)
}

export type ProbeOutcome = 'success' | 'failure' | 'skipped'
export const SUBTREE_POOLS = ['sapling', 'orchard', 'ironwood'] as const
export type SubtreePool = (typeof SUBTREE_POOLS)[number]

export interface ProbeAttempt {
  outcome: Exclude<ProbeOutcome, 'skipped'>
  elapsedMs: number
  firstMessageMs?: number
  error?: string
}

export interface RpcTarget {
  chainId: string
  chain: string
  network: string
  probe: 'zcash-lightwalletd-grpc-web' | 'dash-insight'
  id: string
  label: string
  url: string
}

export interface ProbeResult {
  chainId: string
  chain: string
  network: string
  targetId: string
  targetLabel: string
  check: CheckName
  pool?: SubtreePool
  fullHistory?: boolean
  outcome: ProbeOutcome
  attempts: number
  attemptDetails?: ProbeAttempt[]
  elapsedMs: number
  firstMessageMs?: number
  error?: string
  observedHeight?: number
  rootCount?: number
}

export type ProbeCheck = Pick<ProbeResult, 'check' | 'pool' | 'fullHistory'>

export function resultKey(result: ProbeCheck & Pick<ProbeResult, 'chainId' | 'targetId'>): string {
  const key = `${result.chainId}:${result.targetId}:${result.check}`
  const poolKey = result.pool && result.pool !== 'ironwood' ? `${key}:${result.pool}` : key
  return result.fullHistory ? `${poolKey}:history` : poolKey
}
