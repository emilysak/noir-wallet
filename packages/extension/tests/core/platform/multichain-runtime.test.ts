import { test } from 'node:test'
import { expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import {
  decodeChromeRuntimeCommand,
  encodeChromeRuntimeCommand
} from '../../../src/infrastructure/keyring/multichain/chrome-runtime-codec'
import {
  nearPeaRequestJson,
  parseRawEncryptedVault,
  parseRawNearPeaAccount,
  parseRawSignedNearMessage,
  type RawWalletEngine
} from '../../../src/core/keyring/protocol/raw-wallet-engine'
import { adaptNearPreparedSigning } from '../../../src/infrastructure/keyring/multichain/signing-adapter-near'
import { parseSigningCommandId } from '../../../src/core/keyring/ports/signing'
import { MultichainWorkerRuntime } from '../../../src/infrastructure/keyring/multichain/worker-runtime'

const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const VAULT = Object.freeze({
  version: 1,
  kdf: 'argon2id' as const,
  kdfParams: Object.freeze({ memoryKib: 19 * 1024, iterations: 2, parallelism: 1 }),
  cipher: 'xchacha20poly1305' as const,
  salt: '11'.repeat(16),
  nonce: '22'.repeat(24),
  ciphertext: '33'.repeat(64)
})
const PRIVATE_KEY_VAULT = Object.freeze({
  ...VAULT,
  version: 2,
  ciphertext: '44'.repeat(64)
})
const EVM_ACCOUNT = Object.freeze({
  accountId: 'eip155:1:0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
  address: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
  derivationPath: "m/44'/60'/0'/0/0",
  publicKey: `0x02${'11'.repeat(32)}`,
  curve: 'secp256k1',
  addressScheme: 'evm',
  derivationScheme: 'bip44'
})
const IMPORTED_EVM_ACCOUNT = Object.freeze({
  ...EVM_ACCOUNT,
  derivationPath: 'm',
  derivationScheme: 'imported'
})
const GLOBAL_PEA = Object.freeze({
  address: '0x27B25a8B03F9b80bB7c8Ea8bBa3F826Da0C0C530',
  publicKey: '0x03b4d06703b1d2eabf4adc7aa44289d6ea55d954c6099a3befbff7b3781b297708',
  curve: 'secp256k1' as const,
  derivationScheme: 'pea_v1' as const,
  parent: Object.freeze({ addressIndex: 0 })
})
// Public `public-abandon-12` task PEA vectors from the pinned multichain WASM package.
const TASK_PEAS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = Object.freeze({
  'noir:task:v1:0:0': Object.freeze({
    address: '0x60d4E919c5e28c66C42B730F19D198ECC7b071d6',
    publicKey: '0x0306440ca2de2514e0c3b65d012a09f972ee9b0cd56c9f59f2a539c8540d5bda0d',
    curve: 'secp256k1',
    derivationScheme: 'pea_v1',
    parent: Object.freeze({ addressIndex: 0 }),
    appId: 'noir:task:v1:0:0'
  }),
  'noir:task:v1:0:1': Object.freeze({
    address: '0xe597F8581051088f79b915914Ed4D8BbAfbf7AFb',
    publicKey: '0x02394854e14e7d6fe49ff12e5c75890e67dc1546785f9d75a913b0a0581e7734d5',
    curve: 'secp256k1',
    derivationScheme: 'pea_v1',
    parent: Object.freeze({ addressIndex: 0 }),
    appId: 'noir:task:v1:0:1'
  })
})

const SOLANA_CHAIN_ID = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
const SOLANA_PEA_CAPABILITIES = Object.freeze([
  'account.pea-v2-solana.derive',
  'solana.pea-v2.message.sign',
  'solana.pea-v2.transaction.sign'
])

function solanaTaskPea(address: string, appId: string): Readonly<Record<string, unknown>> {
  return Object.freeze({
    address,
    publicKey: address,
    curve: 'ed25519',
    derivationScheme: 'pea_v2',
    parent: Object.freeze({ accountIndex: 0 }),
    appId,
    family: 'solana',
    addressScheme: 'solana'
  })
}

// Public `public-abandon-12` Solana task PEA vectors from the upstream PEA v2 branch
// (multichain-wallet-wasm feature/pea-multichain at 7a6dfb7).
const SOLANA_TASK_PEAS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = Object.freeze(
  {
    'noir:task:v1:0:0': solanaTaskPea(
      'GCY34d4fjJcL9bMi8pLow1mfN2VBXsx6dE4cM2dKLfJu',
      'noir:task:v1:0:0'
    ),
    'noir:task:v1:0:1': solanaTaskPea(
      '61vsZeMvWughy4e93mcFUtEBghJbC9jvr4tBwxTCTZdJ',
      'noir:task:v1:0:1'
    )
  }
)

function peaAccountForRequest(requestJson: string): Readonly<Record<string, unknown>> {
  const request = JSON.parse(requestJson) as { appId?: string; family?: string }
  if (request.family === 'solana') {
    const account = request.appId === undefined ? undefined : SOLANA_TASK_PEAS[request.appId]
    if (!account) throw new Error(`Unexpected Solana task PEA appId ${request.appId}`)
    return account
  }
  if (request.appId === undefined) return GLOBAL_PEA
  const account = TASK_PEAS[request.appId]
  if (!account) throw new Error(`Unexpected task PEA appId ${request.appId}`)
  return account
}
const SOLANA_ACCOUNT = Object.freeze({
  accountId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:8z7rGBxY1EbsJwk5B4B8Ru4LhVwV9mqgZxYGKf5kSq4D',
  address: '8z7rGBxY1EbsJwk5B4B8Ru4LhVwV9mqgZxYGKf5kSq4D',
  derivationPath: "m/44'/501'/0'/0'",
  publicKey: '8z7rGBxY1EbsJwk5B4B8Ru4LhVwV9mqgZxYGKf5kSq4D',
  curve: 'ed25519',
  addressScheme: 'solana',
  derivationScheme: 'slip10'
})
const NEAR_ACCOUNT = Object.freeze({
  accountId: `near:testnet:${'11'.repeat(32)}`,
  address: '11'.repeat(32),
  derivationPath: "m/44'/397'/0'",
  publicKey: 'ed25519:8z7rGBxY1EbsJwk5B4B8Ru4LhVwV9mqgZxYGKf5kSq4D',
  curve: 'ed25519',
  addressScheme: 'near',
  derivationScheme: 'slip10'
})
const NEAR_PEA_ADDRESS = 'b90b217039eed36162aef24e79ec0be08063210c65eff1a1c3d1af7c11fa8af4'
const NEAR_PEA_PUBLIC_KEY = 'ed25519:DTLGYm12WdyTMRtPRtYAhrudpDuQYvTJnfrgq3StWJfV'
const NEAR_PEA_REQUEST = '{"version":2,"family":"near","parent":{"accountIndex":0}}'
const BINDING = Object.freeze({
  kind: 'credential',
  keyDomainId: 'key-domain:test',
  credentialGenerationId: 'credential-generation:test',
  globalUnlockEpoch: 'global-unlock:test'
})

class FakeWalletEngine implements RawWalletEngine {
  readonly createPassphrases: string[] = []
  readonly importPassphrases: string[] = []
  readonly createPasswords: string[] = []
  readonly importPasswords: string[] = []
  readonly unlockPasswords: string[] = []
  readonly rejectedRequests: number[] = []
  readonly lockedSessions: number[] = []
  readonly peaRequests: string[] = []
  peaAccountOverride: unknown = undefined
  solanaPeaSigner: string | undefined = undefined
  lastSolanaSigner = ''
  lockAllCalls = 0
  freeCalls = 0
  nextSessionId = 1
  nextRequestId = 1
  evmAccount: unknown = EVM_ACCOUNT
  privateKeyScope: { chainFamily: 'eip155' | 'near' | 'solana' | 'bip122' } | null = null
  nearPeaAddress = NEAR_PEA_ADDRESS
  nearPeaParentIndex: number | null = null
  lastNearTransactionHash = 'SysvarC1ock11111111111111111111111111111111'

  coreInfo(): unknown {
    return { apiVersion: 2, vaultVersions: [1, 2], capabilities: [] }
  }

  createWallet(wordCount: number, password: string, bip39Passphrase: string): unknown {
    this.createPasswords.push(password)
    this.createPassphrases.push(bip39Passphrase)
    return {
      mnemonic: wordCount === 12 ? MNEMONIC : `${Array(23).fill('abandon').join(' ')} art`,
      vault: VAULT
    }
  }

  importWallet(_mnemonic: string, password: string, bip39Passphrase: string): unknown {
    this.importPasswords.push(password)
    this.importPassphrases.push(bip39Passphrase)
    return VAULT
  }

  importPrivateKey(_request: unknown, password: string): unknown {
    this.importPasswords.push(password)
    return PRIVATE_KEY_VAULT
  }

  exportPrivateKey(
    _sessionId: number,
    _vault: unknown,
    _password: string,
    request?: unknown
  ): unknown {
    const chainId =
      request && typeof request === 'object' && 'chainId' in request
        ? String(request.chainId)
        : 'eip155:1'
    if (chainId.startsWith('near:')) {
      return {
        chainId,
        format: 'near_ed25519',
        privateKey: `ed25519:${'2'.repeat(64)}`,
        hex: `0x${'07'.repeat(32)}`
      }
    }
    return {
      chainId: 'eip155:1',
      format: 'hex',
      privateKey: `0x${'01'.repeat(32)}`,
      hex: `0x${'01'.repeat(32)}`
    }
  }

  sessionInfo(sessionId: number): unknown {
    return { sessionId, kind: 'mnemonic' }
  }

  unlock(_vault: unknown, password: string): unknown {
    this.unlockPasswords.push(password)
    const imported = (_vault as { version?: unknown }).version === 2
    return {
      sessionId: this.nextSessionId++,
      ...(imported
        ? {
            kind: 'private_key',
            chainFamily: this.privateKeyScope?.chainFamily ?? 'eip155'
          }
        : { kind: 'mnemonic' })
    }
  }

  lock(sessionId: number): boolean {
    this.lockedSessions.push(sessionId)
    return true
  }

  lockAll(): void {
    this.lockAllCalls += 1
  }

  deriveEvmAccount(): unknown {
    return this.evmAccount
  }

  derivePeaAccount(_sessionId: number, requestJson: string): unknown {
    this.peaRequests.push(requestJson)
    const request = JSON.parse(requestJson) as {
      family?: string
      parent?: { accountIndex?: number }
    }
    if (request.family === 'near') {
      return {
        address: this.nearPeaAddress,
        publicKey: NEAR_PEA_PUBLIC_KEY,
        curve: 'ed25519',
        derivationScheme: 'pea_v2',
        parent: { accountIndex: this.nearPeaParentIndex ?? request.parent?.accountIndex },
        family: 'near',
        addressScheme: 'near'
      }
    }
    return this.peaAccountOverride ?? peaAccountForRequest(requestJson)
  }

  deriveSolanaAccount(): unknown {
    return SOLANA_ACCOUNT
  }

  deriveNearAccount(): unknown {
    if (this.privateKeyScope?.chainFamily === 'near') {
      return {
        ...NEAR_ACCOUNT,
        derivationPath: 'm',
        derivationScheme: 'imported'
      }
    }
    return NEAR_ACCOUNT
  }

  deriveNearMlDsa65Key(): unknown {
    throw new Error('ML-DSA NEAR derivation is not available in this test')
  }

  prepareNearMlDsa65Transaction(): unknown {
    throw new Error('ML-DSA NEAR transaction signing is not available in this test')
  }

  prepareNearMlDsa65Message(): unknown {
    throw new Error('ML-DSA NEAR message signing is not available in this test')
  }

  preparePeaNearTransaction(_sessionId: number, peaRequestJson: string, request: unknown): unknown {
    this.peaRequests.push(peaRequestJson)
    const transaction = request as {
      chainId: string
      receiverId: string
      nonce: string
      blockHash: string
    }
    this.lastNearTransactionHash = transaction.blockHash
    return this.preparedNearTransaction(transaction)
  }

  preparePeaNearMessage(_sessionId: number, peaRequestJson: string, request: unknown): unknown {
    this.peaRequests.push(peaRequestJson)
    const message = request as {
      chainId: string
      message: string
      recipient: string
      nonce: string
      callbackUrl: unknown
      state: unknown
    }
    return {
      requestId: this.nextRequestId++,
      account: this.nearPeaSigner(message.chainId),
      summary: {
        chainId: message.chainId,
        accountId: this.nearPeaAddress,
        publicKey: NEAR_PEA_PUBLIC_KEY,
        signingImplicitAccountId: this.nearPeaAddress,
        accountKeyBinding: 'implicit',
        message: message.message,
        recipient: message.recipient,
        nonce: message.nonce,
        callbackUrl: message.callbackUrl,
        state: message.state,
        signingHash: `0x${'ab'.repeat(32)}`,
        requiresFullAccessKey: true
      }
    }
  }

  confirmNearTransaction(): unknown {
    return {
      signedTransaction: 'AQ==',
      transactionHash: this.lastNearTransactionHash,
      signature: NEAR_PEA_PUBLIC_KEY
    }
  }

  confirmNearMessage(): unknown {
    return {
      accountId: this.nearPeaAddress,
      publicKey: NEAR_PEA_PUBLIC_KEY,
      signature: Buffer.alloc(64, 7).toString('base64'),
      state: null,
      signingHash: `0x${'22'.repeat(32)}`
    }
  }

  private nearPeaSigner(chainId: string) {
    return {
      accountId: `${chainId}:${this.nearPeaAddress}`,
      address: this.nearPeaAddress,
      derivationPath: 'm',
      publicKey: NEAR_PEA_PUBLIC_KEY,
      curve: 'ed25519',
      addressScheme: 'near',
      derivationScheme: 'imported'
    }
  }

  private preparedNearTransaction(transaction: {
    chainId: string
    receiverId: string
    nonce: string
    blockHash: string
  }) {
    return {
      requestId: this.nextRequestId++,
      transactionHash: transaction.blockHash,
      account: this.nearPeaSigner(transaction.chainId),
      summary: {
        chainId: transaction.chainId,
        signerId: this.nearPeaAddress,
        receiverId: transaction.receiverId,
        signingPublicKey: NEAR_PEA_PUBLIC_KEY,
        signingImplicitAccountId: this.nearPeaAddress,
        accountKeyBinding: 'implicit',
        nonce: transaction.nonce,
        blockHash: transaction.blockHash,
        transactionHash: transaction.blockHash,
        totalDepositYocto: '1',
        actions: [{ type: 'transfer', depositYocto: '1' }]
      }
    }
  }

  deriveDashAccount(): never {
    throw new Error('Unexpected Dash derivation')
  }

  deriveDashAccounts(): never {
    throw new Error('Unexpected Dash batch derivation')
  }

  prepareDashPsbt(): never {
    throw new Error('Unexpected Dash PSBT prepare')
  }

  confirmDashPsbt(): never {
    throw new Error('Unexpected Dash PSBT confirm')
  }

  deriveBitcoinAccount(): never {
    throw new Error('Unexpected Bitcoin derivation')
  }

  deriveBitcoinAccounts(): never {
    throw new Error('Unexpected Bitcoin batch derivation')
  }

  prepareEvmPersonalMessage(
    _sessionId: number,
    chainId: string,
    _addressIndex: number,
    message: Uint8Array
  ): unknown {
    return {
      requestId: this.nextRequestId++,
      account: EVM_ACCOUNT,
      summary: {
        chainId,
        from: EVM_ACCOUNT.address,
        byteLength: message.byteLength,
        utf8Preview: new TextDecoder().decode(message),
        previewTruncated: false
      }
    }
  }

  preparePeaEvmPersonalMessage(
    _sessionId: number,
    requestJson: string,
    message: Uint8Array
  ): unknown {
    this.peaRequests.push(requestJson)
    const account = (this.peaAccountOverride ?? peaAccountForRequest(requestJson)) as {
      address: string
    }
    return {
      requestId: this.nextRequestId++,
      account,
      summary: {
        from: account.address,
        byteLength: message.byteLength,
        utf8Preview: new TextDecoder().decode(message),
        previewTruncated: false
      }
    }
  }

  preparePeaSolanaMessage(
    _sessionId: number,
    requestJson: string,
    executionChainId: string,
    message: Uint8Array
  ): unknown {
    this.peaRequests.push(requestJson)
    const pea = peaAccountForRequest(requestJson) as { address: string }
    const signer = this.solanaPeaSigner ?? pea.address
    this.lastSolanaSigner = signer
    return {
      requestId: this.nextRequestId++,
      account: {
        accountId: `${executionChainId}:${signer}`,
        address: signer,
        derivationPath: 'm',
        publicKey: signer,
        curve: 'ed25519',
        addressScheme: 'solana',
        derivationScheme: 'imported'
      },
      summary: {
        chainId: executionChainId,
        signer,
        messageHash: `0x${'11'.repeat(32)}`,
        byteLength: message.byteLength,
        utf8Preview: new TextDecoder().decode(message),
        previewTruncated: false
      }
    }
  }

  confirmSolanaMessage(): unknown {
    return {
      signature: '5'.repeat(87),
      publicKey: this.lastSolanaSigner,
      messageHash: `0x${'22'.repeat(32)}`
    }
  }

  prepareEvmTransaction(): never {
    throw new Error('Unexpected EVM transaction')
  }

  preparePeaEvmTransaction(): never {
    throw new Error('Unexpected PEA EVM transaction')
  }

  confirmEvmTransaction(): never {
    throw new Error('Unexpected EVM transaction confirmation')
  }

  confirmEvmPersonalMessage(): unknown {
    return {
      signature: `0x${'11'.repeat(65)}`,
      signingHash: `0x${'22'.repeat(32)}`
    }
  }

  prepareEvmTypedData(): never {
    throw new Error('Unexpected EVM typed data')
  }

  preparePeaEvmTypedData(): never {
    throw new Error('Unexpected PEA EVM typed data')
  }

  confirmEvmTypedData(): never {
    throw new Error('Unexpected EVM typed data confirmation')
  }

  prepareBitcoinPsbt(): never {
    throw new Error('Unexpected Bitcoin PSBT')
  }

  confirmBitcoinPsbt(): never {
    throw new Error('Unexpected Bitcoin PSBT confirmation')
  }

  prepareBitcoinMessage(): never {
    throw new Error('Unexpected Bitcoin message')
  }

  confirmBitcoinMessage(): never {
    throw new Error('Unexpected Bitcoin message confirmation')
  }

  verifyBitcoinMessage(): boolean {
    return false
  }

  verifyNearMessage(): unknown {
    return { signatureValid: true }
  }

  rejectSigningRequest(_sessionId: number, requestId: number): boolean {
    this.rejectedRequests.push(requestId)
    return true
  }

  free(): void {
    this.freeCalls += 1
  }
}

let sequence = 0

function command(
  operation: string,
  payload: Record<string, unknown>,
  binding: Record<string, unknown> = BINDING
) {
  sequence += 1
  return {
    protocolVersion: 2,
    commandId: `keyring-command:runtime:${sequence}`,
    engine: 'multichain',
    operation,
    binding,
    deadlineAt: Date.now() + 60_000,
    payload
  }
}

function expectSuccess(result: Awaited<ReturnType<MultichainWorkerRuntime['execute']>>) {
  expect(result).toMatchObject({ ok: true })
  if (!result.ok) throw new Error('Expected a successful keyring result')
  return result.value
}

function expectFailure(
  result: Awaited<ReturnType<MultichainWorkerRuntime['execute']>>,
  code: string
) {
  expect(result).toMatchObject({ ok: false, error: { code } })
}

function createRuntime(
  engine: FakeWalletEngine,
  options = {},
  capabilities: readonly string[] = []
) {
  return new MultichainWorkerRuntime(
    engine,
    {
      abiVersion: 'test-abi',
      sourceCommit: 'test-commit',
      capabilities
    },
    options
  )
}

function expectedVaultPassword(password: string): string {
  return createHash('sha256')
    .update('NoirWallet/multichain-vault-password/v1\0', 'utf8')
    .update(password, 'utf8')
    .digest('hex')
}

test.describe('Multichain Worker runtime boundaries', () => {
  test('accepts only the WASM hex vault representation', () => {
    expect(parseRawEncryptedVault(VAULT)).toEqual(VAULT)
    // The pinned engine writes 64 MiB / 3 passes; earlier vaults keep 19 MiB / 2 passes.
    const strongerVault = {
      ...VAULT,
      kdfParams: { memoryKib: 64 * 1024, iterations: 3, parallelism: 1 }
    }
    expect(parseRawEncryptedVault(strongerVault)).toEqual(strongerVault)
    expect(() => parseRawEncryptedVault({ ...VAULT, salt: 'EREREREREREREREREREREQ==' })).toThrow()
    expect(() => parseRawEncryptedVault({ ...VAULT, nonce: 'AA'.repeat(24) })).toThrow()
    for (const kdfParams of [
      { memoryKib: 19 * 1024, iterations: 3, parallelism: 1 },
      { memoryKib: 64 * 1024, iterations: 2, parallelism: 1 },
      { memoryKib: 64 * 1024, iterations: 3, parallelism: 2 },
      { memoryKib: 19 * 1024, iterations: 2, parallelism: 2 }
    ]) {
      expect(() => parseRawEncryptedVault({ ...VAULT, kdfParams })).toThrow(
        /KDF parameters do not match/
      )
    }
  })

  test('round-trips binary payloads through the Chrome JSON message codec', () => {
    const input = {
      operation: 'signing.prepare',
      payload: { message: new Uint8Array([0, 1, 2, 254, 255]) }
    }
    const encoded = encodeChromeRuntimeCommand(input)
    expect(encoded).toEqual({
      operation: 'signing.prepare',
      payload: { message: { $noirWalletBytes: 'AAEC/v8=' } }
    })
    expect(decodeChromeRuntimeCommand(encoded)).toEqual(input)
    expect(() => decodeChromeRuntimeCommand({ $noirWalletBytes: 'not-base64' })).toThrow()
    expect(() => decodeChromeRuntimeCommand({ $noirWalletBytes: '', extra: true })).toThrow()
  })

  test('accepts NEP-413 Base64 signatures without confusing them with NEAR public keys', () => {
    const signature = Buffer.alloc(64, 7).toString('base64')
    expect(
      parseRawSignedNearMessage({
        accountId: NEAR_ACCOUNT.address,
        publicKey: NEAR_ACCOUNT.publicKey,
        signature,
        state: null,
        signingHash: `0x${'22'.repeat(32)}`
      })
    ).toMatchObject({ signature, publicKey: NEAR_ACCOUNT.publicKey })
    expect(() =>
      parseRawSignedNearMessage({
        accountId: NEAR_ACCOUNT.address,
        publicKey: NEAR_ACCOUNT.publicKey,
        signature: `ed25519:${NEAR_ACCOUNT.address}`,
        state: null,
        signingHash: `0x${'22'.repeat(32)}`
      })
    ).toThrow(/base64/i)
  })

  test('always passes an empty BIP-39 passphrase and keeps raw session IDs private', async () => {
    const engine = new FakeWalletEngine()
    const runtime = createRuntime(engine)

    const created = expectSuccess(
      await runtime.execute(command('credential.create', { wordCount: 12, password: 'password' }))
    )
    expect(created).toEqual({ mnemonic: MNEMONIC, vault: VAULT })
    const vault = expectSuccess(
      await runtime.execute(
        command('credential.import', { mnemonic: MNEMONIC, password: 'password' })
      )
    )
    expect(engine.createPassphrases).toEqual([''])
    expect(engine.importPassphrases).toEqual([''])
    expect(engine.createPasswords).toEqual([expectedVaultPassword('password')])
    expect(engine.importPasswords).toEqual([expectedVaultPassword('password')])

    const unlocked = expectSuccess(
      await runtime.execute(command('credential.unlock', { vault, password: 'password' }))
    )
    expect(engine.unlockPasswords).toEqual([expectedVaultPassword('password')])
    expect(unlocked).toEqual({ state: 'unlocked' })
    expect(JSON.stringify(unlocked)).not.toContain('sessionId')

    const account = expectSuccess(
      await runtime.execute(
        command('account.derive-public', {
          family: 'evm',
          chainId: 'eip155:1',
          addressIndex: 0
        })
      )
    )
    expect(account).toMatchObject({ identity: { value: EVM_ACCOUNT.address } })

    expectFailure(
      await runtime.execute(
        command(
          'account.derive-public',
          { family: 'evm', chainId: 'eip155:1', addressIndex: 0 },
          { ...BINDING, credentialGenerationId: 'credential-generation:stale' }
        )
      ),
      'CREDENTIAL_LOCKED'
    )
  })

  test('derives and signs with the Global PEA without accepting a dApp scope', async () => {
    const engine = new FakeWalletEngine()
    const runtime = createRuntime(engine, {
      createSigningCommandId: () => 'signing-command:pea'
    })
    expectSuccess(
      await runtime.execute(command('credential.unlock', { vault: VAULT, password: 'password' }))
    )

    const pea = expectSuccess(
      await runtime.execute(command('account.derive-public', { family: 'pea', addressIndex: 0 }))
    )
    expect(pea).toEqual(GLOBAL_PEA)

    const prepared = expectSuccess(
      await runtime.execute(
        command('signing.prepare', {
          kind: 'pea-evm-personal-message',
          chainId: 'eip155:1',
          addressIndex: 0,
          message: new TextEncoder().encode('PEA proof')
        })
      )
    ) as { commandId: string }
    const signed = expectSuccess(
      await runtime.execute(command('signing.confirm', { signingCommandId: prepared.commandId }))
    )
    expect(signed).toMatchObject({ kind: 'signature', address: GLOBAL_PEA.address })
    expect(engine.peaRequests).toEqual([
      '{"version":1,"parent":{"addressIndex":0}}',
      '{"version":1,"parent":{"addressIndex":0}}'
    ])
  })

  test('derives task PEAs in one batch and signs with the requested task PEA', async () => {
    const engine = new FakeWalletEngine()
    const runtime = createRuntime(engine, {
      createSigningCommandId: () => 'signing-command:task-pea'
    })
    expectSuccess(
      await runtime.execute(command('credential.unlock', { vault: VAULT, password: 'password' }))
    )

    const accounts = expectSuccess(
      await runtime.execute(
        command('account.derive-public', {
          family: 'task-pea',
          addressIndex: 0,
          appIds: ['noir:task:v1:0:0', 'noir:task:v1:0:1']
        })
      )
    )
    expect(accounts).toEqual([TASK_PEAS['noir:task:v1:0:0'], TASK_PEAS['noir:task:v1:0:1']])

    const prepared = expectSuccess(
      await runtime.execute(
        command('signing.prepare', {
          kind: 'pea-evm-personal-message',
          chainId: 'eip155:1',
          addressIndex: 0,
          appId: 'noir:task:v1:0:1',
          message: new TextEncoder().encode('Task PEA proof')
        })
      )
    ) as { commandId: string }
    const signed = expectSuccess(
      await runtime.execute(command('signing.confirm', { signingCommandId: prepared.commandId }))
    )
    expect(signed).toMatchObject({
      kind: 'signature',
      address: TASK_PEAS['noir:task:v1:0:1'].address
    })
    expect(engine.peaRequests).toEqual([
      '{"version":1,"parent":{"addressIndex":0},"appId":"noir:task:v1:0:0"}',
      '{"version":1,"parent":{"addressIndex":0},"appId":"noir:task:v1:0:1"}',
      '{"version":1,"parent":{"addressIndex":0},"appId":"noir:task:v1:0:1"}'
    ])
  })

  test('derives Solana task PEAs through PEA v2 only when the WASM build supports it', async () => {
    const request = {
      family: 'solana-task-pea',
      accountIndex: 0,
      appIds: ['noir:task:v1:0:0', 'noir:task:v1:0:1']
    }
    const pinned = new FakeWalletEngine()
    const pinnedRuntime = createRuntime(pinned)
    expectSuccess(
      await pinnedRuntime.execute(
        command('credential.unlock', { vault: VAULT, password: 'password' })
      )
    )
    expectFailure(
      await pinnedRuntime.execute(command('account.derive-public', request)),
      'UNSUPPORTED_OPERATION'
    )
    expect(pinned.peaRequests).toEqual([])

    const engine = new FakeWalletEngine()
    const runtime = createRuntime(engine, {}, SOLANA_PEA_CAPABILITIES)
    expectSuccess(
      await runtime.execute(command('credential.unlock', { vault: VAULT, password: 'password' }))
    )
    expect(expectSuccess(await runtime.execute(command('account.derive-public', request)))).toEqual(
      [SOLANA_TASK_PEAS['noir:task:v1:0:0'], SOLANA_TASK_PEAS['noir:task:v1:0:1']]
    )
    expect(engine.peaRequests).toEqual([
      '{"version":2,"family":"solana","parent":{"accountIndex":0},"appId":"noir:task:v1:0:0"}',
      '{"version":2,"family":"solana","parent":{"accountIndex":0},"appId":"noir:task:v1:0:1"}'
    ])

    for (const payload of [
      { ...request, appIds: ['noir:task:v1:0:0', 'noir:task:v1:0:0'] },
      { family: 'solana-task-pea', addressIndex: 0, appIds: ['noir:task:v1:0:0'] },
      { ...request, appIds: ['noir:task:v1:00:0'] }
    ]) {
      expectFailure(
        await runtime.execute(command('account.derive-public', payload)),
        'INVALID_COMMAND'
      )
    }
    engine.peaAccountOverride = SOLANA_TASK_PEAS['noir:task:v1:0:1']
    expectFailure(
      await runtime.execute(
        command('account.derive-public', { ...request, appIds: ['noir:task:v1:0:0'] })
      ),
      'INVALID_RESPONSE'
    )
  })

  test('signs Solana messages only as the requested task PEA', async () => {
    const payload = {
      kind: 'pea-solana-message',
      chainId: SOLANA_CHAIN_ID,
      accountIndex: 0,
      appId: 'noir:task:v1:0:1',
      message: new TextEncoder().encode('Solana task PEA proof')
    }
    const pinned = new FakeWalletEngine()
    const pinnedRuntime = createRuntime(pinned)
    expectSuccess(
      await pinnedRuntime.execute(
        command('credential.unlock', { vault: VAULT, password: 'password' })
      )
    )
    expectFailure(
      await pinnedRuntime.execute(command('signing.prepare', payload)),
      'UNSUPPORTED_OPERATION'
    )
    expect(pinned.peaRequests).toEqual([])

    const engine = new FakeWalletEngine()
    let signingSequence = 0
    const runtime = createRuntime(
      engine,
      { createSigningCommandId: () => `signing-command:solana-pea:${++signingSequence}` },
      SOLANA_PEA_CAPABILITIES
    )
    expectSuccess(
      await runtime.execute(command('credential.unlock', { vault: VAULT, password: 'password' }))
    )
    const prepared = expectSuccess(await runtime.execute(command('signing.prepare', payload))) as {
      commandId: string
    }
    const signed = expectSuccess(
      await runtime.execute(command('signing.confirm', { signingCommandId: prepared.commandId }))
    )
    const taskPeaAddress = SOLANA_TASK_PEAS['noir:task:v1:0:1'].address
    expect(signed).toMatchObject({
      kind: 'signature',
      address: taskPeaAddress,
      publicKey: taskPeaAddress
    })
    const requestJson =
      '{"version":2,"family":"solana","parent":{"accountIndex":0},"appId":"noir:task:v1:0:1"}'
    expect(engine.peaRequests).toEqual([requestJson, requestJson])

    engine.solanaPeaSigner = SOLANA_TASK_PEAS['noir:task:v1:0:0'].address as string
    expectFailure(await runtime.execute(command('signing.prepare', payload)), 'INVALID_RESPONSE')
    expect(engine.rejectedRequests).toEqual([2])

    const { appId: _appId, ...withoutAppId } = payload
    expectFailure(
      await runtime.execute(command('signing.prepare', withoutAppId)),
      'UNSUPPORTED_PAYLOAD'
    )
  })

  test('rejects task PEA scopes outside the task appId format before reaching WASM', async () => {
    const engine = new FakeWalletEngine()
    const runtime = createRuntime(engine)
    expectSuccess(
      await runtime.execute(command('credential.unlock', { vault: VAULT, password: 'password' }))
    )

    for (const appIds of [
      [],
      ['noir:task:v1:0:0', 'noir:task:v1:0:0'],
      Array.from({ length: 21 }, (_, sequence) => `noir:task:v1:${sequence}:0`),
      ['noir:task:v1:01:0'],
      ['noir:task:v1:0:20'],
      ['noir:task:v1:2147483648:0'],
      ['dapp.example.com']
    ]) {
      expectFailure(
        await runtime.execute(
          command('account.derive-public', { family: 'task-pea', addressIndex: 0, appIds })
        ),
        'INVALID_COMMAND'
      )
    }
    expectFailure(
      await runtime.execute(
        command('account.derive-public', {
          family: 'pea',
          addressIndex: 0,
          appId: 'noir:task:v1:0:0'
        })
      ),
      'INVALID_COMMAND'
    )
    for (const scope of [
      { kind: 'evm-personal-message', appId: 'noir:task:v1:0:0' },
      { kind: 'pea-evm-personal-message', appId: 'dapp.example.com' }
    ]) {
      expectFailure(
        await runtime.execute(
          command('signing.prepare', {
            ...scope,
            chainId: 'eip155:1',
            addressIndex: 0,
            message: new TextEncoder().encode('Task PEA proof')
          })
        ),
        'UNSUPPORTED_PAYLOAD'
      )
    }
    expect(engine.peaRequests).toEqual([])
  })

  test('rejects WASM PEA responses scoped to a different PEA', async () => {
    const engine = new FakeWalletEngine()
    const runtime = createRuntime(engine)
    expectSuccess(
      await runtime.execute(command('credential.unlock', { vault: VAULT, password: 'password' }))
    )
    const deriveTaskZero = command('account.derive-public', {
      family: 'task-pea',
      addressIndex: 0,
      appIds: ['noir:task:v1:0:0']
    })

    engine.peaAccountOverride = GLOBAL_PEA
    expectFailure(await runtime.execute(deriveTaskZero), 'INVALID_RESPONSE')
    expectFailure(
      await runtime.execute(
        command('signing.prepare', {
          kind: 'pea-evm-personal-message',
          chainId: 'eip155:1',
          addressIndex: 0,
          appId: 'noir:task:v1:0:0',
          message: new TextEncoder().encode('Task PEA proof')
        })
      ),
      'INVALID_RESPONSE'
    )
    expect(engine.rejectedRequests).toEqual([1])

    engine.peaAccountOverride = TASK_PEAS['noir:task:v1:0:1']
    expectFailure(
      await runtime.execute(
        command('account.derive-public', {
          family: 'task-pea',
          addressIndex: 0,
          appIds: ['noir:task:v1:0:0']
        })
      ),
      'INVALID_RESPONSE'
    )
    expectFailure(
      await runtime.execute(command('account.derive-public', { family: 'pea', addressIndex: 0 })),
      'INVALID_RESPONSE'
    )
  })

  test('binds exact legacy passwords before the WASM 1024-byte boundary', async () => {
    const engine = new FakeWalletEngine()
    const runtime = createRuntime(engine)
    const legacyPassword = `  ${'\u65e7🔐'.repeat(300)}  `
    expect(new TextEncoder().encode(legacyPassword).byteLength).toBeGreaterThan(1_024)

    expectSuccess(
      await runtime.execute(
        command('credential.import', { mnemonic: MNEMONIC, password: legacyPassword })
      )
    )
    expectSuccess(
      await runtime.execute(
        command('credential.unlock', { vault: VAULT, password: legacyPassword })
      )
    )

    const expected = expectedVaultPassword(legacyPassword)
    expect(engine.importPasswords).toEqual([expected])
    expect(engine.unlockPasswords).toEqual([expected])
    expect(expected).toHaveLength(64)
    expect(expected).not.toBe(expectedVaultPassword(legacyPassword.trim()))
  })

  test('imports, exports and rewraps an EVM private-key vault without returning the key from rewrap', async () => {
    const engine = new FakeWalletEngine()
    engine.evmAccount = IMPORTED_EVM_ACCOUNT
    const runtime = createRuntime(engine)

    const vault = expectSuccess(
      await runtime.execute(
        command('credential.import-private-key', {
          privateKey: `0x${'01'.repeat(32)}`,
          password: 'password',
          chainFamily: 'eip155'
        })
      )
    )
    expect(vault).toEqual(PRIVATE_KEY_VAULT)
    expectSuccess(
      await runtime.execute(command('credential.unlock', { vault, password: 'password' }))
    )
    const account = expectSuccess(
      await runtime.execute(
        command('account.derive-public', {
          family: 'evm',
          chainId: 'eip155:1',
          addressIndex: 0
        })
      )
    )
    expect(account).toMatchObject({ derivation: { scheme: 'imported', path: 'm' } })

    const exported = expectSuccess(
      await runtime.execute(
        command('credential.export-private-key', {
          vault,
          password: 'password',
          chainId: 'eip155:1',
          addressIndex: 0
        })
      )
    )
    expect(exported).toMatchObject({ format: 'hex', privateKey: `0x${'01'.repeat(32)}` })

    const rewrapped = expectSuccess(
      await runtime.execute(
        command('credential.rewrap-private-key', {
          vault,
          currentPassword: 'password',
          newPassword: 'new-password',
          chainFamily: 'eip155'
        })
      )
    )
    expect(rewrapped).toEqual(PRIVATE_KEY_VAULT)
    expect(JSON.stringify(rewrapped)).not.toContain(`0x${'01'.repeat(32)}`)
  })

  test('derives Solana and NEAR accounts through the same isolated credential session', async () => {
    const runtime = createRuntime(new FakeWalletEngine())
    expectSuccess(
      await runtime.execute(command('credential.unlock', { vault: VAULT, password: 'password' }))
    )

    const solana = expectSuccess(
      await runtime.execute(
        command('account.derive-public', {
          family: 'solana',
          chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
          accountIndex: 0
        })
      )
    )
    expect(solana).toMatchObject({
      identity: { value: SOLANA_ACCOUNT.address },
      derivation: { scheme: 'slip10', path: "m/44'/501'/0'/0'" }
    })

    const near = expectSuccess(
      await runtime.execute(
        command('account.derive-public', {
          family: 'near',
          chainId: 'near:testnet',
          accountIndex: 0
        })
      )
    )
    expect(near).toMatchObject({
      identity: { value: NEAR_ACCOUNT.address },
      derivation: { scheme: 'slip10', path: "m/44'/397'/0'" }
    })
  })

  test('reports stable input errors instead of internal failures', async () => {
    const runtime = createRuntime(new FakeWalletEngine())

    expectFailure(
      await runtime.execute(command('credential.create', { wordCount: 18, password: 'password' })),
      'INVALID_COMMAND'
    )
    expectFailure(
      await runtime.execute(command('credential.import', { mnemonic: 'not valid', password: 'x' })),
      'INVALID_CREDENTIAL'
    )
    expectFailure(
      await runtime.execute(command('capabilities.get', { unexpected: true }, { kind: 'unbound' })),
      'INVALID_COMMAND'
    )
    expectSuccess(
      await runtime.execute(command('credential.unlock', { vault: VAULT, password: 'password' }))
    )
    expectFailure(
      await runtime.execute(
        command('account.derive-public', {
          family: 'evm',
          chainId: 'eip155:1',
          addressIndex: 0x80000000
        })
      ),
      'INVALID_COMMAND'
    )
  })

  test('rejects a raw account response that does not match the requested derivation', async () => {
    const engine = new FakeWalletEngine()
    const runtime = createRuntime(engine)
    expectSuccess(
      await runtime.execute(command('credential.unlock', { vault: VAULT, password: 'password' }))
    )
    engine.evmAccount = { ...EVM_ACCOUNT, derivationPath: "m/44'/60'/0'/0/1" }

    expectFailure(
      await runtime.execute(
        command('account.derive-public', {
          family: 'evm',
          chainId: 'eip155:1',
          addressIndex: 0
        })
      ),
      'INVALID_RESPONSE'
    )
  })

  test('enforces pending signing capacity and reports the requested command as expired', async () => {
    let now = 1_000
    let signingSequence = 0
    const engine = new FakeWalletEngine()
    const runtime = createRuntime(engine, {
      now: () => now,
      maxPendingSigning: 1,
      signingTtlMs: 10,
      createSigningCommandId: () => `signing-command:test:${++signingSequence}`
    })
    expectSuccess(
      await runtime.execute(command('credential.unlock', { vault: VAULT, password: 'password' }))
    )
    const prepared = expectSuccess(
      await runtime.execute(
        command('signing.prepare', {
          kind: 'evm-personal-message',
          chainId: 'eip155:1',
          addressIndex: 0,
          message: new TextEncoder().encode('Noir Wallet')
        })
      )
    )
    if (
      typeof prepared !== 'object' ||
      prepared === null ||
      !('commandId' in prepared) ||
      typeof prepared.commandId !== 'string'
    ) {
      throw new Error('Prepared signing command is invalid')
    }

    expectFailure(
      await runtime.execute(
        command('signing.prepare', {
          kind: 'evm-personal-message',
          chainId: 'eip155:1',
          addressIndex: 0,
          message: new Uint8Array([1])
        })
      ),
      'CAPACITY_EXCEEDED'
    )

    now += 11
    expectFailure(
      await runtime.execute(command('signing.confirm', { signingCommandId: prepared.commandId })),
      'SIGNING_COMMAND_EXPIRED'
    )
    expect(engine.rejectedRequests).toEqual([1])
  })

  test('locks the global NEAR PEA request and accepts only that response shape', () => {
    expect(nearPeaRequestJson(0)).toBe(NEAR_PEA_REQUEST)
    expect(nearPeaRequestJson(7)).toBe('{"version":2,"family":"near","parent":{"accountIndex":7}}')
    expect(JSON.parse(NEAR_PEA_REQUEST)).toEqual({
      version: 2,
      family: 'near',
      parent: { accountIndex: 0 }
    })
    expect(Object.keys(JSON.parse(NEAR_PEA_REQUEST)).sort()).toEqual([
      'family',
      'parent',
      'version'
    ])
    expect(NEAR_PEA_REQUEST.includes('appId')).toBe(false)
    expect(NEAR_PEA_REQUEST.includes('chainId')).toBe(false)

    const accepted = {
      address: NEAR_PEA_ADDRESS,
      publicKey: NEAR_PEA_PUBLIC_KEY,
      curve: 'ed25519',
      derivationScheme: 'pea_v2',
      parent: { accountIndex: 0 },
      family: 'near',
      addressScheme: 'near'
    }
    expect(parseRawNearPeaAccount(accepted, 0)).toEqual(accepted)
    for (const rejected of [
      { ...accepted, address: NEAR_PEA_ADDRESS.toUpperCase() },
      { ...accepted, publicKey: NEAR_PEA_ADDRESS },
      { ...accepted, parent: { accountIndex: 1 } }
    ]) {
      expect(() => parseRawNearPeaAccount(rejected, 0)).toThrow(
        /Derived NEAR PEA account is invalid/
      )
    }
    for (const rejected of [
      { ...accepted, curve: 'secp256k1' },
      { ...accepted, derivationScheme: 'pea_v1' },
      { ...accepted, family: 'solana' },
      { ...accepted, addressScheme: 'solana' },
      { ...accepted, appId: 'App.One' },
      { ...accepted, chainId: 'near:mainnet' }
    ]) {
      expect(() => parseRawNearPeaAccount(rejected, 0)).toThrow(/DerivedNearPeaAccount/)
    }
  })

  test('derives a global NEAR PEA from the requested parent index', async () => {
    const engine = new FakeWalletEngine()
    const runtime = createRuntime(engine)
    expectSuccess(
      await runtime.execute(command('credential.unlock', { vault: VAULT, password: 'password' }))
    )
    const pea = expectSuccess(
      await runtime.execute(
        command('account.derive-public', { family: 'near-pea', accountIndex: 2 })
      )
    )
    expect(pea).toMatchObject({
      address: NEAR_PEA_ADDRESS,
      publicKey: NEAR_PEA_PUBLIC_KEY,
      curve: 'ed25519',
      derivationScheme: 'pea_v2',
      family: 'near',
      addressScheme: 'near',
      parent: { accountIndex: 2 }
    })
    expect(engine.peaRequests).toEqual([
      '{"version":2,"family":"near","parent":{"accountIndex":2}}'
    ])
  })

  test('allows an imported NEAR PEA only at account index 0', async () => {
    const engine = new FakeWalletEngine()
    engine.privateKeyScope = { chainFamily: 'near' }
    const runtime = createRuntime(engine)
    expectSuccess(
      await runtime.execute(
        command('credential.unlock', { vault: PRIVATE_KEY_VAULT, password: 'password' })
      )
    )
    expectFailure(
      await runtime.execute(
        command('account.derive-public', { family: 'near-pea', accountIndex: 1 })
      ),
      'INVALID_COMMAND'
    )
    expect(engine.peaRequests).toEqual([])
    expectSuccess(
      await runtime.execute(
        command('account.derive-public', { family: 'near-pea', accountIndex: 0 })
      )
    )
    expect(engine.peaRequests).toEqual([NEAR_PEA_REQUEST])
    expectFailure(
      await runtime.execute(
        command('signing.prepare', {
          kind: 'pea-near-transaction',
          chainId: 'near:testnet',
          accountIndex: 1,
          transaction: {
            chainId: 'near:testnet',
            accountIndex: 1,
            signerId: NEAR_PEA_ADDRESS,
            receiverId: 'alice.near',
            nonce: '1',
            blockHash: 'SysvarC1ock11111111111111111111111111111111',
            actions: [{ type: 'transfer', depositYocto: '1' }]
          }
        })
      ),
      'INVALID_COMMAND'
    )
    expect(engine.peaRequests).toEqual([NEAR_PEA_REQUEST])

    const otherFamily = new FakeWalletEngine()
    const otherRuntime = createRuntime(otherFamily)
    expectSuccess(
      await otherRuntime.execute(
        command('credential.unlock', { vault: PRIVATE_KEY_VAULT, password: 'password' })
      )
    )
    expectFailure(
      await otherRuntime.execute(
        command('account.derive-public', { family: 'near-pea', accountIndex: 0 })
      ),
      'UNSUPPORTED_CHAIN'
    )
    expect(otherFamily.peaRequests).toEqual([])
  })

  test('prepares and confirms NEAR PEA transaction and message signing', async () => {
    const engine = new FakeWalletEngine()
    const runtime = createRuntime(engine, {
      createSigningCommandId: () => 'signing-command:near-pea'
    })
    expectSuccess(
      await runtime.execute(command('credential.unlock', { vault: VAULT, password: 'password' }))
    )
    const chainId = 'near:testnet'
    const blockHash = 'SysvarC1ock11111111111111111111111111111111'
    const transaction = {
      chainId,
      accountIndex: 0,
      signerId: NEAR_PEA_ADDRESS,
      receiverId: 'alice.near',
      nonce: '1',
      blockHash,
      actions: [{ type: 'transfer', depositYocto: '1' }]
    }
    const preparedTransaction = expectSuccess(
      await runtime.execute(
        command('signing.prepare', {
          kind: 'pea-near-transaction',
          chainId,
          accountIndex: 0,
          transaction
        })
      )
    ) as { commandId: string; summary: { fields: { signerId: string; publicKey: string } } }
    expect(preparedTransaction.summary.fields.signerId).toBe(NEAR_PEA_ADDRESS)
    expect(preparedTransaction.summary.fields.publicKey).toBe(NEAR_PEA_PUBLIC_KEY)
    const signedTransaction = expectSuccess(
      await runtime.execute(
        command('signing.confirm', { signingCommandId: preparedTransaction.commandId })
      )
    )
    expect(signedTransaction).toMatchObject({
      kind: 'signed-payload',
      transactionId: blockHash
    })

    const nonce = Buffer.alloc(32, 7).toString('base64')
    const request = {
      chainId,
      accountIndex: 0,
      accountId: NEAR_PEA_ADDRESS,
      message: 'hello',
      recipient: 'alice.near',
      nonce,
      callbackUrl: null,
      state: null
    }
    const preparedMessage = expectSuccess(
      await runtime.execute(
        command('signing.prepare', {
          kind: 'pea-near-message',
          chainId,
          accountIndex: 0,
          request
        })
      )
    ) as { commandId: string }
    const signedMessage = expectSuccess(
      await runtime.execute(
        command('signing.confirm', { signingCommandId: preparedMessage.commandId })
      )
    )
    expect(signedMessage).toMatchObject({
      kind: 'signature',
      publicKey: NEAR_PEA_PUBLIC_KEY,
      address: NEAR_PEA_ADDRESS
    })
    expect(engine.peaRequests).toEqual([
      NEAR_PEA_REQUEST,
      NEAR_PEA_REQUEST,
      NEAR_PEA_REQUEST,
      NEAR_PEA_REQUEST
    ])

    expectFailure(
      await runtime.execute(
        command('signing.prepare', {
          kind: 'pea-near-transaction',
          chainId,
          accountIndex: 1,
          transaction: { ...transaction, accountIndex: 0 }
        })
      ),
      'UNSUPPORTED_PAYLOAD'
    )
    engine.nearPeaAddress = NEAR_ACCOUNT.address
    expectFailure(
      await runtime.execute(
        command('signing.prepare', {
          kind: 'pea-near-transaction',
          chainId,
          accountIndex: 0,
          transaction
        })
      ),
      'SIGNER_MISMATCH'
    )
    engine.nearPeaAddress = NEAR_PEA_ADDRESS
    engine.nearPeaParentIndex = 1
    expectFailure(
      await runtime.execute(
        command('signing.prepare', {
          kind: 'pea-near-transaction',
          chainId,
          accountIndex: 0,
          transaction
        })
      ),
      'INVALID_RESPONSE'
    )
  })

  test('rejects a prepared NEAR PEA signer that is not bound to its parent', async () => {
    const chainId = 'near:testnet'
    const blockHash = 'SysvarC1ock11111111111111111111111111111111'
    const payload = {
      kind: 'pea-near-transaction' as const,
      chainId: chainId as 'near:testnet',
      accountIndex: 0,
      transaction: {
        chainId,
        accountIndex: 0,
        signerId: NEAR_PEA_ADDRESS,
        receiverId: 'alice.near',
        nonce: '1',
        blockHash,
        actions: [{ type: 'transfer', depositYocto: '1' }]
      }
    }
    const prepared = {
      requestId: 1,
      transactionHash: blockHash,
      account: {
        accountId: `${chainId}:${NEAR_PEA_ADDRESS}`,
        address: NEAR_PEA_ADDRESS,
        derivationPath: 'm',
        publicKey: NEAR_PEA_PUBLIC_KEY,
        curve: 'ed25519',
        addressScheme: 'near',
        derivationScheme: 'imported'
      },
      summary: {
        chainId,
        signerId: NEAR_PEA_ADDRESS,
        receiverId: 'alice.near',
        signingPublicKey: NEAR_PEA_PUBLIC_KEY,
        signingImplicitAccountId: NEAR_PEA_ADDRESS,
        accountKeyBinding: 'implicit',
        nonce: '1',
        blockHash,
        transactionHash: blockHash,
        totalDepositYocto: '1',
        actions: [{ type: 'transfer', depositYocto: '1' }]
      }
    }
    const binding = {
      expectedAddress: NEAR_PEA_ADDRESS,
      expectedPublicKey: NEAR_PEA_PUBLIC_KEY,
      mainAddress: NEAR_ACCOUNT.address
    }
    const adapted = await adaptNearPreparedSigning(
      prepared,
      payload,
      parseSigningCommandId('signing-command:near-pea'),
      Date.now() + 60_000,
      false,
      binding
    )
    expect(adapted.kind).toBe('pea-near-transaction')
    expect(adapted.prepared.summary.fields.signerId).toBe(NEAR_PEA_ADDRESS)
    await expect(
      adaptNearPreparedSigning(
        prepared,
        payload,
        parseSigningCommandId('signing-command:near-pea'),
        Date.now() + 60_000,
        false
      )
    ).rejects.toThrow(/binding is missing/)
    await expect(
      adaptNearPreparedSigning(
        prepared,
        payload,
        parseSigningCommandId('signing-command:near-pea'),
        Date.now() + 60_000,
        false,
        { ...binding, mainAddress: NEAR_PEA_ADDRESS }
      )
    ).rejects.toThrow(/parent account/)
  })

  test('creates attached NEAR key material on the worker and hides a generation failure', async () => {
    const engine = new FakeWalletEngine()
    const runtime = createRuntime(engine)
    const created = expectSuccess(
      await runtime.execute(
        command(
          'near.attached-key.create',
          { password: 'password', scheme: 'ed25519', chainId: 'near:testnet' },
          { kind: 'unbound' }
        )
      )
    ) as { words?: unknown; publicKey?: unknown; vault?: { version?: unknown } }
    expect(created.publicKey).toBe(NEAR_ACCOUNT.publicKey)
    expect(created.vault?.version).toBe(2)
    expect(typeof created.words).toBe('string')
    expect(String(created.words).split(' ')).toHaveLength(24)

    engine.createWallet = () => {
      throw new Error('abandon abandon abandon about')
    }
    const failed = await runtime.execute(
      command(
        'near.attached-key.create',
        { password: 'password', scheme: 'ed25519', chainId: 'near:testnet' },
        { kind: 'unbound' }
      )
    )
    expect(JSON.stringify(failed)).not.toContain('abandon')
    expectFailure(failed, 'INTERNAL_ERROR')
  })
})
