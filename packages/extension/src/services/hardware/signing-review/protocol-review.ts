import { formatEvmWeiAsGwei } from '@/core/chains/evm/fee-selection'
import type {
  BitcoinBip322MessageSummary,
  BitcoinPsbtSummary,
  DashPsbtSummary,
  EvmPersonalMessageSummary,
  EvmTransactionSummary,
  EvmTypedDataSummary,
  EvmTypedDataValue,
  NearActionSummary,
  NearDelegateActionSummary,
  NearNep413MessageSummary,
  NearTransactionSummary,
  SolanaMessageSummary,
  SolanaTransactionSummary,
  ZcashMessageSummary,
  ZcashTransactionSummary
} from '@/core/keyring/domain'
import type { Translator, MessageKey } from '@/i18n/translator'
import {
  createReviewRows,
  type SigningSummaryReviewPresentation,
  type SigningSummaryReviewRow,
  type TokenAuthorizationReview
} from './review-model'
import { decodeEvmPermitReview } from '@/infrastructure/chains/evm/evm-permit-review'
import {
  isDisplayedErc20Symbol,
  type DisplayedErc20Metadata
} from '@/core/chains/evm/displayed-erc20-metadata'
import { decodeErc20CalldataRequest } from '@/core/chains/evm/contract-call-classification'
import { formatSortAddress } from '@/lib/format'
import {
  formatAmount,
  formatBaseUnitDecimalAmount,
  formatFeeAmount,
  formatReviewAmount
} from '@/lib/number-format'

