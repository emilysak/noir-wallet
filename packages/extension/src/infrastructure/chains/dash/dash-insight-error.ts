export const DASH_RPC_ERROR_CODES = Object.freeze([
  'network-unavailable',
  'timeout',
  'rate-limited',
  'unauthorized',
  'not-found',
  'invalid-response',
  'chain-mismatch',
  'cancelled',
  'rpc-error'
] as const)

export type DashRpcErrorCode = (typeof DASH_RPC_ERROR_CODES)[number]

export class DashRpcError extends Error {
  readonly code: DashRpcErrorCode

  constructor(code: DashRpcErrorCode, message: string) {
    super(message)
    this.name = 'DashRpcError'
    this.code = code
  }
}
