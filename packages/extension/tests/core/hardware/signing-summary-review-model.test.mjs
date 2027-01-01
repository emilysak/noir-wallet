import { test } from 'node:test'
import { expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { hashTypedData } from 'viem'

import { SIGNING_SUMMARY_SCHEMAS } from '../../../src/core/keyring/domain/index.ts'
import { decodeEvmPermitReview } from '../../../src/infrastructure/chains/evm/evm-permit-review.ts'
import { buildSigningSummaryReviewModel } from '../../../src/services/hardware/signing-review/index.ts'
import {
  ledgerDurableStepTitle,
  ledgerSigningEvmPresentation,
  ledgerSigningStepTitle
} from '../../../src/services/hardware/ledger-signing-step-title.ts'

const digest = '00'.repeat(32)
const content = (encoding = 'utf8', value = 'hello') => ({
  encoding,
  value,
  byteLength: value.length,
  sha256: digest
})
const review = { level: 'standard', issues: [] }

function summary(schema, chainId, operation, fields, summaryReview = review) {
  return { schema, chainId, operation, review: summaryReview, fields }
}

const baseSummaries = [
  summary('zcash.transaction.v1', 'bip122:zcash', 'transaction', {
    kind: 'transfer',
    signer: 'u1sender',
    fundingSource: 'shielded',
    recipients: [{ address: 'u1recipient', amountZats: '9000' }],
    feeZats: '1000',
    transparentInputZats: '0',
    shieldedInputZats: '10000',
    transparentOutputZats: '0',
    shieldedOutputZats: '9000'
  }),
  summary('zcash.message.v1', 'bip122:zcash', 'message', {
    signer: 'u1sender',
    message: content()
  }),
  summary('evm.transaction.v1', 'eip155:1', 'transaction', {
    transactionType: 'eip1559',
    from: '0x1111111111111111111111111111111111111111',
    to: '0x2222222222222222222222222222222222222222',
    nonce: '1',
    valueWei: '1',
    gasLimit: '21000',
    maximumFeeWei: '2',
    gasPriceWei: null,
    maxFeePerGasWei: '1',
    maxPriorityFeePerGasWei: '1',
    accessList: [],
    calldata: content('hex', '0x'),
    methodSelector: null
  }),
  summary('evm.personal-message.v1', 'eip155:1', 'message', {
    signer: '0x1111111111111111111111111111111111111111',
    message: content()
  }),
  summary('evm.typed-data.v1', 'eip155:1', 'message', {
    signer: '0x1111111111111111111111111111111111111111',
    primaryType: 'Mail',
    domain: { kind: 'struct', typeName: 'Domain', fields: [] },
    message: { kind: 'scalar', solidityType: 'string', value: 'hello' },
    digestHex: `0x${digest}`
  }),
  summary('bitcoin.psbt.v1', 'bip122:bitcoin', 'transaction', {
    psbtVersion: 0,
    signer: 'bc1qsigner',
    inputs: [
      {
        index: 0,
        transactionId: digest,
        outputIndex: 0,
        amountSats: '1000',
        sequence: 0xffffffff,
        scriptType: 'p2wpkh',
        sighashType: 'SIGHASH_ALL',
        ownership: 'signing-account'
      }
    ],
    outputs: [
      {
        index: 0,
        address: 'bc1qrecipient',
        scriptPubKeyHex: '0014',
        amountSats: '900',
        classification: 'recipient'
      }
    ],
    signingInputIndexes: [0],
    totalInputSats: '1000',
    totalOutputSats: '900',
    feeSats: '100'
  }),
  summary('bitcoin.bip322-message.v1', 'bip122:bitcoin', 'message', {
    address: 'bc1qsigner',
    message: content()
  }),
  summary('solana.transaction.v1', 'solana:mainnet', 'transaction', {
    messageVersion: 'legacy',
    feePayer: 'FeePayer111111111111111111111111111111111',
    recentBlockhash: 'Blockhash11111111111111111111111111111111',
    requiredSigners: ['FeePayer111111111111111111111111111111111'],
    staticAccountKeys: [],
    addressTableLookups: [],
    feeLamports: null,
    computeUnitLimit: null,
    computeUnitPriceMicroLamports: null,
    maximumPriorityFeeLamports: null,
    simulationStatus: 'not-run',
    simulationUnitsConsumed: null,
    instructions: [
      {
        index: 0,
        programId: '11111111111111111111111111111111',
        accounts: [],
        data: content('base64', 'AQ=='),
        interpretation: {
          kind: 'system-transfer',
          from: 'FeePayer111111111111111111111111111111111',
          to: 'Recipient11111111111111111111111111111111',
          lamports: '1'
        }
      }
    ]
  }),
  summary('solana.message.v1', 'solana:mainnet', 'message', {
    signer: 'FeePayer111111111111111111111111111111111',
    domain: 'example.com',
    message: content()
  }),
  summary('tron.sign-message-v2.v1', 'tron:0x2b6653dc', 'message', {
    signer: 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH',
    prefix: '\u0019TRON Signed Message:\n',
    message: content(),
    signingHash: digest
  }),
  summary('near.transaction.v1', 'near:mainnet', 'transaction', {
    signerId: 'alice.near',
    publicKey: 'ed25519:public-key',
    nonce: '1',
    receiverId: 'bob.near',
    blockHash: digest,
    actions: [{ kind: 'transfer', depositYocto: '1' }]
  }),
  summary('near.nep413-message.v1', 'near:mainnet', 'message', {
    signerId: 'alice.near',
    publicKey: 'ed25519:public-key',
    message: content(),
    nonceBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    recipient: 'example.com',
    callbackUrl: null
  }),
  summary('near.delegate-action.v1', 'near:mainnet', 'transaction', {
    signerId: 'alice.near',
    publicKey: 'ed25519:public-key',
    items: [
      {
        receiverId: 'bob.near',
        nonce: '1',
        maxBlockHeight: '2000',
        signingHash: `0x${digest}`,
        totalDepositYocto: '1',
        actions: [{ kind: 'transfer', depositYocto: '1' }]
      }
    ]
  }),
  summary('dash.psbt.v1', 'bip122:dash', 'transaction', {
    psbtVersion: 0,
    signer: 'Xsigner',
    inputs: [
      {
        index: 0,
        transactionId: digest,
        outputIndex: 0,
        amountDuffs: '1000',
        sequence: 0xffffffff,
        sighashType: 'SIGHASH_ALL',
        ownership: 'signing-account'
      }
    ],
    outputs: [
      {
        index: 0,
        address: 'Xrecipient',
        scriptPubKeyHex: '0x76a914',
        amountDuffs: '900',
        classification: 'recipient'
      }
    ],
    signingInputIndexes: [0],
    totalInputDuffs: '1000',
    totalOutputDuffs: '900',
    feeDuffs: '100'
  })
]

const permitOwner = '0x1111111111111111111111111111111111111111'
const permitSpender = '0x2222222222222222222222222222222222222222'
const permitToken = '0x3333333333333333333333333333333333333333'
const permit2Address = '0x000000000022D473030F116dDEE9F6B43aC78BA3'
const typedScalar = (solidityType, value) => ({ kind: 'scalar', solidityType, value })
const typedStruct = (typeName, entries) => ({
  kind: 'struct',
  typeName,
  fields: entries.map(([name, value]) => ({ name, value }))
})
const typedArray = (itemType, items) => ({ kind: 'array', itemType, items })
const permitDetails = () =>
  typedStruct('PermitDetails', [
    ['token', typedScalar('address', permitToken)],
    ['amount', typedScalar('uint160', '42')],
    ['expiration', typedScalar('uint48', '400')],
    ['nonce', typedScalar('uint48', '1')]
  ])
const tokenPermissions = () =>
  typedStruct('TokenPermissions', [
    ['token', typedScalar('address', permitToken)],
    ['amount', typedScalar('uint256', '42')]
  ])
const permitDomain = contract =>
  typedStruct('EIP712Domain', [
    ['name', typedScalar('string', contract === permit2Address ? 'Permit2' : 'Token')],
    ['chainId', typedScalar('uint256', '1')],
    ['verifyingContract', typedScalar('address', contract)]
  ])
const permitSummary = (message, contract = permit2Address, digestHex = `0x${digest}`) =>
  summary('evm.typed-data.v1', 'eip155:1', 'message', {
    signer: permitOwner,
    primaryType: message.typeName,
    domain: permitDomain(contract),
    message,
    digestHex
  })

function permit2BatchDigest(primaryType, arraySuffix = '[]') {
  const transfer = primaryType === 'PermitBatchTransferFrom'
  return hashTypedData({
    domain: { name: 'Permit2', chainId: 1, verifyingContract: permit2Address },
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' }
      ],
      ...(transfer
        ? {
            TokenPermissions: [
              { name: 'token', type: 'address' },
              { name: 'amount', type: 'uint256' }
            ],
            PermitBatchTransferFrom: [
              { name: 'permitted', type: `TokenPermissions${arraySuffix}` },
              { name: 'spender', type: 'address' },
              { name: 'nonce', type: 'uint256' },
              { name: 'deadline', type: 'uint256' }
            ]
          }
        : {
            PermitDetails: [
              { name: 'token', type: 'address' },
              { name: 'amount', type: 'uint160' },
              { name: 'expiration', type: 'uint48' },
              { name: 'nonce', type: 'uint48' }
            ],
            PermitBatch: [
              { name: 'details', type: `PermitDetails${arraySuffix}` },
              { name: 'spender', type: 'address' },
              { name: 'sigDeadline', type: 'uint256' }
            ]
          })
    },
    primaryType,
    message: transfer
      ? {
          permitted: [1, 2].map(() => ({ token: permitToken, amount: 42n })),
          spender: permitSpender,
          nonce: 1n,
          deadline: 500n
        }
      : {
          details: [1, 2].map(() => ({
            token: permitToken,
            amount: 42n,
            expiration: 400n,
            nonce: 1n
          })),
          spender: permitSpender,
          sigDeadline: 500n
        }
  })
}

