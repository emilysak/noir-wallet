import * as secp256k1 from '@bitcoinerlab/secp256k1'
import { initEccLib, networks, payments, Psbt } from 'bitcoinjs-lib'
import { Buffer } from 'buffer'
import { DASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'
import { dashNetworkForChainId, parseDashAddress } from '@/core/chains/dash/address'
import type { DerivedDashAddress } from '@/infrastructure/keyring/multichain/dash-derivation-client'
import { dashScriptPubKey, parseDashScriptPubKeyHex } from './dash-address-script'
import {
  parseDashTransaction,
  serializeClassicDashTransaction,
  concatBytes
} from './dash-transaction-codec'
import type { DashCoinSelection, DashSpendableUtxo } from './dash-coin-selection'
import { DashTransactionBuildError } from './dash-coin-selection'

const DASH_NETWORKS = Object.freeze({
  mainnet: Object.freeze({
    messagePrefix: '\x19DarkCoin Signed Message:\n',
    bech32: 'dash',
    bip32: { public: 0x02fe52f8, private: 0x02fe52cc },
    pubKeyHash: 0x4c,
    scriptHash: 0x10,
    wif: 0xcc
  }),
  testnet: Object.freeze({
    messagePrefix: '\x19DarkCoin Signed Message:\n',
    bech32: 'tdash',
    bip32: { public: 0x043587cf, private: 0x04358394 },
    pubKeyHash: 0x8c,
    scriptHash: 0x13,
    wif: 0xef
  })
})

let eccInitialized = false

function ensureDashEcc(): void {
  if (eccInitialized) return
  initEccLib(secp256k1)
  eccInitialized = true
}

function dashNetwork(chainId: string) {
  return DASH_NETWORKS[dashNetworkForChainId(chainId)]
}

function compatibleParent(raw: string): { original: Buffer; compatible: Buffer } {
  const parsed = parseDashTransaction(raw)
  const original = Buffer.from(parsed.bytes)
  if (parsed.type === 0) return { original, compatible: original }
  // bitcoinjs cannot parse Dash's extra payload, but the WASM signer requires the real parent.
  // Use a classic projection only inside bitcoinjs; restore the original bytes on the wire.
  const compatible = Buffer.from(
    serializeClassicDashTransaction({
      version: parsed.version,
      inputs: parsed.inputs,
      outputs: parsed.outputs,
      lockTime: parsed.lockTime
    })
  )
  return { original, compatible }
}

function encodePsbtLength(value: number): Uint8Array {
  if (value <= 0xffff)
    return value < 0xfd ? Uint8Array.of(value) : Uint8Array.of(0xfd, value & 0xff, value >> 8)
  return Uint8Array.of(
    0xfe,
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    value >>> 24
  )
}

function rewriteSpecialParents(
  bytes: Buffer,
  parents: Map<number, { original: Buffer; compatible: Buffer }>,
  restore: boolean,
  inputCount: number = parents.size
): Buffer {
  if (parents.size === 0 && restore) return bytes
  if (!bytes.subarray(0, 5).equals(Buffer.from('70736274ff', 'hex'))) {
    throw new Error('Invalid Dash PSBT header')
  }
  let offset = 5
  const parts: Uint8Array[] = [bytes.subarray(0, offset)]
  function compactSize(): number {
    if (offset >= bytes.length) throw new Error('Truncated Dash PSBT')
    const first = bytes[offset++]!
    if (first < 0xfd) return first
    const size = first === 0xfd ? 2 : first === 0xfe ? 4 : 8
    if (offset + size > bytes.length) throw new Error('Truncated Dash PSBT')
    let value = 0n
    for (let i = 0; i < size; i += 1) value |= BigInt(bytes[offset + i]!) << BigInt(i * 8)
    offset += size
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Invalid Dash PSBT length')
    return Number(value)
  }
  function map(index: number | null): void {
    let replaced = false
    for (;;) {
      const start = offset
      const keyLength = compactSize()
      if (keyLength === 0) {
        parts.push(bytes.subarray(start, offset))
        break
      }
      if (keyLength > bytes.length - offset) throw new Error('Truncated Dash PSBT key')
      const key = bytes.subarray(offset, offset + keyLength)
      offset += keyLength
      const valueLength = compactSize()
      if (valueLength > bytes.length - offset) throw new Error('Truncated Dash PSBT value')
      const value = bytes.subarray(offset, offset + valueLength)
      offset += valueLength
      if (index !== null && keyLength === 1 && key[0] === 0 && !restore && !parents.has(index)) {
        const parsed = parseDashTransaction(value)
        if (parsed.type !== 0) parents.set(index, compatibleParent(value.toString('hex')))
      }
      const parent = index === null ? undefined : parents.get(index)
      if (parent && keyLength === 1 && key[0] === 0) {
        if (replaced || !value.equals(restore ? parent.compatible : parent.original)) {
          throw new Error('Dash PSBT parent transaction changed')
        }
        const replacement = restore ? parent.original : parent.compatible
        parts.push(
          bytes.subarray(start, start + keyLength + 1),
          encodePsbtLength(replacement.length),
          replacement
        )
        replaced = true
      } else {
        parts.push(bytes.subarray(start, offset))
      }
    }
    if (index !== null && parents.has(index) && !replaced) {
      throw new Error('Dash PSBT parent transaction is missing')
    }
  }
  map(null)
  for (let index = 0; index < inputCount; index += 1) map(index)
  parts.push(bytes.subarray(offset))
  return Buffer.from(concatBytes(parts))
}

export interface PreparedDashPsbt {
  readonly chainId: string
  readonly accountIndex: number
  readonly sender: string
  readonly recipient: string
  readonly amountDuffs: string
  readonly feeDuffs: string
  readonly changeDuffs: string
  readonly changeAddress: string
  readonly psbtBase64: string
  readonly unsignedTransactionId: string
  readonly inputs: readonly DashSpendableUtxo[]
}

export interface BuildDashPsbtInput {
  readonly chainId: string
  readonly accountIndex: number
  readonly recipient: string
  readonly selection: DashCoinSelection
  readonly ownedAddresses: readonly DerivedDashAddress[]
  readonly changeAddress: DerivedDashAddress
  readonly previousTransactions: ReadonlyMap<string, string>
}

function ownedByOutpoint(
  owned: readonly DerivedDashAddress[]
): ReadonlyMap<string, DerivedDashAddress> {
  return new Map(owned.map(address => [address.address, address]))
}

export function buildDashPsbt(input: BuildDashPsbtInput): PreparedDashPsbt {
  ensureDashEcc()
  if (input.chainId !== DASH_CHAIN_IDS.mainnet && input.chainId !== DASH_CHAIN_IDS.testnet) {
    throw new DashTransactionBuildError('invalid-request', 'Unsupported Dash chain')
  }
  parseDashAddress(input.recipient, input.chainId)
  const network = dashNetwork(input.chainId)
  const owned = ownedByOutpoint(input.ownedAddresses)
  const psbt = new Psbt({ network: network as typeof networks.bitcoin })
  const specialParents = new Map<number, { original: Buffer; compatible: Buffer }>()
  for (const [inputIndex, utxo] of input.selection.inputs.entries()) {
    const derived = owned.get(utxo.address)
    if (!derived) {
      throw new DashTransactionBuildError('invalid-request', 'Dash input is not wallet owned')
    }
    const previous = input.previousTransactions.get(utxo.transactionId)
    if (!previous) {
      throw new DashTransactionBuildError('invalid-request', 'Dash previous transaction is missing')
    }
    const parsed = parseDashTransaction(previous)
    if (parsed.transactionId !== utxo.transactionId) {
      throw new DashTransactionBuildError('invalid-request', 'Dash previous transaction mismatch')
    }
    const selectedOutput = parsed.outputs[utxo.outputIndex]
    const expectedScript = dashScriptPubKey(utxo.address, input.chainId)
    const claimedScript = parseDashScriptPubKeyHex(utxo.scriptPubKey)
    if (
      !selectedOutput ||
      selectedOutput.valueDuffs.toString() !== utxo.valueDuffs ||
      !Buffer.from(selectedOutput.scriptPubKey).equals(Buffer.from(expectedScript)) ||
      !Buffer.from(selectedOutput.scriptPubKey).equals(Buffer.from(claimedScript))
    ) {
      throw new DashTransactionBuildError(
        'invalid-request',
        'Dash selected output does not match its parent'
      )
    }
    const parent = compatibleParent(previous)
    if (parsed.type !== 0) specialParents.set(inputIndex, parent)
    psbt.addInput({
      hash: utxo.transactionId,
      index: utxo.outputIndex,
      sequence: 0xffffffff,
      nonWitnessUtxo: parent.compatible,
      bip32Derivation: [
        {
          masterFingerprint: Buffer.from(derived.masterFingerprint.replace(/^0x/, ''), 'hex'),
          path: derived.derivationPath,
          pubkey: Buffer.from(derived.publicKey.slice(2), 'hex')
        }
      ]
    })
  }
  psbt.addOutput({
    script: Buffer.from(dashScriptPubKey(input.recipient, input.chainId)),
    value: Number(input.selection.amountDuffs)
  })
  if (input.selection.changeDuffs !== '0') {
    psbt.addOutput({
      script: Buffer.from(dashScriptPubKey(input.changeAddress.address, input.chainId)),
      value: Number(input.selection.changeDuffs)
    })
    const changeOutput = psbt.data.outputs[1]
    if (changeOutput) {
      changeOutput.bip32Derivation = [
        {
          masterFingerprint: Buffer.from(
            input.changeAddress.masterFingerprint.replace(/^0x/, ''),
            'hex'
          ),
          path: input.changeAddress.derivationPath,
          pubkey: Buffer.from(input.changeAddress.publicKey.slice(2), 'hex')
        }
      ]
    }
  }
  const unsigned = psbt.data.globalMap.unsignedTx.toBuffer()
  return Object.freeze({
    chainId: input.chainId,
    accountIndex: input.accountIndex,
    sender: input.changeAddress.address,
    recipient: input.recipient,
    amountDuffs: input.selection.amountDuffs,
    feeDuffs: input.selection.feeDuffs,
    changeDuffs: input.selection.changeDuffs,
    changeAddress: input.changeAddress.address,
    psbtBase64: rewriteSpecialParents(
      psbt.toBuffer(),
      specialParents,
      true,
      input.selection.inputs.length
    ).toString('base64'),
    unsignedTransactionId: parseDashTransaction(unsigned).transactionId,
    inputs: input.selection.inputs
  })
}

export function finalizeDashPsbt(input: {
  readonly prepared: PreparedDashPsbt
  readonly signedPsbtBase64: string
}): Readonly<{ rawTransactionHex: string; transactionId: string }> {
  ensureDashEcc()
  const network = dashNetwork(input.prepared.chainId)
  const specialParents = new Map<number, { original: Buffer; compatible: Buffer }>()
  const preparedBytes = Buffer.from(input.prepared.psbtBase64, 'base64')
  const normalizedPrepared = rewriteSpecialParents(
    preparedBytes,
    specialParents,
    false,
    input.prepared.inputs.length
  )
  const normalizedSigned = rewriteSpecialParents(
    Buffer.from(input.signedPsbtBase64, 'base64'),
    specialParents,
    false,
    input.prepared.inputs.length
  )
  const unsigned = Psbt.fromBuffer(normalizedPrepared, {
    network: network as typeof networks.bitcoin
  })
  const signed = Psbt.fromBuffer(normalizedSigned, {
    network: network as typeof networks.bitcoin
  })
  if (
    !unsigned.data.globalMap.unsignedTx
      .toBuffer()
      .equals(signed.data.globalMap.unsignedTx.toBuffer())
  ) {
    throw new Error('Signed Dash PSBT does not match the prepared transaction')
  }
  signed.finalizeAllInputs()
  const transaction = signed.extractTransaction()
  const rawTransactionHex = transaction.toHex()
  const parsed = parseDashTransaction(rawTransactionHex)
  return Object.freeze({
    rawTransactionHex,
    transactionId: parsed.transactionId
  })
}

export function dashPaymentAddress(publicKeyHex: string, chainId: string): string {
  ensureDashEcc()
  const payment = payments.p2pkh({
    pubkey: Buffer.from(publicKeyHex.slice(2), 'hex'),
    network: dashNetwork(chainId) as typeof networks.bitcoin
  })
  if (!payment.address) throw new Error('Dash payment address is missing')
  parseDashAddress(payment.address, chainId)
  return payment.address
}

export function assertDashScriptMatchesAddress(
  scriptPubKey: string,
  address: string,
  chainId: string
): void {
  const expected = dashScriptPubKey(address, chainId)
  const actual = parseDashScriptPubKeyHex(scriptPubKey)
  if (expected.length !== actual.length || expected.some((byte, index) => byte !== actual[index])) {
    throw new Error('Dash script does not match its address')
  }
}
