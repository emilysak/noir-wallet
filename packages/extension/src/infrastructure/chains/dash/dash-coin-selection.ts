export const DASH_DUST_DUFFS = 5460n
export const DASH_MAXIMUM_SELECTION_UTXOS = 200
// A relay quote above this rate, or dust absorbed into fees above this effective rate, is unsafe.
export const DASH_MAX_FEE_DUFFS_PER_BYTE = 100
export const DASH_P2PKH_INPUT_BYTES = 148
export const DASH_OUTPUT_BYTES = 34
export const DASH_TX_OVERHEAD_BYTES = 10

export interface DashSpendableUtxo {
  readonly transactionId: string
  readonly outputIndex: number
  readonly valueDuffs: string
  readonly scriptPubKey: string
  readonly address: string
  readonly change: boolean
  readonly addressIndex: number
  readonly confirmations: number
}

export interface DashCoinSelection {
  readonly inputs: readonly DashSpendableUtxo[]
  readonly amountDuffs: string
  readonly feeDuffs: string
  readonly changeDuffs: string
  readonly maximum: boolean
}

export class DashTransactionBuildError extends Error {
  readonly code:
    | 'insufficient-funds'
    | 'dust-output'
    | 'invalid-request'
    | 'fee-estimate-unavailable'
    | 'fee-policy-exceeded'

  constructor(code: DashTransactionBuildError['code'], message: string) {
    super(message)
    this.name = 'DashTransactionBuildError'
    this.code = code
  }
}

export function estimateDashTransactionBytes(inputCount: number, outputCount: number): number {
  if (
    !Number.isSafeInteger(inputCount) ||
    !Number.isSafeInteger(outputCount) ||
    inputCount < 1 ||
    outputCount < 1
  ) {
    throw new DashTransactionBuildError('invalid-request', 'Invalid Dash transaction size')
  }
  return (
    DASH_TX_OVERHEAD_BYTES + inputCount * DASH_P2PKH_INPUT_BYTES + outputCount * DASH_OUTPUT_BYTES
  )
}

export function estimateDashFeeDuffs(
  inputCount: number,
  outputCount: number,
  feeDuffsPerByte: number
): bigint {
  if (!Number.isSafeInteger(feeDuffsPerByte) || feeDuffsPerByte <= 0) {
    throw new DashTransactionBuildError('fee-estimate-unavailable', 'Dash fee rate is unavailable')
  }
  if (feeDuffsPerByte > DASH_MAX_FEE_DUFFS_PER_BYTE) {
    throw new DashTransactionBuildError('fee-policy-exceeded', 'Dash fee rate exceeds policy limit')
  }
  return BigInt(estimateDashTransactionBytes(inputCount, outputCount)) * BigInt(feeDuffsPerByte)
}

function parseAmount(value: string, label: string): bigint {
  if (!/^[1-9][0-9]*$/.test(value)) {
    throw new DashTransactionBuildError('invalid-request', `Invalid ${label}`)
  }
  return BigInt(value)
}

function compareUtxos(left: DashSpendableUtxo, right: DashSpendableUtxo): number {
  const delta = BigInt(right.valueDuffs) - BigInt(left.valueDuffs)
  if (delta !== 0n) return delta > 0n ? 1 : -1
  if (left.transactionId !== right.transactionId) {
    return left.transactionId < right.transactionId ? -1 : 1
  }
  return left.outputIndex - right.outputIndex
}

export function selectDashCoins(input: {
  readonly utxos: readonly DashSpendableUtxo[]
  readonly amountDuffs: string
  readonly feeDuffsPerByte: number
  readonly maximum?: boolean
}): DashCoinSelection {
  const spendable = input.utxos
    .filter(utxo => utxo.confirmations >= 1)
    .slice()
    .sort(compareUtxos)
  if (spendable.length === 0) {
    throw new DashTransactionBuildError('insufficient-funds', 'No confirmed Dash UTXOs')
  }
  if (spendable.length > DASH_MAXIMUM_SELECTION_UTXOS) {
    if (input.maximum === true) {
      throw new DashTransactionBuildError(
        'invalid-request',
        'Dash Max exceeds the UTXO selection limit'
      )
    }
    spendable.length = DASH_MAXIMUM_SELECTION_UTXOS
  }
  const total = spendable.reduce((sum, utxo) => sum + BigInt(utxo.valueDuffs), 0n)
  if (input.maximum === true) {
    const fee = estimateDashFeeDuffs(spendable.length, 1, input.feeDuffsPerByte)
    const amount = total - fee
    if (amount < DASH_DUST_DUFFS) {
      throw new DashTransactionBuildError('insufficient-funds', 'Dash maximum is below dust')
    }
    return Object.freeze({
      inputs: Object.freeze(spendable),
      amountDuffs: amount.toString(),
      feeDuffs: fee.toString(),
      changeDuffs: '0',
      maximum: true
    })
  }

  const amount = parseAmount(input.amountDuffs, 'Dash amount')
  if (amount < DASH_DUST_DUFFS) {
    throw new DashTransactionBuildError('dust-output', 'Dash amount is below dust')
  }
  const selected: DashSpendableUtxo[] = []
  let selectedValue = 0n
  let feePolicyExceeded = false
  for (const utxo of spendable) {
    selected.push(utxo)
    selectedValue += BigInt(utxo.valueDuffs)
    const withChangeFee = estimateDashFeeDuffs(selected.length, 2, input.feeDuffsPerByte)
    const withoutChangeFee = estimateDashFeeDuffs(selected.length, 1, input.feeDuffsPerByte)
    if (selectedValue >= amount + withChangeFee) {
      const change = selectedValue - amount - withChangeFee
      if (change >= DASH_DUST_DUFFS) {
        return Object.freeze({
          inputs: Object.freeze(selected),
          amountDuffs: amount.toString(),
          feeDuffs: withChangeFee.toString(),
          changeDuffs: change.toString(),
          maximum: false
        })
      }
    }
    if (selectedValue >= amount + withoutChangeFee) {
      const fee = selectedValue - amount
      if (
        fee >
        BigInt(estimateDashTransactionBytes(selected.length, 1)) *
          BigInt(DASH_MAX_FEE_DUFFS_PER_BYTE)
      ) {
        feePolicyExceeded = true
        continue
      }
      return Object.freeze({
        inputs: Object.freeze(selected),
        amountDuffs: amount.toString(),
        feeDuffs: fee.toString(),
        changeDuffs: '0',
        maximum: false
      })
    }
  }
  if (feePolicyExceeded) {
    throw new DashTransactionBuildError('fee-policy-exceeded', 'Dash fee exceeds policy limit')
  }
  throw new DashTransactionBuildError('insufficient-funds', 'Dash balance is insufficient')
}
