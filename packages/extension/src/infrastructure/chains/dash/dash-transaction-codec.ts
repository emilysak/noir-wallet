import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils'

export interface DashTransactionOutput {
  readonly index: number
  readonly valueDuffs: bigint
  readonly scriptPubKey: Uint8Array
}

export interface DashTransactionInput {
  readonly transactionId: string
  readonly outputIndex: number
  readonly sequence: number
  readonly scriptSig: Uint8Array
}

export interface ParsedDashTransaction {
  readonly version: number
  readonly type: number
  readonly inputs: readonly DashTransactionInput[]
  readonly outputs: readonly DashTransactionOutput[]
  readonly lockTime: number
  readonly extraPayload: Uint8Array | null
  readonly bytes: Uint8Array
  readonly transactionId: string
}

class ByteReader {
  offset = 0
  constructor(readonly bytes: Uint8Array) {}

  remaining(): number {
    return this.bytes.length - this.offset
  }

  read(length: number): Uint8Array {
    if (length < 0 || this.offset + length > this.bytes.length) {
      throw new Error('Dash transaction is truncated')
    }
    const slice = this.bytes.subarray(this.offset, this.offset + length)
    this.offset += length
    return slice
  }

  readUint32(): number {
    const bytes = this.read(4)
    return bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16) | (bytes[3]! << 24)
  }

  readUint64(): bigint {
    const bytes = this.read(8)
    let value = 0n
    for (let index = 7; index >= 0; index -= 1) {
      value = (value << 8n) | BigInt(bytes[index]!)
    }
    return value
  }

  readVarInt(): number {
    const first = this.read(1)[0]!
    if (first < 0xfd) return first
    if (first === 0xfd) {
      const bytes = this.read(2)
      return bytes[0]! | (bytes[1]! << 8)
    }
    if (first === 0xfe) return this.readUint32() >>> 0
    const value = this.readUint64()
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('Dash transaction varint is too large')
    }
    return Number(value)
  }
}

function reverseHex(bytes: Uint8Array): string {
  return bytesToHex(Uint8Array.from(bytes).reverse())
}

export function dashDoubleSha256(bytes: Uint8Array): Uint8Array {
  return sha256(sha256(bytes))
}

export function dashTransactionId(bytes: Uint8Array): string {
  return reverseHex(dashDoubleSha256(bytes))
}

export function parseDashTransaction(raw: string | Uint8Array): ParsedDashTransaction {
  const bytes =
    typeof raw === 'string' ? hexToBytes(raw.startsWith('0x') ? raw.slice(2) : raw) : raw
  if (bytes.length < 10 || bytes.length > 1024 * 1024) {
    throw new Error('Dash transaction size is invalid')
  }
  const reader = new ByteReader(bytes)
  const packedVersion = reader.readUint32() >>> 0
  const version = packedVersion & 0xffff
  const type = packedVersion >>> 16
  const inputCount = reader.readVarInt()
  if (inputCount < 1 || inputCount > 512) throw new Error('Dash transaction input count is invalid')
  const inputs: DashTransactionInput[] = []
  for (let index = 0; index < inputCount; index += 1) {
    const prev = reader.read(32)
    const outputIndex = reader.readUint32() >>> 0
    const scriptLength = reader.readVarInt()
    const scriptSig = reader.read(scriptLength)
    const sequence = reader.readUint32() >>> 0
    inputs.push(
      Object.freeze({
        transactionId: reverseHex(prev),
        outputIndex,
        sequence,
        scriptSig
      })
    )
  }
  const outputCount = reader.readVarInt()
  if (outputCount < 1 || outputCount > 512) {
    throw new Error('Dash transaction output count is invalid')
  }
  const outputs: DashTransactionOutput[] = []
  for (let index = 0; index < outputCount; index += 1) {
    const valueDuffs = reader.readUint64()
    const scriptLength = reader.readVarInt()
    const scriptPubKey = reader.read(scriptLength)
    outputs.push(Object.freeze({ index, valueDuffs, scriptPubKey }))
  }
  const lockTime = reader.readUint32() >>> 0
  let extraPayload: Uint8Array | null = null
  if (type !== 0) {
    const payloadLength = reader.readVarInt()
    extraPayload = reader.read(payloadLength)
  }
  if (reader.remaining() !== 0) throw new Error('Dash transaction has trailing bytes')
  return Object.freeze({
    version,
    type,
    inputs: Object.freeze(inputs),
    outputs: Object.freeze(outputs),
    lockTime,
    extraPayload,
    bytes,
    transactionId: dashTransactionId(bytes)
  })
}

export function encodeDashVarInt(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid Dash varint')
  if (value < 0xfd) return Uint8Array.of(value)
  if (value <= 0xffff) return Uint8Array.of(0xfd, value & 0xff, value >> 8)
  if (value <= 0xffffffff) {
    return Uint8Array.of(
      0xfe,
      value & 0xff,
      (value >> 8) & 0xff,
      (value >> 16) & 0xff,
      value >>> 24
    )
  }
  throw new Error('Dash varint is too large')
}

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.length, 0)
  const output = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.length
  }
  return output
}

export function uint32le(value: number): Uint8Array {
  return Uint8Array.of(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, value >>> 24)
}

export function uint64le(value: bigint): Uint8Array {
  const bytes = new Uint8Array(8)
  let remaining = value
  for (let index = 0; index < 8; index += 1) {
    bytes[index] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return bytes
}

export function serializeClassicDashTransaction(input: {
  readonly version?: number
  readonly inputs: readonly {
    readonly transactionId: string
    readonly outputIndex: number
    readonly sequence: number
    readonly scriptSig?: Uint8Array
  }[]
  readonly outputs: readonly {
    readonly valueDuffs: bigint
    readonly scriptPubKey: Uint8Array
  }[]
  readonly lockTime?: number
}): Uint8Array {
  const parts: Uint8Array[] = [uint32le(input.version ?? 2), encodeDashVarInt(input.inputs.length)]
  for (const txin of input.inputs) {
    if (!/^[0-9a-f]{64}$/.test(txin.transactionId)) {
      throw new Error('Invalid Dash input transaction ID')
    }
    parts.push(Uint8Array.from(hexToBytes(txin.transactionId)).reverse())
    parts.push(uint32le(txin.outputIndex))
    const scriptSig = txin.scriptSig ?? new Uint8Array()
    parts.push(encodeDashVarInt(scriptSig.length), scriptSig, uint32le(txin.sequence))
  }
  parts.push(encodeDashVarInt(input.outputs.length))
  for (const output of input.outputs) {
    parts.push(
      uint64le(output.valueDuffs),
      encodeDashVarInt(output.scriptPubKey.length),
      output.scriptPubKey
    )
  }
  parts.push(uint32le(input.lockTime ?? 0))
  return concatBytes(parts)
}