test('decodes only canonical EIP-2612 and Permit2 allowance and transfer permissions', () => {
  const permit = permitSummary(
    typedStruct('Permit', [
      ['owner', typedScalar('address', permitOwner)],
      ['spender', typedScalar('address', permitSpender)],
      ['value', typedScalar('uint256', '42')],
      ['nonce', typedScalar('uint256', '1')],
      ['deadline', typedScalar('uint256', '500')]
    ]),
    permitToken
  )
  const single = permitSummary(
    typedStruct('PermitSingle', [
      ['details', permitDetails()],
      ['spender', typedScalar('address', permitSpender)],
      ['sigDeadline', typedScalar('uint256', '500')]
    ])
  )
  const batch = permitSummary(
    typedStruct('PermitBatch', [
      ['details', typedArray('PermitDetails', [permitDetails(), permitDetails()])],
      ['spender', typedScalar('address', permitSpender)],
      ['sigDeadline', typedScalar('uint256', '500')]
    ]),
    permit2Address,
    permit2BatchDigest('PermitBatch')
  )
  const transfer = permitSummary(
    typedStruct('PermitTransferFrom', [
      ['permitted', tokenPermissions()],
      ['spender', typedScalar('address', permitSpender)],
      ['nonce', typedScalar('uint256', '1')],
      ['deadline', typedScalar('uint256', '500')]
    ])
  )
  const batchTransfer = permitSummary(
    typedStruct('PermitBatchTransferFrom', [
      ['permitted', typedArray('TokenPermissions', [tokenPermissions(), tokenPermissions()])],
      ['spender', typedScalar('address', permitSpender)],
      ['nonce', typedScalar('uint256', '1')],
      ['deadline', typedScalar('uint256', '500')]
    ]),
    permit2Address,
    permit2BatchDigest('PermitBatchTransferFrom')
  )

  for (const [input, protocol, kind, amountBits, count] of [
    [permit, 'Permit', 'allowance', 256, 1],
    [single, 'Permit2', 'allowance', 160, 1],
    [batch, 'Permit2', 'allowance', 160, 2],
    [transfer, 'Permit2', 'transfer', 256, 1],
    [batchTransfer, 'Permit2', 'transfer', 256, 2]
  ]) {
    const before = JSON.stringify(input)
    const decoded = decodeEvmPermitReview(input)
    expect(decoded).toMatchObject({
      protocol,
      kind,
      owner: permitOwner,
      spender: permitSpender,
      verifyingContract: input.fields.domain.fields[2].value.value,
      signatureDeadlineRaw: '500'
    })
    expect(decoded.tokens).toHaveLength(count)
    expect(decoded.tokens[0]).toMatchObject({
      contractAddress: permitToken,
      amountRaw: '42',
      amountBits
    })
    expect(JSON.stringify(input)).toBe(before)
  }
})

