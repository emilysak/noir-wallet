import { test } from 'node:test'
import { expect } from '@playwright/test'
import bs58check from 'bs58check'
import * as secp256k1 from '@bitcoinerlab/secp256k1'
import { Buffer } from 'node:buffer'
import { Psbt, Transaction, script } from 'bitcoinjs-lib'
import { dashScriptPubKey } from '../../../../src/infrastructure/chains/dash/dash-address-script.ts'
import { buildDashPsbt, dashPaymentAddress, finalizeDashPsbt } from '../../../../src/infrastructure/chains/dash/dash-psbt.ts'
import {
  concatBytes, dashTransactionId, encodeDashVarInt, parseDashTransaction,
  serializeClassicDashTransaction, uint32le
} from '../../../../src/infrastructure/chains/dash/dash-transaction-codec.ts'

import { DASH_CHAIN_IDS } from '../../../../src/core/chains/registry/chain-ids.ts'
import { parseDashAddress } from '../../../../src/core/chains/dash/address.ts'
import { BackgroundDashTransferController } from '../../../../src/background/chains/dash/dash-transfer-controller.ts'
import {
  DASH_DUST_DUFFS,
  DASH_MAX_FEE_DUFFS_PER_BYTE,
  DASH_MAXIMUM_SELECTION_UTXOS,
  selectDashCoins
} from '../../../../src/infrastructure/chains/dash/dash-coin-selection.ts'

function dashAddress(version) {
  return bs58check.encode(Uint8Array.of(version, ...Array(20).fill(1)))
}

function utxo(valueDuffs, confirmations = 1) {
  return {
    transactionId: '11'.repeat(32),
    outputIndex: 0,
    valueDuffs,
    scriptPubKey: '76a914',
    address: dashAddress(0x4c),
    change: false,
    addressIndex: 0,
    confirmations
  }
}

test('Dash addresses stay bound to their network and script type', () => {
  const mainnet = dashAddress(0x4c)
  const testnet = dashAddress(0x8c)
  expect(parseDashAddress(mainnet, DASH_CHAIN_IDS.mainnet)).toEqual({
    address: mainnet,
    scheme: 'dash-p2pkh'
  })
  expect(parseDashAddress(dashAddress(0x10), DASH_CHAIN_IDS.mainnet).scheme).toBe('dash-p2sh')
  expect(parseDashAddress(testnet, DASH_CHAIN_IDS.testnet).scheme).toBe('dash-p2pkh')
  expect(() => parseDashAddress(mainnet, DASH_CHAIN_IDS.testnet)).toThrow(/Invalid Dash address/)
  expect(() => parseDashAddress(testnet, DASH_CHAIN_IDS.mainnet)).toThrow(/Invalid Dash address/)
})

test('Dash coin selection rejects dust, ignores unconfirmed inputs, and keeps Max fee-aware', () => {
  expect(() =>
    selectDashCoins({
      utxos: [utxo('100000')],
      amountDuffs: String(DASH_DUST_DUFFS - 1n),
      feeDuffsPerByte: 1
    })
  ).toThrow(/below dust/)
  expect(() =>
    selectDashCoins({
      utxos: [utxo('100000', 0)],
      amountDuffs: '20000',
      feeDuffsPerByte: 1
    })
  ).toThrow(/No confirmed Dash UTXOs/)

  const maximum = selectDashCoins({
    utxos: [utxo('100000')],
    amountDuffs: '1',
    feeDuffsPerByte: 1,
    maximum: true
  })
  expect(maximum.maximum).toBe(true)
  expect(maximum.changeDuffs).toBe('0')
  expect(BigInt(maximum.amountDuffs) + BigInt(maximum.feeDuffs)).toBe(100000n)
  expect(BigInt(maximum.amountDuffs) >= DASH_DUST_DUFFS).toBe(true)
})

test('Dash caps relay quotes and effective fees including dust leftovers', () => {
  expect(() => selectDashCoins({
    utxos: [utxo('100000')], amountDuffs: '20000',
    feeDuffsPerByte: DASH_MAX_FEE_DUFFS_PER_BYTE + 1
  })).toThrow(/fee rate exceeds policy limit/)

  const oneOutputBytes = 10 + 148 + 34
  const cappedFee = oneOutputBytes * DASH_MAX_FEE_DUFFS_PER_BYTE
  const accepted = selectDashCoins({
    utxos: [utxo(String(20000 + cappedFee))], amountDuffs: '20000', feeDuffsPerByte: DASH_MAX_FEE_DUFFS_PER_BYTE
  })
  expect(accepted.feeDuffs).toBe(String(cappedFee))
  expect(accepted.changeDuffs).toBe('0')
  const absorbedDust = selectDashCoins({
    utxos: [utxo('100000')], amountDuffs: '95000', feeDuffsPerByte: 1
  })
  expect(absorbedDust.feeDuffs).toBe('5000')
  expect(absorbedDust.changeDuffs).toBe('0')
  expect(() => selectDashCoins({
    utxos: [utxo(String(20000 + cappedFee + 1))], amountDuffs: '20000', feeDuffsPerByte: DASH_MAX_FEE_DUFFS_PER_BYTE
  })).toThrow(/fee exceeds policy limit/)
})

