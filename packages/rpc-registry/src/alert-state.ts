import { getMonitorTargets } from './registry'
import {
  PRIVATE_MAINNET,
  isBonsaiCheck,
  isMonitoringOnly,
  resultKey,
  type CheckName,
  type ProbeResult,
  type RpcTarget,
  type SubtreePool
} from './types'

export const RECOVERY_THRESHOLD = 2
export const DELIST_DELAY_MS = 10 * 60_000
export const RETRY_INTERVAL_MS = 60_000
const TARGETS = getMonitorTargets()

const SLOW_AFTER_MS: Record<CheckName, number> = {
  DashGenesis: 2_000,
  DashTip: 2_000,
  GetLatestBlock: 2_000,
  GetBlockRange: 3_000,
  GetBlock: 3_000,
  GetTreeState: 3_000,
  GetTransaction: 3_000,
  GetTaddressTxids: 3_000,
  GetAddressUtxosStream: 5_000,
  GetMempoolStream: Infinity,
  GetLightdInfo: 2_000,
  GetAddressUtxos: 5_000,
  GetTaddressTransactions: 3_000,
  GetSubtreeRoots: 5_000
}

type IncidentSeverity = 'unavailable' | 'degraded'
type ProbeIssueReason = 'high_latency' | 'retry_succeeded' | 'check_failed'

export interface CheckState {
  chainId: string
  chain: string
  network: string
  targetId: string
  targetLabel: string
  check: CheckName
  pool?: SubtreePool
  fullHistory?: boolean
  consecutiveFailures: number
  consecutiveOutages?: number
  consecutiveSuccesses: number
  incidentOpen: boolean
  outageSince?: number
  nextRetryAt?: number
  lastSuccessAt?: number
  lastFailureAt?: number
  lastSkippedAt?: number
  lastElapsedMs?: number
  lastFirstMessageMs?: number
  lastAttempts?: number
  lastRootCount?: number
  lastIssueReason?: ProbeIssueReason
  lastError?: string
  lastHeight?: number
}

export interface MonitorSnapshot {
  version: 2
  checks: Record<string, CheckState>
  pools?: Record<string, { level: AlertLevel; lastAlertAt: number }>
  lastScheduledTime?: number
}

const LEVELS = ['WARN', 'ERROR', 'CRITICAL'] as const
type AlertLevel = (typeof LEVELS)[number]
type NotificationKind = 'opened' | 'escalated' | 'reminder' | 'recovery'

export interface PlannedNotification {
  kind: NotificationKind
  chainId: string
  level: AlertLevel
  total: number
  failed: number
  counts: { rpc: number; bonsai: number; mempool: number }
  items: CheckState[]
}

export interface StateTransition {
  snapshot: MonitorSnapshot
  notifications: PlannedNotification[]
}

export function createEmptySnapshot(): MonitorSnapshot {
  return { version: 2, checks: {} }
}

export function isCheckUnavailable(state: CheckState | undefined): boolean {
  return (state?.lastFailureAt ?? -1) > (state?.lastSuccessAt ?? -1)
}

export function parseStoredSnapshot(value: unknown): MonitorSnapshot {
  if (!value || typeof value !== 'object') return createEmptySnapshot()
  const candidate = value as Partial<MonitorSnapshot>
  if (candidate.version !== 2 || !candidate.checks || typeof candidate.checks !== 'object') {
    return createEmptySnapshot()
  }
  return cloneSnapshot(candidate as MonitorSnapshot)
}

export function advanceMonitorState(
  previous: MonitorSnapshot,
  results: ProbeResult[],
  now: number,
  configured: RpcTarget[] = TARGETS,
  startedAt = now
): StateTransition {
  const snapshot = cloneSnapshot(previous)
  const nextRoundAt = startedAt + RETRY_INTERVAL_MS

  for (const result of results) {
    const key = resultKey(result)
    const state = snapshot.checks[key] ?? createCheckState(result)
    snapshot.checks[key] = state
    state.chainId = result.chainId
    state.chain = result.chain
    state.network = result.network
    state.targetId = result.targetId
    state.targetLabel = result.targetLabel
    state.check = result.check
    state.pool = result.pool
    state.fullHistory = result.fullHistory
    const nextRetryAt =
      state.nextRetryAt !== undefined && state.nextRetryAt > startedAt
        ? Math.min(state.nextRetryAt, nextRoundAt)
        : nextRoundAt
    if (result.outcome === 'skipped') {
      state.lastSkippedAt = now
      if (state.nextRetryAt !== undefined) state.nextRetryAt = nextRetryAt
      continue
    }
    state.lastSkippedAt = undefined
    state.lastElapsedMs = result.elapsedMs
    state.lastFirstMessageMs = result.firstMessageMs
    state.lastAttempts = result.attempts
    state.lastRootCount = result.rootCount
    if (result.observedHeight !== undefined || result.check === 'GetLightdInfo') {
      state.lastHeight = result.observedHeight
    }

    const issue = getProbeIssue(result)
    if (result.outcome === 'success') {
      state.lastSuccessAt = now
      state.outageSince = undefined
    }
    if (!issue) {
      state.consecutiveFailures = 0
      state.consecutiveOutages = 0
      state.consecutiveSuccesses += 1

      if (state.consecutiveSuccesses >= RECOVERY_THRESHOLD) {
        state.incidentOpen = false
        state.lastError = undefined
        state.lastIssueReason = undefined
      }
      state.nextRetryAt = state.incidentOpen ? nextRoundAt : undefined
    } else {
      state.lastFailureAt = now
      state.lastIssueReason = issue.reason
      state.lastError = issue.error
      state.consecutiveSuccesses = 0
      state.consecutiveFailures += 1
      state.consecutiveOutages =
        issue.severity === 'unavailable' && result.error !== 'HTTP 429'
          ? (state.consecutiveOutages ?? state.consecutiveFailures - 1) + 1
          : 0

      if (result.outcome === 'failure') {
        if (state.consecutiveOutages === 1 || state.outageSince === undefined)
          state.outageSince = now
        state.incidentOpen = true
      }
      state.nextRetryAt = nextRetryAt
    }
  }

  return {
    snapshot,
    notifications: planNotifications(snapshot, results, startedAt, configured)
  }
}