test('falls back for altered permit authority, domain, or signed schema', () => {
  const base = permitSummary(
    typedStruct('PermitSingle', [
      ['details', permitDetails()],
      ['spender', typedScalar('address', permitSpender)],
      ['sigDeadline', typedScalar('uint256', '500')]
    ])
  )
  const altered = change => {
    const copy = structuredClone(base)
    change(copy)
    return copy
  }
  const cases = [
    altered(input => {
      input.chainId = 'eip155:56'
    }),
    altered(input => {
      input.fields.domain.fields.splice(1, 1)
    }),
    altered(input => {
      input.fields.domain.fields[0].value.value = 'Fake Permit2'
    }),
    altered(input => {
      input.fields.domain.fields[2].value.value = permitToken
    }),
    altered(input => {
      input.fields.message.fields.push({
        name: 'witness',
        value: typedScalar('bytes32', `0x${digest}`)
      })
    }),
    altered(input => {
      input.fields.message.fields[0].value.fields[1].value.value = (1n << 160n).toString()
    }),
    altered(input => {
      input.fields.message.fields[0].value.fields[2].value.solidityType = 'uint256'
    }),
    altered(input => {
      input.fields.message.fields[1].value.value = '0xbroken'
    }),
    altered(input => {
      input.fields.message.fields[2].value.value = '-1'
    }),
    altered(input => {
      input.fields.message.fields.reverse()
    }),
    altered(input => {
      input.fields.primaryType = 'PermitWitnessTransferFrom'
    })
  ]
  for (const input of cases) expect(decodeEvmPermitReview(input)).toBeNull()

  const wrongOwner = permitSummary(
    typedStruct('Permit', [
      ['owner', typedScalar('address', permitSpender)],
      ['spender', typedScalar('address', permitSpender)],
      ['value', typedScalar('uint256', '42')],
      ['nonce', typedScalar('uint256', '1')],
      ['deadline', typedScalar('uint256', '500')]
    ]),
    permitToken
  )
  expect(decodeEvmPermitReview(wrongOwner)).toBeNull()

  const fixedArray = permitSummary(
    typedStruct('PermitBatch', [
      ['details', typedArray('PermitDetails', [permitDetails(), permitDetails()])],
      ['spender', typedScalar('address', permitSpender)],
      ['sigDeadline', typedScalar('uint256', '500')]
    ]),
    permit2Address,
    permit2BatchDigest('PermitBatch', '[2]')
  )
  expect(decodeEvmPermitReview(fixedArray)).toBeNull()
})