test('Dash Max refuses to silently leave confirmed UTXOs behind', () => {
  const utxos = Array.from({ length: DASH_MAXIMUM_SELECTION_UTXOS + 1 }, (_, index) => ({
    ...utxo('100000'), outputIndex: index
  }))
  expect(selectDashCoins({
    utxos: utxos.slice(0, DASH_MAXIMUM_SELECTION_UTXOS),
    amountDuffs: '1', feeDuffsPerByte: 1, maximum: true
  }).inputs).toHaveLength(DASH_MAXIMUM_SELECTION_UTXOS)
  expect(() => selectDashCoins({
    utxos, amountDuffs: '1', feeDuffsPerByte: 1, maximum: true
  })).toThrow(/Max exceeds the UTXO selection limit/)
  expect(selectDashCoins({
    utxos: [...utxos.slice(0, DASH_MAXIMUM_SELECTION_UTXOS), { ...utxos[200], confirmations: 0 }],
    amountDuffs: '1', feeDuffsPerByte: 1, maximum: true
  }).inputs).toHaveLength(DASH_MAXIMUM_SELECTION_UTXOS)
})

test('Dash Max controller binds the requested native asset to the active network before preparing', async () => {
  const chainId = DASH_CHAIN_IDS.mainnet
  const recipient = dashAddress(0x4c)
  const calls = []
  const controller = new BackgroundDashTransferController({
    loadActiveContext: async () => ({
      chainAccount: { scope: { chainId } },
      accountIndex: 0,
      keyDomainSource: { kind: 'software', mnemonicWordCount: 24 }
    }),
    orchestrator: {
      prepare: async input => {
        calls.push(input)
        return { graph: { root: {} }, signing: {
          chainId, summary: {}, payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
          expiresAt: Date.now() + 60000
        } }
      }
    }
  })
  const intent = { recipient, amountRaw: '1', assetId: `${chainId}/slip44:5` }
  await expect(controller.prepare({ ...intent, assetId: `${DASH_CHAIN_IDS.testnet}/slip44:5` }, undefined, { maximum: true }))
    .rejects.toThrow(/active network/)
  await expect(controller.prepare({ ...intent, assetId: `${chainId}/other:5` }, undefined, { maximum: true }))
    .rejects.toThrow(/active network/)
  expect(calls).toHaveLength(0)
  await controller.prepare(intent, undefined, { maximum: true })
  expect(calls).toHaveLength(1)
  expect(calls[0].maximum).toBe(true)
})

function parentFixture(special = false) {
  const chainId = DASH_CHAIN_IDS.mainnet
  const publicKey = Buffer.from(secp256k1.pointFromScalar(Buffer.alloc(32, 1), true))
  const address = dashPaymentAddress(`0x${publicKey.toString('hex')}`, chainId)
  const outputScript = dashScriptPubKey(address, chainId)
  const classic = serializeClassicDashTransaction({
    version: 3,
    inputs: [{ transactionId: '22'.repeat(32), outputIndex: 0, sequence: 0xffffffff }],
    outputs: [{ valueDuffs: 100000n, scriptPubKey: outputScript }]
  })
  const raw = special
    ? concatBytes([uint32le(0x00010003), classic.subarray(4), encodeDashVarInt(2), Uint8Array.of(1, 2)])
    : classic
  const transactionId = dashTransactionId(raw)
  const selected = {
    transactionId, outputIndex: 0, valueDuffs: '100000',
    scriptPubKey: Buffer.from(outputScript).toString('hex'), address,
    change: false, addressIndex: 0, confirmations: 1
  }
  const derived = {
    address, derivationPath: "m/44'/5'/0'/0/0", masterFingerprint: '01020304',
    publicKey: `0x${publicKey.toString('hex')}`
  }
  const build = (utxo = selected) => buildDashPsbt({
    chainId, accountIndex: 0, recipient: address,
    selection: { inputs: [utxo], amountDuffs: '90000', feeDuffs: '10000', changeDuffs: '0', maximum: false },
    ownedAddresses: [derived], changeAddress: derived,
    previousTransactions: new Map([[transactionId, Buffer.from(raw).toString('hex')]])
  })
  return { build, selected, raw, publicKey }
}

test('Dash PSBT preserves special parent bytes for WASM while validating its selected output', () => {
  const { build, raw, publicKey } = parentFixture(true)
  const prepared = build()
  expect(parseDashTransaction(raw).type).toBe(1)
  expect(Buffer.from(prepared.psbtBase64, 'base64').includes(Buffer.from(raw))).toBe(true)
  expect(() => Transaction.fromBuffer(Buffer.from(raw))).toThrow(/unexpected data/)
  const parsedPsbt = Psbt.fromBase64(prepared.psbtBase64)
  expect(parsedPsbt.data.inputs[0].nonWitnessUtxo.equals(Buffer.from(raw))).toBe(true)
  parsedPsbt.updateInput(0, {
    partialSig: [{ pubkey: publicKey, signature: script.signature.encode(Buffer.alloc(64, 1), Transaction.SIGHASH_ALL) }]
  })
  const finalized = finalizeDashPsbt({ prepared, signedPsbtBase64: parsedPsbt.toBase64() })
  expect(finalized.transactionId).toBe(dashTransactionId(Buffer.from(finalized.rawTransactionHex, 'hex')))
  const tampered = Buffer.from(parsedPsbt.toBase64(), 'base64')
  const parentOffset = tampered.indexOf(Buffer.from(raw))
  expect(parentOffset).toBeGreaterThan(0)
  tampered[parentOffset + raw.length - 1] ^= 1
  expect(() => finalizeDashPsbt({ prepared, signedPsbtBase64: tampered.toString('base64') }))
    .toThrow(/parent transaction changed/)
})

test('Dash PSBT rejects selected output amount, script and index mismatches before signing', () => {
  for (const special of [false, true]) {
    const { build, selected } = parentFixture(special)
    expect(() => build({ ...selected, valueDuffs: '99000' })).toThrow(/selected output/)
    expect(() => build({ ...selected, scriptPubKey: '76a914' + 'ff'.repeat(20) + '88ac' })).toThrow(/selected output/)
    expect(() => build({ ...selected, outputIndex: 1 })).toThrow(/selected output/)
    expect(build().inputs[0]).toEqual(selected)
  }
})

