export const DASH_WALLET_RUNTIME_ERROR_CODES = Object.freeze([
  'unavailable',
  'account-unavailable',
  'expired',
  'invalid-request',
  'network-unavailable',
  'insufficient-funds',
  'request-failed'
] as const)

export type DashWalletRuntimeErrorCode = (typeof DASH_WALLET_RUNTIME_ERROR_CODES)[number]

export interface DashWalletRuntimeError {
  readonly code: DashWalletRuntimeErrorCode
  readonly message: string
}

const ERROR_MESSAGES: Readonly<Record<DashWalletRuntimeErrorCode, string>> = Object.freeze({
  unavailable: 'Dash wallet support is unavailable',
  'account-unavailable': 'The active Account has no Dash account',
  expired: 'The Dash signing request expired',
  'invalid-request': 'The Dash wallet request is invalid',
  'network-unavailable': 'The Dash network is unavailable',
  'insufficient-funds': 'The Dash balance is insufficient',
  'request-failed': 'The Dash wallet request failed'
})

export function createDashWalletRuntimeError(
  code: DashWalletRuntimeErrorCode
): DashWalletRuntimeError {
  return Object.freeze({ code, message: ERROR_MESSAGES[code] })
}