test('presents exact signed token permissions with trusted metadata and raw typed data', () => {
  const input = permitSummary(
    typedStruct('PermitSingle', [
      [
        'details',
        typedStruct('PermitDetails', [
          ['token', typedScalar('address', permitToken)],
          ['amount', typedScalar('uint160', '6000000')],
          ['expiration', typedScalar('uint48', '400')],
          ['nonce', typedScalar('uint48', '1')]
        ])
      ],
      ['spender', typedScalar('address', permitSpender)],
      ['sigDeadline', typedScalar('uint256', '500')]
    ])
  )
  const before = JSON.stringify(input)
  const known = buildSigningSummaryReviewModel(input, {
    tokenMetadata: [{ contractAddress: permitToken, symbol: 'USDC', decimals: 6 }]
  })
  expect(known.title).toBe('Token authorization')
  expect(known.tokenAuthorization).toMatchObject({
    protocol: 'Permit2',
    kind: 'allowance',
    owner: permitOwner,
    spender: permitSpender,
    tokens: [{ contractAddress: permitToken, amount: '6', symbol: 'USDC', unlimited: false }]
  })
  const signedRows = known.sections.find(section => section.title === 'Typed data').rows
  expect(signedRows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ label: 'Domain.chainId', value: 'uint256 · 1' }),
      expect.objectContaining({
        label: 'Domain.verifyingContract',
        value: `address · ${permit2Address}`
      }),
      expect.objectContaining({ label: 'Message.details.amount', value: 'uint160 · 6000000' }),
      expect.objectContaining({ label: 'Message.details.expiration', value: 'uint48 · 400' }),
      expect.objectContaining({ label: 'Message.details.nonce', value: 'uint48 · 1' }),
      expect.objectContaining({ label: 'Message.spender', value: `address · ${permitSpender}` }),
      expect.objectContaining({ label: 'Message.sigDeadline', value: 'uint256 · 500' }),
      expect.objectContaining({ label: 'Digest', value: `0x${digest}` })
    ])
  )
  const unknown = buildSigningSummaryReviewModel(input)
  expect(unknown.tokenAuthorization.tokens[0]).toMatchObject({
    amount: '6000000',
    symbol: null,
    unlimited: false
  })

  const maximumAllowance = structuredClone(input)
  maximumAllowance.fields.message.fields[0].value.fields[1].value.value = (
    (1n << 160n) -
    1n
  ).toString()
  expect(
    buildSigningSummaryReviewModel(maximumAllowance).tokenAuthorization.tokens[0].unlimited
  ).toBe(true)

  const maximumTransfer = permitSummary(
    typedStruct('PermitTransferFrom', [
      [
        'permitted',
        typedStruct('TokenPermissions', [
          ['token', typedScalar('address', permitToken)],
          ['amount', typedScalar('uint256', ((1n << 256n) - 1n).toString())]
        ])
      ],
      ['spender', typedScalar('address', permitSpender)],
      ['nonce', typedScalar('uint256', '1')],
      ['deadline', typedScalar('uint256', '500')]
    ])
  )
  const transferModel = buildSigningSummaryReviewModel(maximumTransfer)
  expect(transferModel.title).toBe('Token transfer authorization')
  expect(transferModel.tokenAuthorization.tokens[0].unlimited).toBe(false)
  expect(JSON.stringify(input)).toBe(before)
})

test('formats EVM approval amounts and addresses without changing the signing summary', () => {
  const original = baseSummaries.find(item => item.schema === 'evm.transaction.v1')
  const input = {
    ...original,
    fields: { ...original.fields, valueWei: '2000000000000000', maximumFeeWei: '27019822240488' }
  }
  const before = JSON.stringify(input)
  const model = buildSigningSummaryReviewModel(input, {
    nativeCurrency: { symbol: 'ETH', decimals: 18 },
    directContract: true
  })
  const rows = model.sections[0].rows
  expect(rows.find(row => row.label === 'From')).toMatchObject({
    value: '0x1111...111111',
    title: input.fields.from
  })
  expect(rows.find(row => row.label === 'Value')).toMatchObject({ value: '0.002 ETH' })
  expect(rows.find(row => row.label === 'Value').title).toBeUndefined()
  expect(rows.find(row => row.label === 'Maximum fee')).toMatchObject({
    value: '0.00002702 ETH',
    amount: { value: '0.000027019822240488', symbol: 'ETH', profile: 'fee' }
  })
  expect(rows.find(row => row.label === 'Maximum fee').title).toBeUndefined()
  expect(rows.find(row => row.label === 'Execution').value).toBe('Public on-chain')
  expect(JSON.stringify(input)).toBe(before)
  const tiny = buildSigningSummaryReviewModel(original, {
    nativeCurrency: { symbol: 'BNB', decimals: 18 }
  })
  expect(tiny.sections[0].rows.find(row => row.label === 'Value')).toMatchObject({
    value: '<0.00000001 BNB',
    amount: { value: '0.000000000000000001', symbol: 'BNB', profile: 'review' }
  })
})

