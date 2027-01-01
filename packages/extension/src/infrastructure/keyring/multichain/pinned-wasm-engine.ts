import init, { WalletEngine } from '../../../wasm/multichain/wallet_wasm.js'
import manifest from '../../../wasm/multichain/wasm-integrity.json' with { type: 'json' }
import { request } from '@/lib/fetch'

export const PINNED_MULTICHAIN_ABI_VERSION = 'wallet-engine-e7c601c-v1'
export const PINNED_MULTICHAIN_SOURCE_COMMIT = 'e7c601c3fbafa382245ad8f67a23377efde325ce'
export const PINNED_MULTICHAIN_CAPABILITIES = Object.freeze(
  [
    'account.bitcoin.batch-derive',
    'account.bitcoin.derive',
    'account.bitcoin.imported',
    'account.dash.batch-derive',
    'account.dash.derive',
    'account.evm.derive',
    'account.evm.imported',
    'account.near.derive',
    'account.near.imported',
    'account.near.ml-dsa-65.derive',
    'account.near.ml-dsa-65.imported',
    'account.pea-v1.derive',
    'account.pea-v2-solana.derive',
    'account.solana.derive',
    'account.solana.imported',
    'bitcoin.bip322.full.sign',
    'bitcoin.bip322.full.verify',
    'bitcoin.bip322.sign',
    'bitcoin.bip322.verify',
    'bitcoin.psbt-v0.sign',
    'credential.create-12',
    'credential.create-24',
    'credential.import-12',
    'credential.import-24',
    'credential.export-private-key',
    'credential.import-private-key-bip122',
    'credential.import-private-key-eip155',
    'credential.import-private-key-near',
    'credential.import-private-key-near-ml-dsa-65',
    'credential.import-private-key-solana',
    'credential.passphrase-empty-only',
    'dash.psbt-v0.sign',
    'evm.eip191.sign',
    'evm.eip712.sign',
    'evm.pea-v1.eip191.sign',
    'evm.pea-v1.eip712.sign',
    'evm.pea-v1.transaction.sign',
    'evm.transaction.sign',
    'near.delegate-action.sign',
    'near.ml-dsa-65.delegate-action.sign',
    'near.ml-dsa-65.message.sign',
    'near.ml-dsa-65.pea.derive',
    'near.ml-dsa-65.transaction.sign',
    'near.nep413.sign',
    'near.nep413.verify',
    'near.transaction.sign',
    'solana.message.sign',
    'solana.message.verify',
    'solana.pea-v2.message.sign',
    'solana.pea-v2.transaction.sign',
    'solana.transaction.sign',
    'vault.argon2id-xchacha20poly1305',
    'vault.private-key-v2'
  ].sort()
)

function parseStaticManifest() {
  if (
    manifest.schemaVersion !== 2 ||
    manifest.engine !== 'multichain' ||
    manifest.abiVersion !== PINNED_MULTICHAIN_ABI_VERSION ||
    manifest.sourceCommit !== PINNED_MULTICHAIN_SOURCE_COMMIT ||
    manifest.build.target !== 'web' ||
    manifest.capabilities.length !== PINNED_MULTICHAIN_CAPABILITIES.length ||
    manifest.capabilities.some(
      (capability, index) => capability !== PINNED_MULTICHAIN_CAPABILITIES[index]
    )
  ) {
    throw new Error('Multichain WASM manifest is incompatible')
  }
  const binary = manifest.artifacts.find(artifact => artifact.path === 'wallet_wasm_bg.wasm')
  if (!binary || binary.role !== 'binary') {
    throw new Error('Multichain WASM binary is missing from the manifest')
  }
  return binary
}

async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function createPinnedMultichainEngine(): Promise<WalletEngine> {
  const binary = parseStaticManifest()
  const wasmUrl = new URL('../../../wasm/multichain/wallet_wasm_bg.wasm', import.meta.url)
  const bytes = await request(wasmUrl, { responseType: 'arrayBuffer', maxBytes: binary.bytes })
  if (bytes.byteLength !== binary.bytes || (await sha256(bytes)) !== binary.sha256) {
    throw new Error('Multichain WASM binary integrity check failed')
  }
  await init({ module_or_path: bytes })
  return new WalletEngine()
}
