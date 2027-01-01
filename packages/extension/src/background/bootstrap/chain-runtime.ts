import type { AdapterFamily } from '@/config/multichain-feature-flags'
import type { ChainMonitorPhase, ChainMountBoundary } from '@/core/chains/contracts/lifecycle'
import { defineChainCapabilities } from '@/core/chains/registry/operations'
import { bitcoinRuntime } from '../chains/bitcoin/bitcoin-runtime'
import { evmRuntime } from '../chains/evm/evm-runtime'
import { nearRuntime } from '../chains/near/near-runtime'
import type { FamilyRuntime, RuntimeBindings, RuntimeContext } from '../chains/runtime-bindings'
import { solanaRuntime } from '../chains/solana/solana-runtime'
import { zcashRuntime } from '../chains/zcash/zcash-runtime'
import { dashRuntime } from '../chains/dash/dash-runtime'
import type { DAppSessionScope } from '../dapp/dapp-session-capabilities'

type RegisteredRuntime = FamilyRuntime & { readonly family: AdapterFamily }

export const chainRuntimes = defineChainCapabilities('runtime', {
  zcash: zcashRuntime,
  evm: evmRuntime,
  bitcoin: bitcoinRuntime,
  solana: solanaRuntime,
  near: nearRuntime,
  dash: dashRuntime
} satisfies RuntimeBindings)

export const {
  accounts: zcashAccounts,
  session: zcashSession,
  provisioning: zcashProvisioning,
  cleanup: zcashCleanup,
  networkMetadata: zcashNetworkMetadata
} = chainRuntimes.zcash

export const registeredRuntimes: readonly RegisteredRuntime[] = Object.freeze(
  Object.values(chainRuntimes)
)

export const accountNotifications = registeredRuntimes.flatMap(runtime =>
  runtime.accountNotifications ? [runtime.accountNotifications] : []
)

export function createReceiveTargetSelectors() {
  return Object.fromEntries(
    Object.values(chainRuntimes).flatMap(runtime =>
      'createReceiveTargetSelector' in runtime && runtime.createReceiveTargetSelector
        ? [[runtime.family, runtime.createReceiveTargetSelector()] as const]
        : []
    )
  )
}

export async function runChainMonitor(
  monitor: NonNullable<FamilyRuntime['monitor']>,
  operation: 'init' | 'handleAlarm'
) {
  const current = monitor.current()
  if (!current) return
  try {
    await current[operation]()
  } catch (error) {
    monitor.onError(error)
    if (current !== monitor.current()) return
    try {
      await chrome.alarms.create(monitor.alarm, { delayInMinutes: 0.5 })
    } catch (retryError) {
      monitor.onError(retryError)
    }
  }
}

export function initializeChainMonitors(phase: ChainMonitorPhase) {
  return registeredRuntimes.flatMap(({ monitor }) =>
    monitor?.phase === phase ? [runChainMonitor(monitor, 'init')] : []
  )
}

function configureChainMonitors(phase: ChainMonitorPhase, context: RuntimeContext) {
  for (const { monitor } of registeredRuntimes) {
    if (monitor?.phase === phase) monitor.configure?.(context)
  }
}

export async function reloadChainRuntimes(context: RuntimeContext, cancel: boolean) {
  if (cancel) {
    for (const runtime of registeredRuntimes) {
      if (!runtime.reload) await runtime.controller?.()?.cancelAllAwaitingApprovals()
    }
  }
  for (const runtime of registeredRuntimes) {
    if (runtime.reload) await runtime.reload(context, cancel)
  }
  configureChainMonitors('reload', context)
}

export function mountChainRuntimes(
  context: RuntimeContext,
  hooks: { shield: () => void; swap: () => void; tasks: () => void }
): readonly DAppSessionScope[] {
  const scopesByFamily = new Map<AdapterFamily, readonly DAppSessionScope[]>()
  const bindings: (() => void)[] = []
  const taskBindings: typeof bindings = []
  function mount(boundary: ChainMountBoundary) {
    for (const runtime of registeredRuntimes) {
      if ((runtime.mountBefore ?? 'shield') !== boundary) continue
      const bind = runtime.mount?.(context)
      if (!bind) continue
      const queue = runtime.bindAfterTasks ? taskBindings : bindings
      queue.push(() => {
        const scopes = bind()
        if (scopes) scopesByFamily.set(runtime.family, scopes)
      })
    }
  }

  mount('shield')
  hooks.shield()
  mount('swap')
  hooks.swap()
  configureChainMonitors('startup', context)
  mount('session')
  for (const bind of bindings) bind()
  hooks.tasks()
  for (const bind of taskBindings) bind()
  return registeredRuntimes.flatMap(({ family }) => scopesByFamily.get(family) ?? [])
}