export function getProbeIssue(
  result: ProbeResult
): { severity: IncidentSeverity; reason: ProbeIssueReason; error: string } | undefined {
  if (result.outcome === 'failure') {
    return {
      severity: 'unavailable',
      reason: 'check_failed',
      error: result.error ?? 'Unknown RPC failure'
    }
  }
  const retryError = result.attemptDetails?.find(attempt => attempt.outcome === 'failure')?.error
  const limitMs = SLOW_AFTER_MS[result.check]
  if (result.attempts > 1) {
    return {
      severity: 'degraded',
      reason: 'retry_succeeded',
      error: `Succeeded after retry${retryError ? `: ${retryError}` : ''}`
    }
  }
  if (result.elapsedMs >= limitMs) {
    return {
      severity: 'degraded',
      reason: 'high_latency',
      error: `High latency: ${result.elapsedMs}ms (threshold ${limitMs}ms)`
    }
  }
}

export function markNotificationSent(
  previous: MonitorSnapshot,
  notification: PlannedNotification,
  startedAt: number
): MonitorSnapshot {
  const pools = { ...previous.pools }
  if (notification.kind === 'recovery') delete pools[notification.chainId]
  else pools[notification.chainId] = { level: notification.level, lastAlertAt: startedAt }
  return { ...previous, pools }
}

function distinctNodes(states: CheckState[]): number {
  return new Set(states.map(state => state.targetId)).size
}

function planNotifications(
  snapshot: MonitorSnapshot,
  results: ProbeResult[],
  now: number,
  configured: RpcTarget[]
): PlannedNotification[] {
  const notifications: PlannedNotification[] = []
  for (const chainId of new Set(results.map(result => result.chainId))) {
    const targets = new Set(
      configured.filter(target => target.chainId === chainId).map(target => target.id)
    )
    const states = Object.values(snapshot.checks).filter(
      state => state.chainId === chainId && targets.has(state.targetId)
    )
    const items = states.filter(isCheckUnavailable)
    const failed = distinctNodes(items)
    const previous = snapshot.pools?.[chainId]
    const privateOrigin = chainId === PRIVATE_MAINNET
    const level =
      !privateOrigin && failed === targets.size ? 'CRITICAL' : failed >= 6 ? 'ERROR' : 'WARN'
    let kind: NotificationKind
    if (failed === 0) {
      if (!previous || states.some(state => state.incidentOpen)) continue
      kind = 'recovery'
    } else if (!previous) {
      kind = 'opened'
    } else if (LEVELS.indexOf(level) > LEVELS.indexOf(previous.level)) {
      kind = 'escalated'
    } else if (now - previous.lastAlertAt >= RETRY_INTERVAL_MS) {
      kind = 'reminder'
    } else continue
    const counts = {
      rpc: distinctNodes(items.filter(item => !isMonitoringOnly(item.check))),
      bonsai: distinctNodes(items.filter(item => isBonsaiCheck(item.check))),
      mempool: distinctNodes(items.filter(item => item.check === 'GetMempoolStream'))
    }
    notifications.push({ kind, chainId, level, total: targets.size, failed, counts, items })
  }
  return notifications
}

function createCheckState(result: ProbeResult): CheckState {
  return {
    chainId: result.chainId,
    chain: result.chain,
    network: result.network,
    targetId: result.targetId,
    targetLabel: result.targetLabel,
    check: result.check,
    consecutiveFailures: 0,
    consecutiveSuccesses: 0,
    incidentOpen: false
  }
}

function cloneSnapshot(snapshot: MonitorSnapshot): MonitorSnapshot {
  return {
    ...snapshot,
    checks: Object.fromEntries(
      Object.entries(snapshot.checks).map(([key, state]) => [key, { ...state }])
    )
  }
}
