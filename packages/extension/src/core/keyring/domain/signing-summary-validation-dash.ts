import type {
  DashInputSummary,
  DashOutputSummary,
  DashPsbtSummary,
  SigningReview,
  SigningReviewIssueCode,
  SigningSummary
} from './signing-summary'
import {
  assertExactKeys,
  assertReviewIssuesAllowed,
  readArray,
  readHex,
  readLiteral,
  readNullableString,
  readRecord,
  readSafeInteger,
  readString,
  readUnsignedDecimal,
  requireBlockedReview,
  type ParsedSigningSummaryEnvelope
} from './signing-summary-validation'

function hasReviewIssue(review: SigningReview, code: SigningReviewIssueCode): boolean {
  return review.issues.some(issue => issue.code === code)
}

function requireReviewIssue(review: SigningReview, code: SigningReviewIssueCode): void {
  if (review.level === 'standard' || !hasReviewIssue(review, code)) {
    throw new Error(`${code} must produce a review issue`)
  }
}

function assertNoUnexpectedIssue(review: SigningReview, code: SigningReviewIssueCode): void {
  if (hasReviewIssue(review, code)) throw new Error(`Unexpected review issue: ${code}`)
}

function readDashInput(value: unknown, index: number): DashInputSummary {
  const label = `DashPsbtSummary.fields.inputs[${index}]`
  const record = readRecord(value, label)
  assertExactKeys(
    record,
    [
      'index',
      'transactionId',
      'outputIndex',
      'amountDuffs',
      'sequence',
      'sighashType',
      'ownership'
    ],
    [],
    label
  )
  return Object.freeze({
    index: readSafeInteger(record.index, `${label}.index`),
    transactionId: readHex(record.transactionId, `${label}.transactionId`, {
      bytes: 32,
      prefix: false
    }),
    outputIndex: readSafeInteger(record.outputIndex, `${label}.outputIndex`, 0xffffffff),
    amountDuffs: readUnsignedDecimal(record.amountDuffs, `${label}.amountDuffs`),
    sequence: readSafeInteger(record.sequence, `${label}.sequence`, 0xffffffff),
    sighashType: readString(record.sighashType, `${label}.sighashType`, 64),
    ownership: readLiteral(record.ownership, ['signing-account', 'external'], `${label}.ownership`)
  })
}

function readDashOutput(value: unknown, index: number): DashOutputSummary {
  const label = `DashPsbtSummary.fields.outputs[${index}]`
  const record = readRecord(value, label)
  assertExactKeys(
    record,
    ['index', 'address', 'scriptPubKeyHex', 'amountDuffs', 'classification'],
    [],
    label
  )
  return Object.freeze({
    index: readSafeInteger(record.index, `${label}.index`),
    address: readNullableString(record.address, `${label}.address`),
    scriptPubKeyHex: readHex(record.scriptPubKeyHex, `${label}.scriptPubKeyHex`),
    amountDuffs: readUnsignedDecimal(record.amountDuffs, `${label}.amountDuffs`),
    classification: readLiteral(
      record.classification,
      ['recipient', 'change', 'unknown'],
      `${label}.classification`
    )
  })
}

function assertSequentialIndexes(
  items: readonly { readonly index: number }[],
  label: string
): void {
  items.forEach((item, index) => {
    if (item.index !== index) throw new Error(`${label} indexes must be contiguous and ordered`)
  })
}

function parseDashPsbt(envelope: ParsedSigningSummaryEnvelope): DashPsbtSummary {
  assertReviewIssuesAllowed(envelope.review, [
    'external-input',
    'non-default-sighash',
    'unknown-output'
  ])
  const fields = envelope.fields
  assertExactKeys(
    fields,
    [
      'psbtVersion',
      'signer',
      'inputs',
      'outputs',
      'signingInputIndexes',
      'totalInputDuffs',
      'totalOutputDuffs',
      'feeDuffs'
    ],
    [],
    'DashPsbtSummary.fields'
  )
  const inputs = readArray(fields.inputs, 'DashPsbtSummary.fields.inputs', readDashInput)
  const outputs = readArray(fields.outputs, 'DashPsbtSummary.fields.outputs', readDashOutput)
  assertSequentialIndexes(inputs, 'Dash input')
  assertSequentialIndexes(outputs, 'Dash output')
  const signingInputIndexes = readArray(
    fields.signingInputIndexes,
    'DashPsbtSummary.fields.signingInputIndexes',
    (item, index) =>
      readSafeInteger(
        item,
        `DashPsbtSummary.fields.signingInputIndexes[${index}]`,
        inputs.length - 1
      )
  )
  if (new Set(signingInputIndexes).size !== signingInputIndexes.length) {
    throw new Error('Dash signing input indexes must not contain duplicates')
  }
  for (const index of signingInputIndexes) {
    if (inputs[index]?.ownership !== 'signing-account') {
      throw new Error('Dash signing input must belong to the signing account')
    }
  }
  const totalInputDuffs = readUnsignedDecimal(
    fields.totalInputDuffs,
    'DashPsbtSummary.fields.totalInputDuffs'
  )
  const totalOutputDuffs = readUnsignedDecimal(
    fields.totalOutputDuffs,
    'DashPsbtSummary.fields.totalOutputDuffs'
  )
  const feeDuffs = readUnsignedDecimal(fields.feeDuffs, 'DashPsbtSummary.fields.feeDuffs')
  if (
    inputs.reduce((sum, input) => sum + BigInt(input.amountDuffs), 0n) !==
      BigInt(totalInputDuffs) ||
    outputs.reduce((sum, output) => sum + BigInt(output.amountDuffs), 0n) !==
      BigInt(totalOutputDuffs) ||
    BigInt(totalInputDuffs) - BigInt(totalOutputDuffs) !== BigInt(feeDuffs)
  ) {
    throw new Error('Dash PSBT summary amounts do not balance')
  }
  const externalInputs = inputs.filter(input => input.ownership === 'external')
  if (externalInputs.length > 0) requireReviewIssue(envelope.review, 'external-input')
  else assertNoUnexpectedIssue(envelope.review, 'external-input')
  const nonDefaultInputs = inputs.filter(input => input.sighashType !== 'SIGHASH_ALL')
  if (nonDefaultInputs.length > 0) requireReviewIssue(envelope.review, 'non-default-sighash')
  else assertNoUnexpectedIssue(envelope.review, 'non-default-sighash')
  outputs.forEach(output => {
    if (output.classification === 'unknown') {
      requireBlockedReview(envelope.review, 'unknown-output', output.index)
    }
  })
  return Object.freeze({
    schema: 'dash.psbt.v1',
    chainId: envelope.chainId,
    operation: 'transaction',
    review: envelope.review,
    fields: Object.freeze({
      psbtVersion: readLiteral(fields.psbtVersion, [0], 'PSBT version'),
      signer: readString(fields.signer, 'DashPsbtSummary.fields.signer', 512),
      inputs,
      outputs,
      signingInputIndexes,
      totalInputDuffs,
      totalOutputDuffs,
      feeDuffs
    })
  })
}

export function parseDashSummary(envelope: ParsedSigningSummaryEnvelope): SigningSummary {
  if (envelope.schema === 'dash.psbt.v1') return parseDashPsbt(envelope)
  throw new Error('Signing summary schema is not valid for Dash')
}