test('shows requested ERC-20 call arguments only for canonical calldata of known tokens', () => {
  const original = baseSummaries.find(item => item.schema === 'evm.transaction.v1')
  const word = value => value.toString(16).padStart(64, '0')
  const addressWord = address => address.slice(2).padStart(64, '0')
  const tokenContract = original.fields.to
  const recipient = '0x3333333333333333333333333333333333333333'
  const sender = '0x4444444444444444444444444444444444444444'
  const options = {
    nativeCurrency: { symbol: 'ETH', decimals: 18 },
    tokenMetadata: [{ contractAddress: tokenContract, symbol: 'USDC', decimals: 6 }]
  }
  const reviewCall = calldata => {
    const input = {
      ...original,
      fields: {
        ...original.fields,
        valueWei: '0',
        calldata: content('hex', calldata),
        methodSelector: calldata.slice(0, 10)
      }
    }
    return buildSigningSummaryReviewModel(input, options)
  }
  const approve = reviewCall(`0x095ea7b3${addressWord(recipient)}${word(1_500_000)}`)
  const requestRows = approve.sections.find(section => section.title === 'Calldata request').rows
  expect(approve.sections[0].rows.find(row => row.label === 'Native value')).toMatchObject({
    value: '0 ETH'
  })
  expect(requestRows.find(row => row.label === 'Requested spender')).toMatchObject({
    title: recipient
  })
  expect(requestRows.find(row => row.label === 'Requested allowance')).toMatchObject({
    value: '1.5 USDC'
  })
  expect(approve.sections.find(section => section.title === 'Contract data').rows).toEqual(
    expect.arrayContaining([expect.objectContaining({ label: 'Calldata' })])
  )

  const transfer = reviewCall(`0xa9059cbb${addressWord(recipient)}${word(2_000_000)}`)
  expect(transfer.sections.find(section => section.title === 'Calldata request').rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ label: 'Requested recipient', title: recipient }),
      expect.objectContaining({ label: 'Requested amount', value: '2 USDC' })
    ])
  )
  const transferFrom = reviewCall(
    `0x23b872dd${addressWord(sender)}${addressWord(recipient)}${word(3_000_000)}`
  )
  expect(transferFrom.sections.find(section => section.title === 'Calldata request').rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ label: 'Requested sender', title: sender }),
      expect.objectContaining({ label: 'Requested recipient', title: recipient })
    ])
  )

  const unlimited = `0x095ea7b3${addressWord(recipient)}${'f'.repeat(64)}`
  expect(
    reviewCall(unlimited)
      .sections.find(section => section.title === 'Calldata request')
      .rows.find(row => row.label === 'Requested allowance').value
  ).toBe('Unlimited')
  for (const calldata of [
    unlimited,
    `0x23b872dd${addressWord(sender)}${addressWord(recipient)}${word(42)}`
  ]) {
    const unknownToken = buildSigningSummaryReviewModel(
      {
        ...original,
        fields: {
          ...original.fields,
          calldata: content('hex', calldata),
          methodSelector: calldata.slice(0, 10)
        }
      },
      { nativeCurrency: options.nativeCurrency }
    )
    expect(unknownToken.sections.some(section => section.title === 'Calldata request')).toBe(false)
    expect(unknownToken.sections[0].rows.find(row => row.label === 'Contract')).toMatchObject({
      title: tokenContract
    })
    expect(unknownToken.sections.find(section => section.title === 'Contract data').rows).toEqual(
      expect.arrayContaining([expect.objectContaining({ label: 'Calldata', value: calldata })])
    )
  }

  const malformed = [
    `0x095ea7b3${addressWord(recipient)}${word(1)}00`,
    `0x095ea7b3${'f'.repeat(24)}${recipient.slice(2)}${word(1)}`,
    `0x095ea7b3${addressWord(recipient)}${word(1).slice(2)}`
  ]
  for (const calldata of malformed) {
    expect(
      reviewCall(calldata).sections.some(section => section.title === 'Calldata request')
    ).toBe(false)
  }
})

const tronOwner = 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH'
const tronReceiver = 'TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8'

function tronTransaction(contract, summaryReview = review, overrides = {}) {
  return summary(
    'tron.transaction.v1',
    'tron:0x2b6653dc',
    'transaction',
    {
      signer: tronOwner,
      owner: contract.owner,
      ownerMatchesSigner: contract.owner === tronOwner,
      permissionId: 0,
      transactionId: digest,
      rawData: { byteLength: 128, sha256: digest },
      refBlockBytes: 'abcd',
      refBlockNum: '123',
      refBlockHash: '11'.repeat(8),
      expirationMs: '1700000060000',
      timestampMs: '1700000000000',
      feeLimitSun: '100000000',
      memo: content('utf8', ''),
      existingSigners: [],
      contract,
      ...overrides
    },
    summaryReview
  )
}

