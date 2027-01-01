import bs58check from 'bs58check'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils'
import {
  DASH_ADDRESS_SCHEME,
  DASH_P2SH_SCHEME,
  parseDashAddress,
  type DashAddressScheme
} from '@/core/chains/dash/address'

export function dashAddressHash(address: string, chainId: string): Uint8Array {
  parseDashAddress(address, chainId)
  return bs58check.decode(address).subarray(1)
}

export function dashScriptPubKey(address: string, chainId: string): Uint8Array {
  const parsed = parseDashAddress(address, chainId)
  const hash = dashAddressHash(address, chainId)
  if (parsed.scheme === DASH_ADDRESS_SCHEME) {
    return Uint8Array.of(0x76, 0xa9, 0x14, ...hash, 0x88, 0xac)
  }
  return Uint8Array.of(0xa9, 0x14, ...hash, 0x87)
}

export function dashScriptPubKeyHex(address: string, chainId: string): string {
  return `0x${bytesToHex(dashScriptPubKey(address, chainId))}`
}

export function parseDashScriptPubKeyHex(value: string): Uint8Array {
  const hex = value.startsWith('0x') ? value.slice(2) : value
  if (!/^(?:[0-9a-f]{2})+$/.test(hex)) throw new Error('Invalid Dash scriptPubKey')
  return hexToBytes(hex)
}

export function dashAddressSchemeForScript(script: Uint8Array): DashAddressScheme | null {
  if (
    script.length === 25 &&
    script[0] === 0x76 &&
    script[1] === 0xa9 &&
    script[2] === 0x14 &&
    script[23] === 0x88 &&
    script[24] === 0xac
  ) {
    return DASH_ADDRESS_SCHEME
  }
  if (script.length === 23 && script[0] === 0xa9 && script[1] === 0x14 && script[22] === 0x87) {
    return DASH_P2SH_SCHEME
  }
  return null
}
