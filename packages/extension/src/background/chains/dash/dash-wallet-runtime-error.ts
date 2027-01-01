import { createDashWalletRuntimeError, type DashWalletRuntimeError } from '@/core/chains/dash'
import { DashRpcError, DashTransactionBuildError } from '@/infrastructure/chains/dash'

export function mapDashWalletRuntimeError(error: unknown): DashWalletRuntimeError {
  if (error instanceof DashTransactionBuildError) {
    return createDashWalletRuntimeError(
      error.code === 'insufficient-funds' ? 'insufficient-funds' : 'invalid-request'
    )
  }
  if (
    error instanceof DashRpcError &&
    (error.code === 'timeout' ||
      error.code === 'network-unavailable' ||
      error.code === 'rate-limited')
  ) {
    return createDashWalletRuntimeError('network-unavailable')
  }
  if (error instanceof Error && /no Dash ChainAccount/i.test(error.message)) {
    return createDashWalletRuntimeError('account-unavailable')
  }
  if (error instanceof Error && /expired/i.test(error.message)) {
    return createDashWalletRuntimeError('expired')
  }
  if (
    error instanceof Error &&
    (/invalid Dash transfer intent/i.test(error.message) ||
      /asset does not match/i.test(error.message) ||
      /fingerprint does not match/i.test(error.message))
  ) {
    return createDashWalletRuntimeError('invalid-request')
  }
  return createDashWalletRuntimeError('request-failed')
}
