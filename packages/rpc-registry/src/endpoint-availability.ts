import {
  DELIST_DELAY_MS,
  RECOVERY_THRESHOLD,
  getProbeIssue,
  isCheckUnavailable,
  type MonitorSnapshot
} from './alert-state'
import { publicRpcEndpoint, type RpcRegistryDocument } from './registry'
import { isMonitoringOnly, resultKey, type ProbeResult } from './types'

const DELIST_AFTER = 3

interface QuarantinedEndpoint {
  url: string
  blockedChecks: string[]
  cleanRounds: number
}

export type EndpointQuarantine = Record<string, QuarantinedEndpoint>

export interface MonitorStatus {
  snapshot: MonitorSnapshot
  quarantine: EndpointQuarantine
}

export interface EndpointAvailabilityChange {
  chainId: string
  targetId: string
  action: 'delisted' | 'relisted'
  checks: string[]
}

export function reconcileStoredAvailability({
  snapshot,
  quarantine
}: MonitorStatus): MonitorStatus {
  const checks = { ...snapshot.checks }
  const ignoredChecks = new Set<string>()
  for (const [key, state] of Object.entries(checks)) {
    if (
      state.check !== 'GetLatestBlock' ||
      !/^Chain tip \d+ is \d+ blocks behind peer RPCs$/.test(state.lastError ?? '')
    )
      continue

    ignoredChecks.add(key)
    checks[key] = {
      ...state,
      consecutiveFailures: 0,
      consecutiveOutages: 0,
      incidentOpen: false,
      outageSince: undefined,
      nextRetryAt: undefined,
      lastSuccessAt: Math.max(state.lastFailureAt ?? 0, state.lastSuccessAt ?? 0),
      lastFailureAt: undefined,
      lastIssueReason: undefined,
      lastError: undefined
    }
  }
  if (ignoredChecks.size === 0) return { snapshot, quarantine }

  const retainedQuarantine: EndpointQuarantine = {}
  for (const [key, entry] of Object.entries(quarantine)) {
    const blockedChecks = entry.blockedChecks.filter(check => !ignoredChecks.has(check))
    if (blockedChecks.length || entry.blockedChecks.length === 0) {
      retainedQuarantine[key] = { ...entry, blockedChecks }
    }
  }
  return { snapshot: { ...snapshot, checks }, quarantine: retainedQuarantine }
}

export function updateEndpointQuarantine(
  registry: RpcRegistryDocument,
  previous: EndpointQuarantine,
  snapshot: MonitorSnapshot,
  results: ProbeResult[]
): { quarantine: EndpointQuarantine; changes: EndpointAvailabilityChange[] } {
  const quarantine: EndpointQuarantine = {}
  const changes: EndpointAvailabilityChange[] = []
  const resultsByEndpoint = new Map<string, ProbeResult[]>()
  for (const result of results) {
    if (isMonitoringOnly(result.check)) continue
    const key = `${result.chainId}:${result.targetId}`
    const matching = resultsByEndpoint.get(key)
    if (matching) matching.push(result)
    else resultsByEndpoint.set(key, [result])
  }

  for (const chain of registry.chains) {
    if (chain.probe !== 'zcash-lightwalletd-grpc-web' && chain.probe !== 'dash-insight') continue
    for (const endpoint of chain.endpoints) {
      if (endpoint.fallback || (chain.probe === 'dash-insight' && chain.endpoints.length === 1))
        continue
      const key = `${chain.id}:${endpoint.id}`
      const current = previous[key]?.url === endpoint.url ? previous[key] : undefined
      const observations = resultsByEndpoint.get(key)
      if (!observations) {
        if (current) quarantine[key] = current
        continue
      }

      const outages = observations
        .filter(result => result.outcome === 'failure')
        .map(resultKey)
        .filter(check => {
          const state = snapshot.checks[check]
          return (
            (state?.consecutiveOutages ?? 0) >= DELIST_AFTER &&
            state.outageSince !== undefined &&
            (state.lastFailureAt ?? 0) - state.outageSince >= DELIST_DELAY_MS
          )
        })
      if (!current && outages.length === 0) continue

      const blockedChecks = [...new Set([...(current?.blockedChecks ?? []), ...outages])]
      const isClean = observations.every(
        result => result.outcome === 'success' && !getProbeIssue(result)
      )
      const cleanRounds = isClean ? (current?.cleanRounds ?? 0) + 1 : 0
      if (
        current &&
        cleanRounds >= RECOVERY_THRESHOLD &&
        blockedChecks.every(
          check => (snapshot.checks[check]?.consecutiveSuccesses ?? 0) >= RECOVERY_THRESHOLD
        ) &&
        !Object.values(snapshot.checks).some(
          state =>
            state.chainId === chain.id &&
            state.targetId === endpoint.id &&
            !isMonitoringOnly(state.check) &&
            isCheckUnavailable(state)
        )
      ) {
        changes.push({
          chainId: chain.id,
          targetId: endpoint.id,
          action: 'relisted',
          checks: blockedChecks
        })
        continue
      }

      quarantine[key] = { url: endpoint.url, blockedChecks, cleanRounds }
      if (!current) {
        changes.push({
          chainId: chain.id,
          targetId: endpoint.id,
          action: 'delisted',
          checks: blockedChecks
        })
      }
    }
  }

  return { quarantine, changes }
}

export function publishRpcRegistry(
  registry: RpcRegistryDocument,
  { snapshot, quarantine }: MonitorStatus
): RpcRegistryDocument {
  const unavailable = new Set(
    Object.values(snapshot.checks)
      .filter(state => !isMonitoringOnly(state.check) && isCheckUnavailable(state))
      .map(state => `${state.chainId}:${state.targetId}`)
  )
  return {
    ...registry,
    chains: registry.chains.map(chain => {
      if (chain.probe !== 'zcash-lightwalletd-grpc-web' && chain.probe !== 'dash-insight')
        return chain
      const endpoints = chain.endpoints.filter(
        endpoint =>
          (chain.probe === 'dash-insight' && chain.endpoints.length === 1) ||
          endpoint.fallback ||
          quarantine[`${chain.id}:${endpoint.id}`]?.url !== endpoint.url
      )
      if (chain.id === 'zcash-mainnet') {
        endpoints.sort(
          (left, right) =>
            Number(unavailable.has(`${chain.id}:${left.id}`)) -
            Number(unavailable.has(`${chain.id}:${right.id}`))
        )
      }
      return { ...chain, endpoints: endpoints.map(publicRpcEndpoint) }
    })
  }
}
