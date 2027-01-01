import { isAdapterFamily, type AdapterFamily } from '@/config/multichain-feature-flags'
import {
  isSoftwareAccountIndex,
  MAX_SELECTABLE_ACCOUNT_INDEX,
  type SoftwareAccountIndex
} from './account-index'

export type SoftwareAccountPathFamily = keyof typeof TEMPLATES
export type SoftwareAccountPathNetwork = 'mainnet' | 'testnet'

export const SOFTWARE_ACCOUNT_INDEX_ERROR = `Enter an index from 0 to ${MAX_SELECTABLE_ACCOUNT_INDEX}.`

export type SoftwareAccountIndexParseResult =
  | { readonly ok: true; readonly index: SoftwareAccountIndex }
  | { readonly ok: false; readonly message: typeof SOFTWARE_ACCOUNT_INDEX_ERROR }

type PathSegment =
  | { readonly kind: 'literal'; readonly text: string }
  | { readonly kind: 'primary'; readonly hardened: boolean }

const literal = (text: string): PathSegment => ({ kind: 'literal', text })
const primary = (hardened: boolean): PathSegment => ({ kind: 'primary', hardened })

const TEMPLATES = {
  zcash: network => [literal("32'"), literal(network === 'mainnet' ? "133'" : "1'"), primary(true)],
  evm: () => [literal("44'"), literal("60'"), literal("0'"), literal('0'), primary(false)],
  near: () => [literal("44'"), literal("397'"), primary(true)],
  bitcoin: network => [
    literal("84'"),
    literal(network === 'mainnet' ? "0'" : "1'"),
    primary(true),
    literal('0'),
    literal('0')
  ],
  solana: () => [literal("44'"), literal("501'"), primary(true), literal("0'")],
  dash: network => [
    literal("44'"),
    literal(network === 'mainnet' ? "5'" : "1'"),
    primary(true),
    literal('0'),
    literal('0')
  ]
} satisfies Partial<
  Record<AdapterFamily, (network: SoftwareAccountPathNetwork) => readonly PathSegment[]>
>

const CANONICAL_DECIMAL = /^(0|[1-9][0-9]*)$/

export function isSoftwareAccountPathFamily(value: unknown): value is SoftwareAccountPathFamily {
  return isAdapterFamily(value) && Object.prototype.hasOwnProperty.call(TEMPLATES, value)
}

function requireIndex(index: number): SoftwareAccountIndex {
  if (!isSoftwareAccountIndex(index)) throw new Error('Invalid Zcash account derivation index')
  return index
}

function renderSegment(segment: PathSegment, index: SoftwareAccountIndex): string {
  if (segment.kind === 'literal') return segment.text
  return segment.hardened ? `${index}'` : String(index)
}

export function parseSoftwareAccountIndex(value: string): SoftwareAccountIndexParseResult {
  if (!CANONICAL_DECIMAL.test(value)) {
    return { ok: false, message: SOFTWARE_ACCOUNT_INDEX_ERROR }
  }
  const parsed = Number(value)
  if (!isSoftwareAccountIndex(parsed)) {
    return { ok: false, message: SOFTWARE_ACCOUNT_INDEX_ERROR }
  }
  return { ok: true, index: parsed }
}

export function softwareAccountPath(
  family: SoftwareAccountPathFamily,
  network: SoftwareAccountPathNetwork,
  index: number
): string {
  const accountIndex = requireIndex(index)
  const segments = TEMPLATES[family](network)
  return `m/${segments.map(segment => renderSegment(segment, accountIndex)).join('/')}`
}
