import { expect, test } from '@playwright/test'
import { advanceMonitorState, createEmptySnapshot, markNotificationSent } from '../src/alert-state'
import { getMonitorTargets } from '../src/registry'
import { resultKey, type ProbeResult } from '../src/types'

const failures = getMonitorTargets()
  .filter(target => target.probe === 'zcash-lightwalletd-grpc-web')
  .map(
    (target): ProbeResult => ({
      chainId: target.chainId,
      chain: target.chain,
      network: target.network,
      targetId: target.id,
      targetLabel: target.label,
      check: 'GetLatestBlock',
      outcome: 'failure',
      attempts: 3,
      elapsedMs: 8000,
      error: 'Timed out after 8000ms'
    })
  )
const mainnet = failures.filter(item => item.network === 'mainnet')
const testnet = failures.filter(item => item.network === 'testnet')
const minute = 60_000

test('counts distinct nodes per network and groups interfaces without counting latency or retries', () => {
  const observations: ProbeResult[] = [
    ...testnet,
    mainnet[0],
    { ...mainnet[0], check: 'GetAddressUtxos' },
    { ...mainnet[0], check: 'GetMempoolStream' },
    { ...mainnet[4], outcome: 'success', attempts: 1, elapsedMs: 3000 },
    { ...mainnet[5], outcome: 'success', attempts: 2, elapsedMs: 100 }
  ]
  const first = advanceMonitorState(createEmptySnapshot(), observations, 1)
  expect(first.notifications).toMatchObject([
    { chainId: 'zcash-testnet', kind: 'opened', level: 'CRITICAL', failed: 1 },
    {
      chainId: 'zcash-mainnet',
      kind: 'opened',
      level: 'WARN',
      failed: 1,
      counts: { rpc: 1, bonsai: 1, mempool: 1 }
    }
  ])
})

test('retries unsent alerts, escalates immediately and reminds every minute until recovery', () => {
  const outage = mainnet.slice(0, 4)
  const initial = advanceMonitorState(createEmptySnapshot(), outage, 0)
  const retry = advanceMonitorState(initial.snapshot, outage, 2)
  expect(retry.notifications[0].kind).toBe('opened')
  let snapshot = markNotificationSent(retry.snapshot, retry.notifications[0], 2)
  const escalation = advanceMonitorState(snapshot, mainnet.slice(4, 6), 3)
  expect(escalation.notifications).toMatchObject([{ kind: 'escalated', level: 'ERROR', failed: 6 }])
  snapshot = markNotificationSent(escalation.snapshot, escalation.notifications[0], 3)
  const early = advanceMonitorState(snapshot, outage, minute + 2)
  expect(early.notifications).toEqual([])
  const reminder = advanceMonitorState(early.snapshot, outage, minute + 3)
  expect(reminder.notifications[0].kind).toBe('reminder')
  snapshot = markNotificationSent(reminder.snapshot, reminder.notifications[0], minute + 3)
  const healthy = mainnet
    .slice(0, 6)
    .map(item => ({ ...item, outcome: 'success' as const, attempts: 1, elapsedMs: 100 }))
  const partial = advanceMonitorState(snapshot, healthy.slice(1), 2 * minute + 3)
  expect(partial.notifications).toMatchObject([{ kind: 'reminder', failed: 1 }])
  const once = advanceMonitorState(partial.snapshot, healthy, 3 * minute)
  expect(once.notifications).toEqual([])
  const unrelated = advanceMonitorState(once.snapshot, [healthy[1]], 3 * minute + 5)
  expect(unrelated.notifications).toEqual([])
  const recovered = advanceMonitorState(unrelated.snapshot, [healthy[0]], 4 * minute)
  expect(recovered.notifications).toMatchObject([{ kind: 'recovery', failed: 0 }])
  snapshot = markNotificationSent(recovered.snapshot, recovered.notifications[0], 4 * minute)
  expect(advanceMonitorState(snapshot, healthy, 5 * minute).notifications).toEqual([])
})

test('alerts on a total outage without waiting for a second round', () => {
  const { notifications } = advanceMonitorState(createEmptySnapshot(), mainnet, 1)
  expect(notifications).toMatchObject([
    { kind: 'opened', level: 'CRITICAL', failed: mainnet.length }
  ])
})

test('keeps the retry deadline when a full check starts before the next reminder', () => {
  const outage = [mainnet[0]]
  const initial = advanceMonitorState(createEmptySnapshot(), outage, 20_000, undefined, 0)
  const snapshot = markNotificationSent(initial.snapshot, initial.notifications[0], 0)
  const early = advanceMonitorState(snapshot, outage, 59_000, undefined, 50_000)
  expect(early.notifications).toEqual([])
  expect(early.snapshot.checks[resultKey(mainnet[0])].nextRetryAt).toBe(minute)
  const due = advanceMonitorState(early.snapshot, outage, 61_000, undefined, minute)
  expect(due.notifications).toMatchObject([{ kind: 'reminder', failed: 1 }])
  expect(due.snapshot.checks[resultKey(mainnet[0])].nextRetryAt).toBe(2 * minute)
})

test('rechecks failures every minute and requires fresh evidence to stop checking', () => {
  const failure = mainnet[0]
  const key = resultKey(failure)
  let snapshot = createEmptySnapshot()
  for (const time of [0, 1, 10, 60]) {
    snapshot = advanceMonitorState(snapshot, [failure], time * minute).snapshot
    expect(snapshot.checks[key].nextRetryAt).toBe((time + 1) * minute)
  }
  const healthy = { ...failure, outcome: 'success' as const, attempts: 1, elapsedMs: 100 }
  snapshot = advanceMonitorState(snapshot, [healthy], 61 * minute).snapshot
  expect(snapshot.checks[key].nextRetryAt).toBe(62 * minute)
  snapshot = advanceMonitorState(
    snapshot,
    [{ ...failure, outcome: 'skipped' }],
    62 * minute
  ).snapshot
  expect(snapshot.checks[key].nextRetryAt).toBe(63 * minute)
  snapshot = advanceMonitorState(snapshot, [healthy], 63 * minute).snapshot
  expect(snapshot.checks[key].nextRetryAt).toBeUndefined()
})