const tronContracts = [
  { type: 'transfer', owner: tronOwner, to: tronReceiver, amountSun: '1' },
  {
    type: 'transfer-asset',
    owner: tronOwner,
    to: tronReceiver,
    assetName: content('utf8', '1002000'),
    amountRaw: '2'
  },
  {
    type: 'vote-witness',
    owner: tronOwner,
    votes: [{ voteAddress: tronReceiver, voteCount: '3' }]
  },
  {
    type: 'trigger-smart-contract',
    owner: tronOwner,
    contractAddress: tronReceiver,
    callValueSun: '0',
    callTokenValue: '0',
    tokenId: '0',
    calldata: content('hex', '0xa9059cbb'),
    methodSelector: '0xa9059cbb',
    interpretation: { kind: 'trc20-transfer', to: tronReceiver, amountRaw: '4' }
  },
  { type: 'freeze-balance-v2', owner: tronOwner, resource: 'energy', amountSun: '5' },
  { type: 'unfreeze-balance-v2', owner: tronOwner, resource: 'bandwidth', amountSun: '6' },
  { type: 'withdraw-expire-unfreeze', owner: tronOwner },
  {
    type: 'delegate-resource',
    owner: tronOwner,
    receiver: tronReceiver,
    resource: 'energy',
    amountSun: '7',
    locked: true,
    lockPeriod: '28800'
  },
  {
    type: 'undelegate-resource',
    owner: tronOwner,
    receiver: tronReceiver,
    resource: 'bandwidth',
    amountSun: '8'
  },
  { type: 'cancel-all-unfreeze-v2', owner: tronOwner }
]

