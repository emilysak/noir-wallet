import dayjs from './dayjs'
import { english, type Translator } from '@/i18n/translator'

export function formatTimestamp(timestamp: string | number | Date, template?: string) {
  if (!dayjs(timestamp).isValid()) return ''
  return dayjs(timestamp).format(template || 'YYYY/MM/DD HH:mm')
}

export function formatSortAddress(address: string | undefined) {
  if (!address) return ''
  if (/[() ]/.test(address)) return address
  if (/\.(?:near|testnet)\b/i.test(address)) return address
  const maxLength = 12
  const isLongAddress = address.length > maxLength
  return isLongAddress ? `${address.slice(0, 6)}...${address.slice(-6)}` : address
}

export function formatAccountName(name: string | undefined, maxLength: number = 16) {
  if (!name) return ''
  if (name.length <= maxLength) return name
  return `${name.slice(0, maxLength - 3)}...`
}

export function getAccountDisplayName(
  walletId: string,
  accountId: string,
  wasmName: string,
  displayNames: Record<string, string>
): string {
  const key = `${walletId}_${accountId}`

  if (displayNames[key]) {
    return displayNames[key]
  }

  const match = wasmName.match(/^Account_(\d+)_\d+$/)
  if (match) {
    const index = parseInt(match[1], 10)
    return `Account ${index + 1}`
  }

  return wasmName
}

export function formatChainName(blockchain: string): string {
  const labels: Record<string, string> = {
    near: 'NEAR',
    eth: 'Ethereum',
    ethereum: 'Ethereum',
    evm: 'EVM',
    arb: 'Arbitrum',
    base: 'Base',
    op: 'Optimism',
    bsc: 'BNB Chain',
    arbitrum: 'Arbitrum',
    pol: 'Polygon',
    polygon: 'Polygon',
    optimism: 'Optimism',
    avax: 'Avalanche',
    avalanche: 'Avalanche',
    sol: 'Solana',
    solana: 'Solana',
    btc: 'Bitcoin',
    bitcoin: 'Bitcoin',
    dash: 'Dash',
    bera: 'Berachain',
    berachain: 'Berachain',
    gnosis: 'Gnosis',
    monad: 'Monad',
    plasma: 'Plasma',
    xlayer: 'X Layer',
    robinhood: 'Robinhood Chain',
    hyperevm: 'HyperEVM',
    zec: 'Zcash',
    zcash: 'Zcash'
  }
  const normalizedBlockchain = blockchain.toLowerCase()
  return labels[normalizedBlockchain] || blockchain
}

export function formatSymbol(symbol?: string) {
  return symbol?.replace(/\s*\(deprecated\)\s*$/i, '').trim() ?? ''
}

/** Shield and Intents abstract balances present wrapped NEAR as NEAR. Chain rows do not. */
export function formatShieldSymbol(symbol?: string) {
  const displaySymbol = formatSymbol(symbol)
  return displaySymbol === 'wNEAR' ? 'NEAR' : displaySymbol
}

export function formatInsufficientBalance(symbol?: string): string {
  const displaySymbol = formatSymbol(symbol)
  return displaySymbol ? `Insufficient ${displaySymbol} balance` : 'Insufficient balance'
}

export function formatInsufficientNativeAndGasStationBalance(
  symbol?: string,
  t: Translator = english
): string {
  const displaySymbol = formatSymbol(symbol)
  return displaySymbol
    ? t('gasStation.insufficientNativeAndStation', { symbol: displaySymbol })
    : t('gasStation.insufficientStationBalance')
}

export const assetChainMap: Readonly<Record<string, string>> = {
  zec: 'zcash',
  zcash: 'zcash',
  near: 'near',
  eth: 'ethereum',
  sol: 'solana',
  btc: 'bitcoin',
  dash: 'dash',
  bsc: 'bsc',
  arb: 'arbitrum',
  base: 'base',
  op: 'optimism',
  pol: 'polygon',
  avax: 'avalanche',
  bera: 'berachain',
  gnosis: 'gnosis',
  monad: 'monad',
  plasma: 'plasma',
  xlayer: 'xlayer'
}

/**
 * Extracts chain name from intents asset ID (fallback, prefer using token.blockchain directly)
 */
export function getChainFromAssetId(assetId: string): string {
  if (!assetId) return ''
  const parts = assetId.split(':')
  if (parts[0] === '1cs_v1' && parts.length >= 3) {
    return assetChainMap[parts[1]] || parts[1]
  }
  if (parts[0] === 'nep245') {
    const chainId = /^([0-9]+)_/.exec(parts.slice(2).join(':'))?.[1]
    const byEvmChainId: Record<string, string> = {
      '10': 'optimism',
      '56': 'bsc',
      '100': 'gnosis',
      '137': 'polygon',
      '143': 'monad',
      '196': 'xlayer',
      '9745': 'plasma',
      '80094': 'berachain',
      '43114': 'avalanche'
    }
    if (chainId && byEvmChainId[chainId]) return byEvmChainId[chainId]
  }
  if (parts[0] === 'nep141' || parts[0] === 'nep245') {
    const tokenId = parts[1] || ''
    if (tokenId.startsWith('zec.')) return 'zcash'
    const prefix = tokenId.split(/[.-]/)[0]
    if (prefix && assetChainMap[prefix]) return assetChainMap[prefix]
    // NEP-141 contracts live on NEAR, including implicit accounts with no .near suffix.
    if (parts[0] === 'nep141' || tokenId.endsWith('.near')) return 'near'
  }
  return assetChainMap[parts[0]] || parts[0]
}

export function formatWalletName(
  wallet: { id: string; name: string },
  allWallets: { id: string; name: string }[]
): string {
  const walletIndex = allWallets.findIndex(w => w.id === wallet.id)
  return formatWalletNameAtIndex(wallet.name, walletIndex)
}

export function formatWalletNameAtIndex(walletName: string, walletIndex: number): string {
  return walletIndex >= 0 && isGeneratedWalletTimestampName(walletName)
    ? `Wallet ${walletIndex + 1}`
    : walletName
}

export function isGeneratedWalletTimestampName(walletName: string): boolean {
  return /^Wallet \d{13,}$/.test(walletName)
}