export interface EvmReviewPresentationOptions {
  readonly nativeCurrency?: { readonly symbol: string; readonly decimals: number }
  readonly directContract?: boolean
  readonly tokenMetadata?: readonly {
    readonly contractAddress: string
    readonly symbol: string
    readonly decimals: number
  }[]
  readonly displayTokenMetadata?: readonly DisplayedErc20Metadata[]
  readonly localAccounts?: readonly {
    readonly address: string
    readonly walletName: string
    readonly accountName: string
  }[]
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const NATIVE_TOKEN_SENTINELS = new Set([
  '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
  '0x0000000000000000000000000000000000000000'
])
const ORDER_PRIMARY_TYPES = new Set(['Order', 'OrderComponents'])
const ORDER_TIME_FIELDS = new Set(['validTo', 'startTime', 'endTime'])
const TOKEN_MESSAGE_FIELDS = new Set(['sellToken', 'buyToken', 'token'])

export function evmReviewLocalAccountsFromCatalog(
  catalog: {
    readonly accounts: readonly {
      readonly walletDisplayName: string
      readonly accountDisplayName: string
      readonly networks: readonly {
        readonly chain: { readonly family: string }
        readonly addresses: readonly { readonly value: string }[]
        readonly privateExecutionAddress?: string
      }[]
    }[]
  } | null
): NonNullable<EvmReviewPresentationOptions['localAccounts']> {
  if (!catalog) return []
  const accounts: {
    address: string
    walletName: string
    accountName: string
  }[] = []
  for (const account of catalog.accounts) {
    for (const network of account.networks) {
      if (network.chain.family !== 'evm') continue
      for (const address of network.addresses) {
        accounts.push({
          address: address.value,
          walletName: account.walletDisplayName,
          accountName: account.accountDisplayName
        })
      }
      if (network.privateExecutionAddress) {
        accounts.push({
          address: network.privateExecutionAddress,
          walletName: account.walletDisplayName,
          accountName: account.accountDisplayName
        })
      }
    }
  }
  return accounts
}

const MAX_UINT256 = ((1n << 256n) - 1n).toString()

function evmRequestedTokenCallRows(
  summary: EvmTransactionSummary,
  options: EvmReviewPresentationOptions,
  t: Translator
): readonly SigningSummaryReviewRow[] {
  const { reviewRow } = createReviewRows(t)
  const contract = summary.fields.to
  if (contract === null || summary.fields.calldata.encoding !== 'hex') return []
  const request = decodeErc20CalldataRequest(summary.fields.calldata.value)
  if (!request) return []
  const knownToken = options.tokenMetadata?.find(
    token => token.contractAddress.toLowerCase() === contract.toLowerCase()
  )
  // ERC-721 shares approve/transferFrom selectors; the selector alone cannot establish ERC-20 semantics.
  if (
    !knownToken ||
    !Number.isInteger(knownToken.decimals) ||
    knownToken.decimals < 0 ||
    knownToken.decimals > 255
  ) {
    return []
  }
  const amount = (raw: string) => {
    if (request.kind === 'approve' && raw === MAX_UINT256) {
      return t('dapp.unlimited')
    }
    return `${formatAmount(raw, knownToken.decimals)} ${knownToken.symbol}`
  }
  const addressRow = (label: string, value: string) =>
    reviewRow(label, formatSortAddress(value), { code: true, title: value })
  return [
    reviewRow(t('signing.requestedMethod'), request.kind, { code: true }),
    ...(request.kind === 'approve'
      ? [
          addressRow(t('signing.requestedSpender'), request.spender),
          reviewRow(t('signing.requestedAllowance'), amount(request.amountRaw), {
            code: true,
            breakAll: true
          })
        ]
      : request.kind === 'transfer'
        ? [
            addressRow(t('signing.requestedRecipient'), request.recipient),
            reviewRow(t('signing.requestedAmount'), amount(request.amountRaw), {
              code: true,
              breakAll: true
            })
          ]
        : [
            addressRow(t('signing.requestedSender'), request.sender),
            addressRow(t('signing.requestedRecipient'), request.recipient),
            reviewRow(t('signing.requestedAmount'), amount(request.amountRaw), {
              code: true,
              breakAll: true
            })
          ])
  ]
}

// SPL Token AuthorityType codes; Token-2022 extension types fall back to their raw code.
const SPL_TOKEN_AUTHORITY_TYPES: readonly MessageKey[] = Object.freeze([
  'signing.mintTokens',
  'signing.freezeAccount',
  'signing.accountOwner',
  'signing.closeAccount'
])

function splTokenAuthorityTypeLabel(code: number, t: Translator): string {
  const key = SPL_TOKEN_AUTHORITY_TYPES[code]
  return key ? t(key) : t('signing.typeCode', { code })
}

function assertNever(value: never): never {
  throw new Error(`Unsupported signing summary item: ${JSON.stringify(value)}`)
}

function formatWeiPerGasAsGwei(value: string | null): string | null {
  if (value === null) return null
  return `${formatEvmWeiAsGwei(value)} GWEI`
}

function typedDataRows(
  label: string,
  value: EvmTypedDataValue,
  t: Translator
): readonly SigningSummaryReviewRow[] {
  switch (value.kind) {
    case 'scalar':
      const breakAll = value.solidityType === 'address' || value.solidityType.startsWith('bytes')
      return [
        {
          label,
          value: `${value.solidityType} · ${value.value}`,
          code: true,
          ...(breakAll ? { breakAll: true } : {})
        }
      ]
    case 'struct':
      return value.fields.length === 0
        ? [{ label, value: `${value.typeName} ${t('signing.empty')}` }]
        : value.fields.flatMap(field => typedDataRows(`${label}.${field.name}`, field.value, t))
    case 'array':
      return value.items.length === 0
        ? [{ label, value: `${value.itemType}[] ${t('signing.empty')}` }]
        : value.items.flatMap((item, index) => typedDataRows(`${label}[${index}]`, item, t))
    default:
      return assertNever(value)
  }
}

function nearActionRows(
  action: NearActionSummary,
  index: number,
  t: Translator
): readonly SigningSummaryReviewRow[] {
  const { reviewRow, advancedRow, payloadDigestRows, canonicalContentRows } = createReviewRows(t)
  const prefix = t('signing.actionNumber', { number: index + 1 })
  switch (action.kind) {
    case 'create-account':
      return [reviewRow(prefix, t('signing.createAccount'))]
    case 'deploy-contract':
      return [
        reviewRow(prefix, t('signing.deployContract')),
        ...payloadDigestRows(t('signing.contractCode'), action.code)
      ]
    case 'function-call':
      return [
        reviewRow(prefix, t('signing.functionCall')),
        reviewRow(t('dapp.method'), action.methodName, { code: true }),
        reviewRow(t('signing.gas'), action.gas, { code: true }),
        reviewRow(t('signing.deposit'), `${action.depositYocto} yoctoNEAR`, { code: true }),
        ...canonicalContentRows(t('signing.arguments'), action.args)
      ]
    case 'transfer':
      return [
        reviewRow(prefix, t('activity.transfer')),
        reviewRow(t('signing.deposit'), `${action.depositYocto} yoctoNEAR`, { code: true })
      ]
    case 'stake':
      return [
        reviewRow(prefix, t('signing.stake')),
        reviewRow(t('signing.stake'), `${action.stakeYocto} yoctoNEAR`, { code: true }),
        reviewRow(t('signing.validatorKey'), action.publicKey, { code: true, breakAll: true })
      ]
    case 'add-key':
      return [
        reviewRow(prefix, t('signing.addKey')),
        advancedRow(t('signing.publicKey'), action.publicKey, { code: true, breakAll: true }),
        advancedRow(t('signing.nonce'), action.nonce, { code: true }),
        reviewRow(
          t('signing.permission'),
          action.permission.kind === 'full-access'
            ? t('signing.fullAccess')
            : `${t('signing.functionCall')} · ${action.permission.receiverId}`,
          { tone: action.permission.kind === 'full-access' ? 'warning' : 'default' }
        ),
        ...(action.permission.kind === 'function-call'
          ? [
              reviewRow(
                t('signing.allowance'),
                action.permission.allowanceYocto === null
                  ? t('dapp.unlimited')
                  : `${action.permission.allowanceYocto} yoctoNEAR`,
                { code: true }
              ),
              reviewRow(
                t('signing.methods'),
                action.permission.methodNames.length === 0
                  ? t('signing.allMethods')
                  : action.permission.methodNames.join(', '),
                { code: true, breakAll: true }
              )
            ]
          : [])
      ]
    case 'delete-key':
      return [
        reviewRow(prefix, t('signing.deleteKey')),
        advancedRow(t('signing.publicKey'), action.publicKey, { code: true, breakAll: true })
      ]
    case 'delete-account':
      return [
        reviewRow(prefix, t('signing.deleteAccount'), { tone: 'danger' }),
        reviewRow(t('signing.beneficiary'), action.beneficiaryId, { code: true, breakAll: true })
      ]
    case 'unrecognized':
      return [
        reviewRow(prefix, t('signing.unknownTag', { tag: action.actionTag }), { tone: 'danger' }),
        ...payloadDigestRows(t('signing.actionPayload'), action.payload)
      ]
    default:
      return assertNever(action)
  }
}

export function zcashTransactionReview(
  summary: ZcashTransactionSummary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { reviewRow, advancedRow, canonicalContentRows } = createReviewRows(t)
  return {
    title: summary.fields.kind === 'shield' ? t('signing.shieldZcash') : t('signing.sendZcash'),
    ...(summary.fields.kind === 'shield' ? { description: t('signing.shieldDetail') } : {}),
    sections: [
      {
        title: t('dapp.transaction'),
        rows: [
          advancedRow(t('signing.signer'), summary.fields.signer, { code: true, breakAll: true }),
          reviewRow(t('signing.fundingSource'), t(`signing.${summary.fields.fundingSource}`)),
          reviewRow(t('send.fee'), `${summary.fields.feeZats} zats`, { role: 'fee', code: true }),
          reviewRow(t('signing.transparentInputs'), `${summary.fields.transparentInputZats} zats`, {
            code: true
          }),
          reviewRow(t('signing.shieldedInputs'), `${summary.fields.shieldedInputZats} zats`, {
            code: true
          }),
          reviewRow(
            t('signing.transparentOutputs'),
            `${summary.fields.transparentOutputZats} zats`,
            {
              code: true
            }
          ),
          reviewRow(t('signing.shieldedOutputs'), `${summary.fields.shieldedOutputZats} zats`, {
            code: true
          })
        ]
      },
      {
        title: t('signing.recipients', { count: summary.fields.recipients.length }),
        rows: summary.fields.recipients.flatMap((recipient, index) => [
          reviewRow(`${t('portfolio.address')} ${index + 1}`, recipient.address, {
            code: true,
            breakAll: true
          }),
          reviewRow(`${t('send.amount')} ${index + 1}`, `${recipient.amountZats} zats`, {
            code: true
          }),
          ...(recipient.memo
            ? canonicalContentRows(`${t('activity.memo')} ${index + 1}`, recipient.memo)
            : [])
        ])
      }
    ]
  }
}

export function zcashMessageReview(
  summary: ZcashMessageSummary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { advancedRow, messageSection } = createReviewRows(t)
  return {
    title: t('signing.zcashMessage'),
    description: t('signing.zcashMessageDetail'),
    sections: [
      messageSection(summary.fields.message, [
        advancedRow(t('signing.signer'), summary.fields.signer, { code: true, breakAll: true })
      ])
    ]
  }
}

export function evmTransactionReview(
  summary: EvmTransactionSummary,
  options: EvmReviewPresentationOptions,
  t: Translator
): SigningSummaryReviewPresentation {
  const { reviewRow, advancedRow, canonicalContentRows } = createReviewRows(t)
  const currency = options.nativeCurrency
  const requestedTokenCallRows = evmRequestedTokenCallRows(summary, options, t)
  const amountRow = (label: string, raw: string, profile: 'fee' | 'review' = 'review') => {
    const role = profile === 'fee' ? 'fee' : undefined
    if (!currency) return reviewRow(label, `${raw} wei`, { code: true, role })
    const value = formatAmount(raw, currency.decimals)
    return reviewRow(
      label,
      `${profile === 'fee' ? formatFeeAmount(value) : formatReviewAmount(value).display} ${currency.symbol}`,
      {
        code: true,
        role,
        amount: { value, symbol: currency.symbol, profile }
      }
    )
  }
  return {
    title: summary.fields.to === null ? t('signing.createContract') : t('signing.evmTransaction'),
    ...(summary.fields.to === null ? { description: t('signing.deployDetail') } : {}),
    sections: [
      {
        title: t('dapp.transaction'),
        rows: [
          reviewRow(t('send.from'), formatSortAddress(summary.fields.from), {
            role: 'from',
            code: true,
            title: summary.fields.from
          }),
          reviewRow(
            summary.fields.to !== null && summary.fields.calldata.value !== '0x'
              ? t('signing.contract')
              : t('send.to'),
            summary.fields.to === null ? null : formatSortAddress(summary.fields.to),
            {
              code: true,
              title: summary.fields.to ?? undefined
            }
          ),
          amountRow(
            summary.fields.to === null || summary.fields.calldata.value !== '0x'
              ? t('signing.nativeValue')
              : t('dapp.value'),
            summary.fields.valueWei
          ),
          amountRow(t('signing.maxFee'), summary.fields.maximumFeeWei, 'fee'),
          ...(options.directContract
            ? [advancedRow(t('signing.execution'), t('signing.publicOnChain'))]
            : []),
          advancedRow(t('signing.gasLimit'), summary.fields.gasLimit, { code: true }),
          advancedRow(t('signing.nonce'), summary.fields.nonce, { code: true }),
          advancedRow(t('signing.transactionType'), summary.fields.transactionType),
          advancedRow(t('signing.selector'), summary.fields.methodSelector, { code: true }),
          advancedRow(t('signing.gasPrice'), formatWeiPerGasAsGwei(summary.fields.gasPriceWei), {
            code: true
          }),
          advancedRow(
            t('signing.maxGasFee'),
            formatWeiPerGasAsGwei(summary.fields.maxFeePerGasWei),
            {
              code: true
            }
          ),
          advancedRow(
            t('signing.priorityGasFee'),
            formatWeiPerGasAsGwei(summary.fields.maxPriorityFeePerGasWei),
            { code: true }
          )
        ]
      },
      ...(requestedTokenCallRows.length > 0
        ? [{ title: t('signing.calldataRequest'), rows: requestedTokenCallRows }]
        : []),
      {
        title: t('signing.contractData'),
        advanced: true,
        rows: [
          ...canonicalContentRows(t('signing.calldata'), summary.fields.calldata),
          reviewRow(t('signing.accessListEntries'), summary.fields.accessList.length)
        ]
      }
    ]
  }
}

export function evmPersonalMessageReview(
  summary: EvmPersonalMessageSummary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { messageSection } = createReviewRows(t)
  return {
    title: t('signing.evmMessage'),
    description: t('signing.evmMessageDetail'),
    sections: [messageSection(summary.fields.message)]
  }
}

function permitTime(raw: string, t: Translator, expiration = false): string {
  const seconds = BigInt(raw)
  if (expiration && seconds === 0n) return t('signing.onSubmission')
  // Keep timestamps outside the Date range exact instead of rendering an invalid date.
  if (seconds > 8_640_000_000_000n) return t('signing.unixTime', { time: raw })
  return `${new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'UTC'
  }).format(new Date(Number(seconds) * 1_000))} UTC`
}

function usableErc20Decimals(decimals: number): boolean {
  return Number.isInteger(decimals) && decimals >= 0 && decimals <= 255
}

function erc20PresentationMetadata(
  options: EvmReviewPresentationOptions,
  contractAddress: string
):
  | { readonly symbol: string; readonly decimals: number; readonly source: 'trusted' | 'display' }
  | undefined {
  const key = contractAddress.toLowerCase()
  const trusted = options.tokenMetadata?.find(
    candidate =>
      candidate.contractAddress.toLowerCase() === key && usableErc20Decimals(candidate.decimals)
  )
  if (trusted) return { symbol: trusted.symbol, decimals: trusted.decimals, source: 'trusted' }
  const displayed = options.displayTokenMetadata?.find(
    candidate =>
      candidate.contractAddress.toLowerCase() === key &&
      usableErc20Decimals(candidate.decimals) &&
      isDisplayedErc20Symbol(candidate.symbol)
  )
  if (!displayed) return undefined
  return { symbol: displayed.symbol, decimals: displayed.decimals, source: 'display' }
}

function localAccountLabel(
  address: string,
  accounts: EvmReviewPresentationOptions['localAccounts']
): string | undefined {
  const key = address.toLowerCase()
  const match = accounts?.find(account => account.address.toLowerCase() === key)
  return match ? `${match.walletName} · ${match.accountName}` : undefined
}

function typedDataTokenSymbol(
  address: string,
  options: EvmReviewPresentationOptions
): string | undefined {
  if (NATIVE_TOKEN_SENTINELS.has(address.toLowerCase())) {
    return options.nativeCurrency?.symbol
  }
  return erc20PresentationMetadata(options, address)?.symbol
}

function formatTypedDataMessageScalar(
  fieldName: string | undefined,
  value: Extract<EvmTypedDataValue, { kind: 'scalar' }>,
  primaryType: string,
  options: EvmReviewPresentationOptions,
  t: Translator
): string {
  const raw = value.value
  if (fieldName && TOKEN_MESSAGE_FIELDS.has(fieldName) && EVM_ADDRESS.test(raw)) {
    return typedDataTokenSymbol(raw, options) ?? raw
  }
  if (value.solidityType === 'address' && EVM_ADDRESS.test(raw)) {
    const account = localAccountLabel(raw, options.localAccounts)
    if (account) return account
  }
  if (
    fieldName &&
    ORDER_PRIMARY_TYPES.has(primaryType) &&
    ORDER_TIME_FIELDS.has(fieldName) &&
    /^(?:0|[1-9][0-9]*)$/.test(raw)
  ) {
    return permitTime(raw, t)
  }
  return raw
}

function typedDataMessageRows(
  label: string,
  value: EvmTypedDataValue,
  fieldName: string | undefined,
  primaryType: string,
  options: EvmReviewPresentationOptions,
  t: Translator
): readonly { readonly label: string; readonly value: string }[] {
  switch (value.kind) {
    case 'scalar':
      return [
        {
          label,
          value: formatTypedDataMessageScalar(fieldName, value, primaryType, options, t)
        }
      ]
    case 'struct':
      return value.fields.length === 0
        ? [{ label, value: `${value.typeName} ${t('signing.empty')}` }]
        : value.fields.flatMap(field =>
            typedDataMessageRows(
              `${label}.${field.name}`,
              field.value,
              field.name,
              primaryType,
              options,
              t
            )
          )
    case 'array':
      return value.items.length === 0
        ? [{ label, value: `${value.itemType}[] ${t('signing.empty')}` }]
        : value.items.flatMap((item, index) =>
            typedDataMessageRows(`${label}[${index}]`, item, fieldName, primaryType, options, t)
          )
    default:
      return assertNever(value)
  }
}

export function formatEvmTypedDataMessageRows(
  summary: EvmTypedDataSummary,
  options: EvmReviewPresentationOptions,
  t: Translator
): readonly { readonly label: string; readonly value: string }[] {
  return typedDataMessageRows(
    'Message',
    summary.fields.message,
    undefined,
    summary.fields.primaryType,
    options,
    t
  )
}

function evmTokenAuthorization(
  summary: EvmTypedDataSummary,
  options: EvmReviewPresentationOptions,
  t: Translator
): TokenAuthorizationReview | undefined {
  const permit = decodeEvmPermitReview(summary)
  if (!permit) return undefined
  return {
    protocol: permit.protocol,
    kind: permit.kind,
    owner: permit.owner,
    spender: permit.spender,
    signatureDeadline: permitTime(permit.signatureDeadlineRaw, t),
    tokens: permit.tokens.map(token => {
      const metadata = erc20PresentationMetadata(options, token.contractAddress)
      return {
        contractAddress: token.contractAddress,
        assetId: `${summary.chainId}/erc20:${token.contractAddress.toLowerCase()}`,
        symbol: metadata?.symbol ?? null,
        amount: metadata
          ? formatBaseUnitDecimalAmount(token.amountRaw, metadata.decimals)
          : token.amountRaw,
        unlimited:
          permit.kind === 'allowance' &&
          BigInt(token.amountRaw) === (1n << BigInt(token.amountBits)) - 1n,
        chainRead: metadata?.source === 'display',
        ...(token.expirationRaw !== undefined
          ? { expiration: permitTime(token.expirationRaw, t, true) }
          : {})
      }
    })
  }
}

export function evmTypedDataReview(
  summary: EvmTypedDataSummary,
  options: EvmReviewPresentationOptions,
  t: Translator
): SigningSummaryReviewPresentation {
  const { reviewRow } = createReviewRows(t)
  const tokenAuthorization = evmTokenAuthorization(summary, options, t)
  return {
    title: tokenAuthorization
      ? tokenAuthorization.kind === 'transfer'
        ? t('signing.tokenTransferAuthorization')
        : t('signing.tokenAuthorization')
      : t('signing.signTypedData'),
    ...(tokenAuthorization
      ? { tokenAuthorization }
      : { description: t('signing.typedDataDetail') }),
    sections: [
      {
        title: t('signing.typedData'),
        rows: [
          reviewRow(t('signing.primaryType'), summary.fields.primaryType, { code: true }),
          ...typedDataRows('Domain', summary.fields.domain, t),
          ...typedDataRows('Message', summary.fields.message, t),
          reviewRow(t('signing.digest'), summary.fields.digestHex, { code: true, breakAll: true })
        ]
      }
    ]
  }
}

export function dashPsbtReview(
  summary: DashPsbtSummary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { reviewRow, advancedRow } = createReviewRows(t)
  return {
    title: t('dapp.transaction'),
    sections: [
      {
        title: t('dapp.transaction'),
        rows: [
          advancedRow(t('signing.signer'), summary.fields.signer, { code: true, breakAll: true }),
          advancedRow(t('signing.psbtVersion'), summary.fields.psbtVersion),
          reviewRow(t('signing.totalInput'), `${summary.fields.totalInputDuffs} duffs`, {
            code: true
          }),
          reviewRow(t('signing.totalOutput'), `${summary.fields.totalOutputDuffs} duffs`, {
            code: true
          }),
          reviewRow(t('send.fee'), `${summary.fields.feeDuffs} duffs`, { role: 'fee', code: true }),
          advancedRow(t('signing.signingInputs'), summary.fields.signingInputIndexes.join(', '), {
            code: true
          })
        ]
      },
      {
        title: t('signing.outputs', { count: summary.fields.outputs.length }),
        rows: summary.fields.outputs.flatMap(output => [
          reviewRow(
            t('signing.output', { number: output.index + 1 }),
            t(
              output.classification === 'recipient'
                ? 'signing.recipientOutput'
                : output.classification === 'change'
                  ? 'signing.changeOutput'
                  : 'signing.unknownOutputType'
            )
          ),
          reviewRow(t('portfolio.address'), output.address, { code: true, breakAll: true }),
          reviewRow(t('send.amount'), `${output.amountDuffs} duffs`, { code: true }),
          advancedRow(t('signing.script'), output.scriptPubKeyHex, { code: true, breakAll: true })
        ])
      },
      {
        title: t('signing.inputs', { count: summary.fields.inputs.length }),
        advanced: true,
        rows: summary.fields.inputs.flatMap(input => [
          reviewRow(
            t('signing.input', { number: input.index + 1 }),
            t(input.ownership === 'signing-account' ? 'signing.signingInput' : 'signing.external')
          ),
          advancedRow(t('signing.outpoint'), `${input.transactionId}:${input.outputIndex}`, {
            code: true,
            breakAll: true
          }),
          reviewRow(t('send.amount'), `${input.amountDuffs} duffs`, { code: true })
        ])
      }
    ]
  }
}

export function bitcoinPsbtReview(
  summary: BitcoinPsbtSummary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { reviewRow, advancedRow } = createReviewRows(t)
  return {
    title: t('signing.bitcoinTransaction'),
    sections: [
      {
        title: t('dapp.transaction'),
        rows: [
          advancedRow(t('signing.signer'), summary.fields.signer, { code: true, breakAll: true }),
          advancedRow(t('signing.psbtVersion'), summary.fields.psbtVersion),
          reviewRow(t('signing.totalInput'), `${summary.fields.totalInputSats} sats`, {
            code: true
          }),
          reviewRow(t('signing.totalOutput'), `${summary.fields.totalOutputSats} sats`, {
            code: true
          }),
          reviewRow(t('send.fee'), `${summary.fields.feeSats} sats`, { role: 'fee', code: true }),
          advancedRow(t('signing.signingInputs'), summary.fields.signingInputIndexes.join(', '), {
            code: true
          })
        ]
      },
      {
        title: t('signing.outputs', { count: summary.fields.outputs.length }),
        rows: summary.fields.outputs.flatMap(output => [
          reviewRow(
            t('signing.output', { number: output.index + 1 }),
            t(
              output.classification === 'recipient'
                ? 'signing.recipientOutput'
                : output.classification === 'change'
                  ? 'signing.changeOutput'
                  : 'signing.unknownOutputType'
            )
          ),
          reviewRow(t('portfolio.address'), output.address, { code: true, breakAll: true }),
          reviewRow(t('send.amount'), `${output.amountSats} sats`, { code: true }),
          advancedRow(t('signing.script'), output.scriptPubKeyHex, { code: true, breakAll: true })
        ])
      },
      {
        title: t('signing.inputs', { count: summary.fields.inputs.length }),
        advanced: true,
        rows: summary.fields.inputs.flatMap(input => [
          reviewRow(
            t('signing.input', { number: input.index + 1 }),
            t(input.ownership === 'signing-account' ? 'signing.signingInput' : 'signing.external')
          ),
          advancedRow(t('signing.outpoint'), `${input.transactionId}:${input.outputIndex}`, {
            code: true,
            breakAll: true
          }),
          reviewRow(t('send.amount'), `${input.amountSats} sats`, { code: true }),
          advancedRow('Sighash', input.sighashType, { code: true })
        ])
      }
    ]
  }
}

export function bitcoinMessageReview(
  summary: BitcoinBip322MessageSummary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { reviewRow, messageSection } = createReviewRows(t)
  return {
    title: t('signing.bitcoinMessage'),
    description: t('signing.bitcoinMessageDetail'),
    sections: [
      messageSection(summary.fields.message, [
        reviewRow(t('portfolio.address'), summary.fields.address, { code: true, breakAll: true })
      ])
    ]
  }
}

export function solanaTransactionReview(
  summary: SolanaTransactionSummary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { reviewRow, advancedRow, canonicalContentRows } = createReviewRows(t)
  return {
    title: t('signing.solanaTransaction'),
    sections: [
      {
        title: t('dapp.transaction'),
        rows: [
          advancedRow(t('signing.messageVersion'), summary.fields.messageVersion),
          reviewRow(t('signing.feePayer'), summary.fields.feePayer, { code: true, breakAll: true }),
          advancedRow(t('signing.recentBlockhash'), summary.fields.recentBlockhash, {
            code: true,
            breakAll: true
          }),
          advancedRow(t('signing.requiredSigners'), summary.fields.requiredSigners.join('\n'), {
            code: true,
            breakAll: true
          }),
          advancedRow(t('signing.addressTableLookups'), summary.fields.addressTableLookups.length),
          reviewRow(
            t('signing.rpcFee'),
            summary.fields.feeLamports === null
              ? t('signing.unavailable')
              : `${summary.fields.feeLamports} lamports`,
            { code: true, role: 'rpc-fee' }
          ),
          advancedRow(t('signing.computeUnitLimit'), summary.fields.computeUnitLimit, {
            code: true
          }),
          advancedRow(
            t('signing.cuPrice'),
            summary.fields.computeUnitPriceMicroLamports === null
              ? null
              : `${summary.fields.computeUnitPriceMicroLamports} micro-lamports/CU`,
            { code: true }
          ),
          advancedRow(
            t('signing.maxPriorityFee'),
            summary.fields.maximumPriorityFeeLamports === null
              ? null
              : `${summary.fields.maximumPriorityFeeLamports} lamports`,
            { code: true }
          ),
          advancedRow(
            t('signing.simulation'),
            t(
              summary.fields.simulationStatus === 'succeeded'
                ? 'signing.simulationSuccess'
                : summary.fields.simulationStatus === 'failed'
                  ? 'signing.simulationFailure'
                  : 'signing.simulationNotRun'
            )
          ),
          advancedRow(t('signing.simulatedUnits'), summary.fields.simulationUnitsConsumed, {
            code: true
          })
        ]
      },
      {
        title: t('signing.instructions', { count: summary.fields.instructions.length }),
        rows: summary.fields.instructions.flatMap(instruction => {
          const interpretation = instruction.interpretation
          const interpretedRows: SigningSummaryReviewRow[] = []
          switch (interpretation.kind) {
            case 'system-transfer':
              interpretedRows.push(
                reviewRow(t('signing.action'), t('signing.systemTransfer')),
                reviewRow(t('send.from'), interpretation.from, {
                  role: 'from',
                  code: true,
                  breakAll: true
                }),
                reviewRow(t('send.to'), interpretation.to, { code: true, breakAll: true }),
                reviewRow(t('send.amount'), `${interpretation.lamports} lamports`, { code: true })
              )
              break
            case 'spl-token-transfer':
              interpretedRows.push(
                reviewRow(t('signing.action'), t('signing.splTransfer')),
                reviewRow(t('signing.source'), interpretation.source, {
                  code: true,
                  breakAll: true
                }),
                reviewRow(t('signing.destination'), interpretation.destination, {
                  code: true,
                  breakAll: true
                }),
                reviewRow(t('signing.authority'), interpretation.authority, {
                  code: true,
                  breakAll: true
                }),
                reviewRow(t('signing.rawAmount'), interpretation.amountRaw, { code: true }),
                reviewRow(t('signing.mint'), interpretation.mint, { code: true, breakAll: true })
              )
              break
            case 'associated-token-create-idempotent':
              interpretedRows.push(
                reviewRow(t('signing.action'), t('signing.createAssociatedAccount')),
                reviewRow(t('signing.payer'), interpretation.payer, { code: true, breakAll: true }),
                reviewRow(t('signing.owner'), interpretation.owner, { code: true, breakAll: true }),
                reviewRow(t('signing.tokenAccount'), interpretation.associatedAccount, {
                  code: true,
                  breakAll: true
                }),
                reviewRow(t('signing.mint'), interpretation.mint, { code: true, breakAll: true })
              )
              break
            case 'spl-token-approve':
              interpretedRows.push(
                reviewRow(t('signing.action'), t('signing.approveDelegate'), { tone: 'danger' }),
                reviewRow(t('signing.tokenAccount'), interpretation.source, {
                  code: true,
                  breakAll: true
                }),
                reviewRow(t('signing.delegate'), interpretation.delegate, {
                  code: true,
                  breakAll: true
                }),
                reviewRow(t('signing.owner'), interpretation.owner, { code: true, breakAll: true }),
                reviewRow(t('signing.rawAmount'), interpretation.amountRaw, { code: true }),
                reviewRow(t('signing.mint'), interpretation.mint, { code: true, breakAll: true })
              )
              break
            case 'spl-token-set-authority':
              interpretedRows.push(
                reviewRow(t('signing.action'), t('signing.changeAuthority'), { tone: 'danger' }),
                reviewRow(t('signing.target'), interpretation.target, {
                  code: true,
                  breakAll: true
                }),
                reviewRow(
                  t('signing.authorityType'),
                  splTokenAuthorityTypeLabel(interpretation.authorityType, t)
                ),
                reviewRow(t('signing.currentAuthority'), interpretation.currentAuthority, {
                  code: true,
                  breakAll: true
                }),
                reviewRow(
                  t('signing.newAuthority'),
                  interpretation.newAuthority ?? t('signing.removed'),
                  {
                    code: interpretation.newAuthority !== null,
                    breakAll: true
                  }
                )
              )
              break
            case 'spl-token-close-account':
              interpretedRows.push(
                reviewRow(t('signing.action'), t('signing.closeTokenAccount')),
                reviewRow(t('signing.tokenAccount'), interpretation.account, {
                  code: true,
                  breakAll: true
                }),
                reviewRow(t('signing.rentDestination'), interpretation.destination, {
                  code: true,
                  breakAll: true
                }),
                reviewRow(t('signing.owner'), interpretation.owner, { code: true, breakAll: true })
              )
              break
            case 'compute-unit-limit':
              interpretedRows.push(
                reviewRow(t('signing.action'), t('signing.setUnitLimit')),
                reviewRow(t('signing.units'), interpretation.units, { code: true })
              )
              break
            case 'compute-unit-price':
              interpretedRows.push(
                reviewRow(t('signing.action'), t('signing.setUnitPrice')),
                reviewRow(t('signing.price'), `${interpretation.microLamports} micro-lamports/CU`, {
                  code: true
                })
              )
              break
            case 'compute-request-heap-frame':
              interpretedRows.push(
                reviewRow(t('signing.action'), t('signing.requestHeap')),
                reviewRow(t('signing.bytes'), interpretation.bytes, { code: true })
              )
              break
            case 'compute-loaded-accounts-data-size-limit':
              interpretedRows.push(
                reviewRow(t('signing.action'), t('signing.setDataLimit')),
                reviewRow(t('signing.bytes'), interpretation.bytes, { code: true })
              )
              break
            case 'compute-request-units-deprecated':
              interpretedRows.push(
                reviewRow(t('signing.action'), t('signing.requestUnits')),
                reviewRow(t('signing.units'), interpretation.units, { code: true }),
                reviewRow(
                  t('signing.additionalFee'),
                  `${interpretation.additionalFeeLamports} lamports`,
                  {
                    code: true
                  }
                )
              )
              break
            case 'unrecognized':
              interpretedRows.push(
                reviewRow(t('signing.action'), t('signing.unknownInstruction'), { tone: 'danger' })
              )
              break
            default:
              assertNever(interpretation)
          }
          return [
            advancedRow(
              t('signing.instruction', { number: instruction.index + 1 }),
              instruction.programId,
              {
                code: true,
                breakAll: true
              }
            ),
            ...interpretedRows,
            ...canonicalContentRows(t('signing.instructionData'), instruction.data)
          ]
        })
      }
    ]
  }
}

export function solanaMessageReview(
  summary: SolanaMessageSummary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { reviewRow, advancedRow, messageSection } = createReviewRows(t)
  return {
    title: t('signing.solanaMessage'),
    description: t('signing.solanaMessageDetail'),
    sections: [
      messageSection(summary.fields.message, [
        advancedRow(t('signing.signer'), summary.fields.signer, { code: true, breakAll: true }),
        reviewRow(t('signing.domain'), summary.fields.domain, { code: true, breakAll: true })
      ])
    ]
  }
}

export function nearTransactionReview(
  summary: NearTransactionSummary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { reviewRow, advancedRow } = createReviewRows(t)
  return {
    title: t('signing.nearTransaction'),
    sections: [
      {
        title: t('dapp.transaction'),
        rows: [
          advancedRow(t('signing.signer'), summary.fields.signerId, { code: true, breakAll: true }),
          reviewRow(t('signing.receiver'), summary.fields.receiverId, {
            code: true,
            breakAll: true
          }),
          advancedRow(t('signing.publicKey'), summary.fields.publicKey, {
            code: true,
            breakAll: true
          }),
          advancedRow(t('signing.nonce'), summary.fields.nonce, { code: true }),
          reviewRow(t('signing.blockHash'), summary.fields.blockHash, {
            code: true,
            breakAll: true
          })
        ]
      },
      {
        title: t('signing.actions', { count: summary.fields.actions.length }),
        rows: summary.fields.actions.flatMap((action, index) => nearActionRows(action, index, t))
      }
    ]
  }
}

export function nearDelegateActionReview(
  summary: NearDelegateActionSummary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { reviewRow, advancedRow } = createReviewRows(t)
  return {
    title: t('signing.nearDelegateAction'),
    sections: [
      {
        title: t('dapp.transaction'),
        rows: [
          advancedRow(t('signing.signer'), summary.fields.signerId, { code: true, breakAll: true }),
          advancedRow(t('signing.publicKey'), summary.fields.publicKey, {
            code: true,
            breakAll: true
          }),
          reviewRow(t('signing.delegateActions'), String(summary.fields.items.length))
        ]
      },
      ...summary.fields.items.map((item, itemIndex) => ({
        title: t('signing.delegateActionNumber', { number: itemIndex + 1 }),
        rows: [
          reviewRow(t('signing.receiver'), item.receiverId, { code: true, breakAll: true }),
          reviewRow(t('signing.deposit'), `${item.totalDepositYocto} yoctoNEAR`, { code: true }),
          reviewRow(t('signing.nonce'), item.nonce, { code: true }),
          reviewRow(t('signing.maxBlockHeight'), item.maxBlockHeight, { code: true }),
          ...item.actions.flatMap((action, index) => nearActionRows(action, index, t))
        ]
      }))
    ]
  }
}

export function nearMessageReview(
  summary: NearNep413MessageSummary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { reviewRow, advancedRow, messageSection } = createReviewRows(t)
  return {
    title: t('signing.nearMessage'),
    description: t('signing.nearMessageDetail'),
    sections: [
      messageSection(summary.fields.message, [
        advancedRow(t('signing.signer'), summary.fields.signerId, { code: true, breakAll: true }),
        advancedRow(t('signing.publicKey'), summary.fields.publicKey, {
          code: true,
          breakAll: true
        }),
        reviewRow(t('send.recipient'), summary.fields.recipient, { code: true, breakAll: true }),
        reviewRow(t('signing.callbackUrl'), summary.fields.callbackUrl, { breakAll: true }),
        advancedRow(t('signing.nonce'), summary.fields.nonceBase64, { code: true, breakAll: true })
      ])
    ]
  }
}