test.describe('Signing summary review model', () => {
  test('renders every frozen schema with explicit request and chain rows after the action details', () => {
    const summaries = [
      baseSummaries[0],
      ...baseSummaries.slice(1, 9),
      tronTransaction(tronContracts[0]),
      ...baseSummaries.slice(9)
    ]
    expect(summaries.map(item => item.schema).sort()).toEqual([...SIGNING_SUMMARY_SCHEMAS].sort())

    for (const item of summaries) {
      const model = buildSigningSummaryReviewModel(item)
      expect(model.title.length).toBeGreaterThan(0)
      expect(model.operation).toBe(item.operation)
      expect(model.sections.at(-1)?.rows).toEqual([
        { label: 'Schema', value: item.schema, code: true, breakAll: true },
        { label: 'Chain ID', value: item.chainId, code: true, breakAll: true }
      ])
    }
  })

  test('renders all ten supported TRON contracts without a generic fallback', () => {
    expect(
      tronContracts.map(contract => buildSigningSummaryReviewModel(tronTransaction(contract)).title)
    ).toEqual([
      'Send TRX',
      'Send TRC-10 token',
      'Vote for witnesses',
      'Send TRC-20 token',
      'Freeze TRX',
      'Unfreeze TRX',
      'Withdraw unfrozen TRX',
      'Delegate resources',
      'Undelegate resources',
      'Cancel all unfreezes'
    ])
  })

  test('does not claim a reviewable EVM calldata request is blocked', () => {
    const evmCall = structuredClone(baseSummaries[2])
    evmCall.review = { level: 'caution', issues: [{ code: 'unrecognized-call' }] }
    evmCall.fields.calldata = content('hex', '0x12345678')
    evmCall.fields.methodSelector = '0x12345678'

    const model = buildSigningSummaryReviewModel(evmCall)
    expect(model.level).toBe('caution')
    expect(model.issues[0].description).toContain('Verify the destination and full calldata')
    expect(model.issues[0].description).not.toContain('will not sign')
  })

  test('shows EVM per-gas fees in GWEI without losing fractional precision', () => {
    const evm = structuredClone(baseSummaries[2])
    evm.fields.gasPriceWei = '1500000000'
    evm.fields.maxFeePerGasWei = '2123456789'
    evm.fields.maxPriorityFeePerGasWei = '250000000'

    const rows = buildSigningSummaryReviewModel(evm).sections.flatMap(section => section.rows)
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Gas price', value: '1.5 GWEI' }),
        expect.objectContaining({ label: 'Max fee per gas', value: '2.123456789 GWEI' }),
        expect.objectContaining({ label: 'Priority fee per gas', value: '0.25 GWEI' })
      ])
    )
  })

  test('shows Solana total fee, compute unit price, and maximum priority fee', () => {
    const solana = structuredClone(baseSummaries[7])
    solana.fields.feeLamports = '5050'
    solana.fields.computeUnitLimit = '200000'
    solana.fields.computeUnitPriceMicroLamports = '250'
    solana.fields.maximumPriorityFeeLamports = '50'
    solana.fields.simulationStatus = 'succeeded'
    solana.fields.simulationUnitsConsumed = '12345'
    solana.fields.instructions = [
      {
        index: 0,
        programId: 'ComputeBudget111111111111111111111111111111',
        accounts: [],
        data: content('base64', 'AsANAwA='),
        interpretation: { kind: 'compute-unit-limit', units: '200000' }
      },
      {
        index: 1,
        programId: 'ComputeBudget111111111111111111111111111111',
        accounts: [],
        data: content('base64', 'A/oAAAAAAAAA'),
        interpretation: { kind: 'compute-unit-price', microLamports: '250' }
      }
    ]
    const rows = buildSigningSummaryReviewModel(solana).sections.flatMap(section => section.rows)
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'RPC total fee', value: '5050 lamports' }),
        expect.objectContaining({ label: 'CU price', value: '250 micro-lamports/CU' }),
        expect.objectContaining({ label: 'Max priority fee', value: '50 lamports' }),
        expect.objectContaining({ label: 'Simulated units', value: '12345' })
      ])
    )
  })

  test('shows Solana token delegations, authority changes and closures', () => {
    const solana = structuredClone(baseSummaries[7])
    solana.review = {
      level: 'caution',
      issues: [
        { code: 'token-approval', subjectIndex: 0 },
        { code: 'authority-change', subjectIndex: 1 }
      ]
    }
    const tokenProgram = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
    solana.fields.instructions = [
      {
        index: 0,
        programId: tokenProgram,
        accounts: [],
        data: content('base64', 'BPQBAAAAAAAA'),
        interpretation: {
          kind: 'spl-token-approve',
          source: 'TokenAccount1111111111111111111111111111111',
          delegate: 'Delegate11111111111111111111111111111111111',
          owner: 'FeePayer111111111111111111111111111111111',
          amountRaw: '500',
          mint: null,
          decimals: null
        }
      },
      {
        index: 1,
        programId: tokenProgram,
        accounts: [],
        data: content('base64', 'BgAA'),
        interpretation: {
          kind: 'spl-token-set-authority',
          target: 'TokenAccount1111111111111111111111111111111',
          currentAuthority: 'FeePayer111111111111111111111111111111111',
          authorityType: 2,
          newAuthority: null
        }
      },
      {
        index: 2,
        programId: tokenProgram,
        accounts: [],
        data: content('base64', 'CQ=='),
        interpretation: {
          kind: 'spl-token-close-account',
          account: 'TokenAccount1111111111111111111111111111111',
          destination: 'FeePayer111111111111111111111111111111111',
          owner: 'FeePayer111111111111111111111111111111111'
        }
      }
    ]
    const model = buildSigningSummaryReviewModel(solana)
    const rows = model.sections.flatMap(section => section.rows)
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Action',
          value: 'Approve token delegate',
          tone: 'danger'
        }),
        expect.objectContaining({
          label: 'Delegate',
          value: 'Delegate11111111111111111111111111111111111'
        }),
        expect.objectContaining({
          label: 'Action',
          value: 'Change token authority',
          tone: 'danger'
        }),
        expect.objectContaining({ label: 'Authority type', value: 'Account owner' }),
        expect.objectContaining({ label: 'New authority', value: 'None (removed)' }),
        expect.objectContaining({ label: 'Action', value: 'Close token account' }),
        expect.objectContaining({
          label: 'Rent destination',
          value: 'FeePayer111111111111111111111111111111111'
        })
      ])
    )
    expect(JSON.stringify(model)).toContain('Token authority change')
  })

  test('makes approval, permission, multisign, and unknown calldata risks visible', () => {
    const maxAllowance =
      '115792089237316195423570985008687907853269984665640564039457584007913129639935'
    const approvalContract = {
      ...tronContracts[3],
      methodSelector: '0x095ea7b3',
      interpretation: { kind: 'trc20-approve', spender: tronReceiver, amountRaw: maxAllowance }
    }
    const caution = buildSigningSummaryReviewModel(
      tronTransaction(
        { ...approvalContract, owner: tronReceiver },
        {
          level: 'caution',
          issues: [
            { code: 'active-permission' },
            { code: 'owner-signer-mismatch' },
            { code: 'multisign' },
            { code: 'token-approval' },
            { code: 'unlimited-token-approval' }
          ]
        },
        { permissionId: 2, existingSigners: [tronReceiver] }
      )
    )
    expect(caution.level).toBe('caution')
    expect(caution.issues.map(issue => issue.title)).toEqual([
      'Unlimited token approval',
      'Token spending approval',
      'Owner and signer differ',
      'TRON active permission',
      'Partially signed transaction'
    ])

    const blocked = buildSigningSummaryReviewModel(
      tronTransaction(
        { ...tronContracts[3], interpretation: { kind: 'unrecognized' } },
        { level: 'blocked', issues: [{ code: 'unrecognized-call' }] }
      )
    )
    expect(blocked.title).toBe('Unknown smart contract call')
    expect(blocked.level).toBe('blocked')
    expect(blocked.issues[0].description).toContain('will not sign')
  })

  test('presents typed-data fields without exposing the internal tagged-value envelope', () => {
    const model = buildSigningSummaryReviewModel(
      summary('evm.typed-data.v1', 'eip155:1', 'message', {
        signer: '0x1111111111111111111111111111111111111111',
        primaryType: 'Message',
        domain: {
          kind: 'struct',
          typeName: 'EIP712Domain',
          fields: [
            {
              name: 'name',
              value: { kind: 'scalar', solidityType: 'string', value: 'Noir Wallet' }
            }
          ]
        },
        message: {
          kind: 'struct',
          typeName: 'Message',
          fields: [
            {
              name: 'contents',
              value: { kind: 'scalar', solidityType: 'string', value: 'Ownership proof' }
            }
          ]
        },
        digestHex: `0x${digest}`
      })
    )

    const typedData = model.sections.find(section => section.title === 'Typed data')
    expect(typedData?.rows).toContainEqual({
      label: 'Domain.name',
      value: 'string · Noir Wallet',
      code: true
    })
    expect(typedData?.rows).toContainEqual({
      label: 'Message.contents',
      value: 'string · Ownership proof',
      code: true
    })
    expect(JSON.stringify(typedData)).not.toContain('"kind":"scalar"')
  })

  test('keeps Advanced typed-data rows as solidityType and value for an Order', () => {
    const usdt = '0xdAC17F958D2ee523a2206206994597C13D831ec7'
    const model = buildSigningSummaryReviewModel(
      summary('evm.typed-data.v1', 'eip155:1', 'message', {
        signer: '0x1111111111111111111111111111111111111111',
        primaryType: 'Order',
        domain: typedStruct('EIP712Domain', [
          ['name', typedScalar('string', 'Gnosis Protocol')],
          ['chainId', typedScalar('uint256', '1')]
        ]),
        message: typedStruct('Order', [
          ['sellToken', typedScalar('address', usdt)],
          ['sellAmount', typedScalar('uint256', '1000000')],
          ['validTo', typedScalar('uint32', '1735689600')],
          ['kind', typedScalar('string', 'sell')],
          ['partiallyFillable', typedScalar('bool', 'false')]
        ]),
        digestHex: `0x${digest}`
      }),
      {
        nativeCurrency: { symbol: 'ETH', decimals: 18 },
        tokenMetadata: [{ contractAddress: usdt, symbol: 'USDT', decimals: 6 }]
      }
    )
    const typedData = model.sections.find(section => section.title === 'Typed data')
    expect(typedData?.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Message.sellToken',
          value: `address · ${usdt}`
        }),
        expect.objectContaining({
          label: 'Message.sellAmount',
          value: 'uint256 · 1000000'
        }),
        expect.objectContaining({
          label: 'Message.validTo',
          value: 'uint32 · 1735689600'
        }),
        expect.objectContaining({
          label: 'Message.kind',
          value: 'string · sell'
        }),
        expect.objectContaining({
          label: 'Message.partiallyFillable',
          value: 'bool · false'
        })
      ])
    )
  })

  test('keeps the renderer independent from runtime, Worker, store, and WASM inputs', () => {
    const source = [
      '../../../src/services/hardware/signing-review/index.ts',
      '../../../src/services/hardware/signing-review/protocol-review.ts',
      '../../../src/services/hardware/signing-review/tron-review.ts',
      '../../../src/services/hardware/signing-review/review-model.ts',
      '../../../src/popup/components/signing/SigningSummaryReview.tsx'
    ]
      .map(file => readFileSync(new URL(file, import.meta.url), 'utf8'))
      .join('\n')

    expect(source).not.toMatch(/\bany\b|chrome\.|postMessage|WORKER_RPC/i)
    expect(source).not.toMatch(/@\/store|zcash-wallet-runtime/)
    expect(source).toMatch(/disabled=\{isBlocked \|\| confirmDisabled\}/)
  })

  test('names a NEAR swap signing step from the signed transaction actions', () => {
    const digest = '00'.repeat(32)
    const content = (encoding = 'utf8', value = 'hello') => ({
      encoding,
      value,
      byteLength: value.length,
      sha256: digest
    })
    const nearSwap = (methodName, receiverId) =>
      summary('near.transaction.v1', 'near:mainnet', 'transaction', {
        signerId: 'alice.near',
        publicKey: 'ed25519:public-key',
        nonce: '1',
        receiverId,
        blockHash: digest,
        actions: [
          {
            kind: 'function-call',
            methodName,
            args: content('base64', 'e30='),
            gas: '1',
            depositYocto: '1'
          }
        ]
      })
    expect(ledgerSigningStepTitle(nearSwap('storage_deposit', 'token.near'))).toBe(
      'Register token storage'
    )
    expect(ledgerSigningStepTitle(nearSwap('ft_transfer', 'token.near'))).toBe('Token transfer')
    expect(ledgerSigningStepTitle(nearSwap('ft_transfer_call', 'pool.near'))).toBe(
      'Swap token deposit'
    )
    expect(
      ledgerSigningStepTitle(baseSummaries[11], {
        clusterTransfer: {
          sequence: 1,
          total: 3,
          amountRaw: '1230000000000000000000000',
          decimals: 24,
          symbol: 'NEAR'
        }
      })
    ).toBe('Transfer 1/3 · 1.23 NEAR')
  })

  test('keeps durable Send and Swap titles when the review title is generic', () => {
    const presentation = ledgerSigningEvmPresentation('eip155:1', 'mainnet')
    const nativeSend = summary('evm.transaction.v1', 'eip155:1', 'transaction', {
      ...baseSummaries[2].fields,
      valueWei: '100000000000000000'
    })
    expect(ledgerDurableStepTitle(nativeSend, 'Send', { evmPresentation: presentation })).toBe(
      'Send 0.1 ETH'
    )
    expect(ledgerDurableStepTitle(baseSummaries[5], 'Send')).toBe('Send')
    expect(ledgerDurableStepTitle(baseSummaries[5], 'Swap')).toBe('Swap')
    const swapCall = summary('evm.transaction.v1', 'eip155:1', 'transaction', {
      ...baseSummaries[2].fields,
      valueWei: '0',
      calldata: content('hex', '0x12345678'),
      methodSelector: '0x12345678'
    })
    expect(ledgerSigningStepTitle(swapCall, { evmPresentation: presentation })).toBe(
      'Review EVM transaction'
    )
    expect(ledgerDurableStepTitle(swapCall, 'Swap', { evmPresentation: presentation })).toBe('Swap')
  })
})
