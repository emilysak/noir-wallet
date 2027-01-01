import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import tseslint from 'typescript-eslint'
import { CHAIN_FAMILIES } from '../../packages/extension/src/config/multichain-feature-flags.ts'

export const sourceRoot = fileURLToPath(new URL('../../packages/extension/src/', import.meta.url))
const runtimes = ['popup', 'background']
const restrictedLayers = new Map([
  ['core', ['services', 'infrastructure', 'wasm', 'store', ...runtimes]],
  ['infrastructure', ['services', 'store', ...runtimes]],
  ['popup', ['background']],
  ['background', ['popup']],
  ['services', runtimes],
  ['store', ['services', ...runtimes]],
  ['lib', ['services', 'store', ...runtimes]],
  ['types', runtimes]
])
const nonReactLayers = new Set(['core', 'services', 'infrastructure'])
const operationsModule = 'core/chains/registry/operations'
const registrationLayers = new Map([
  ['address', 'core'],
  ['evidence', 'core'],
  ['product', 'core'],
  ['read', 'infrastructure'],
  ['rpc', 'services'],
  ['transfer', 'services'],
  ['runtime', 'background'],
  ['signing', 'background']
])
const obsoleteAdapterEntry =
  /^(?:core\/chains\/chain-adapter|infrastructure\/chains\/chain-adapters)(?:\/|$)/
const transactionSigning =
  /^(?:services\/chains\/transaction-signing|infrastructure\/keyring\/(?:evm-transaction-signing|multichain\/signing-adapter(?:-near|-solana)?))$/
const transactionSubmission =
  /^(?:services\/chains\/[\w-]+\/[\w-]+-transfer-orchestrator|infrastructure\/(?:chains|zcash)\/(?:.*\/)?(?:base64-transaction-adapter|[\w-]*transaction-network-adapter))$/
const rawBroadcast = 'infrastructure/chains/transaction-broadcast'
const publicChainEntry = 'services/chains/index'
const trustedChainEntry = 'background/chains/index'
const signingAdapters = 'background/dapp/signing-adapters'
const deviceHandoffs = new Set([
  'services/hardware/keystone-transfer-adapters',
  'services/hardware/ledger-signing-client',
  'services/hardware/ledger-signing-view'
])
const transferAdapters = 'services/chains/transfer-adapters'
const quoteTransfers = 'services/chains/quote-transfers'
const familyTransferCapability = /^services\/chains\/(?:[\w-]+\/)+[\w-]+-transfer-capability$/
const coreAddresses = 'core/chains/registry/addresses'
const publicChainMessage = 'Use the public @/services/chains entry point.'
const activityDetail = 'popup/components/transaction/MultichainActivityDetail'
const sendFamilyEntry = 'services/send/send-family'
const sendAvailabilityFunctions = new Set(['isMultichainSendEnabled'])
const sharedTransferUi = new Set([
  'popup/components/transaction/NetworkSendForm',
  'popup/components/transaction/ConfiguredSendTransfer',
  'popup/components/transaction/NetworkFeeTierPicker',
  'popup/components/transaction/SendTransferView',
  'popup/components/transaction/SendFormLayout',
  'popup/components/transaction/SendInputCards',
  'popup/components/transaction/TransactionReviewView',
  'popup/components/transaction/TransactionActionReview',
  'popup/components/transaction/CrossChainSendFormView',
  'popup/components/transaction/CrossChainSendReviewView',
  'popup/hooks/useSendTransfer',
  'popup/hooks/useSendReview',
  'popup/pages/send/send-asset-form',
  'popup/pages/send/send-page',
  'popup/pages/send/hooks/use-public-send-fee',
  'popup/pages/send/hooks/use-cross-chain-send',
  'popup/pages/send/hooks/use-public-privacy-send',
  'popup/pages/send/components/privacy-send-fee-control',
  'popup/pages/send/cross-chain-send-adapter',
  'popup/pages/shield/form',
  'popup/pages/shield/shield/page',
  'popup/pages/shield/unshield/page'
])
const transactionChainFlows = new Map([
  ['core/transactions/transfer-maximum', null],
  ['services/send/transfer-maximum', null],
  ['background/wallet/software-network-metadata', null],
  ['services/activity/activity-transaction-references', null],
  ['services/activity/onchain-transaction-result', null],
  ['services/activity/onchain-transfer-activity', null],
  ['popup/pages/transactions/onchain-result/utils/view', null],
  [
    'services/activity/multichain-activity-presentation',
    new Set(['getActivityRecoveryAction', 'isActivityRecoveryTransition'])
  ],
  [activityDetail, new Set(['handleRetryBroadcast'])]
])
const genericChainFlows = new Set([
  'background/account/account-networks',
  'background/account/receive-targets',
  'background/activity/activity',
  'background/activity/activity-readers',
  'background/portfolio/balance-runtime',
  'background/portfolio/portfolio',
  'background/portfolio/portfolio-readers',
  'background/wallet/create-wallet-cleanup',
  'background/wallet/session-transitions',
  'background/wallet/software-account-address-preview',
  'background/bootstrap/chain-runtime',
  'background/bootstrap/startup',
  'background/bootstrap/lifecycle-listeners',
  'background/bootstrap/network-mode',
  'background/messaging/router',
  'background/messaging/handlers/transactions',
  signingAdapters,
  trustedChainEntry,
  coreAddresses,
  operationsModule,
  'infrastructure/chains/readers',
  'popup/components/transaction/MultichainActivityPanel',
  'popup/components/transaction/MultichainActivityDetail',
  'popup/hooks/useSwapFormNetworkFee',
  'popup/pages/transactions/onchain-result/page',
  'services/account/receive-targets-client',
  'services/account/rpc-adapters',
  'services/balance/transport',
  publicChainEntry,
  transferAdapters,
  'popup/pages/home/utils/home-action-availability',
  'background/messaging/handlers/transfers/operation',
  sendFamilyEntry,
  'services/chains/account-transfer',
  'services/chains/chain-reads',
  'popup/pages/transactions/onchain-result/hooks/use-status',
  'services/activity/wallet-activity-client',
  'background/chains/native/native-transaction-monitor',
  'background/chains/native/native-transfer-controller',
  'services/portfolio/unified-portfolio-coordinator'
])

function unwrapExpression(node) {
  while (
    [
      'ChainExpression',
      'TSAsExpression',
      'TSTypeAssertion',
      'TSNonNullExpression',
      'TSSatisfiesExpression'
    ].includes(node?.type)
  ) {
    node = node.expression
  }
  return node
}

function propertyName(node, sourceCode) {
  const key = node.property ?? node.key
  return node.computed ? staticString(key, sourceCode) : (key.name ?? key.value)
}

function bindingDefinition(node, sourceCode) {
  for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(node.name)
    if (variable) return variable.defs[0]
  }
}

function matchesSelector(node, pattern, sourceCode, seen = new Set()) {
  node = unwrapExpression(node)
  if (node?.type === 'MemberExpression') return pattern.test(propertyName(node, sourceCode))
  if (node?.type !== 'Identifier') return false
  if (pattern.test(node.name)) return true
  const binding = bindingDefinition(node, sourceCode)
  if (!binding || seen.has(binding)) return false
  const declaration = binding.node
  const constant = declaration.parent?.kind === 'const'
  if (!constant && binding.type !== 'Parameter') return false
  if (constant && declaration.id.type === 'Identifier') {
    seen.add(binding)
    return matchesSelector(declaration.init, pattern, sourceCode, seen)
  }
  const parent = binding.name.parent
  const property = parent?.type === 'AssignmentPattern' ? parent.parent : parent
  return (
    property?.type === 'Property' &&
    property.parent.type === 'ObjectPattern' &&
    pattern.test(propertyName(property, sourceCode))
  )
}

function isInsideFunction(node, names) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === 'FunctionDeclaration' && names.has(parent.id?.name)) return true
    if (
      ['ArrowFunctionExpression', 'FunctionExpression'].includes(parent.type) &&
      parent.parent.type === 'VariableDeclarator' &&
      names.has(parent.parent.id.name)
    ) {
      return true
    }
  }
  return false
}

const familySelector = /^(?:family|\w+Family)$/
const sharedTransactionModel =
  /^(?:core\/transactions\/(?:domain\/[^/]+|transaction-result|transfer-maximum)|core\/chains\/contracts\/transaction|services\/send\/transfer-maximum)$/
const familyNames = CHAIN_FAMILIES.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
const familyTypes = familyNames.map(name => name[0].toUpperCase() + name.slice(1)).join('|')
const chainField = new RegExp(`^(?:${familyNames.join('|')})(?:[A-Z_]|$)`)
const chainType = new RegExp(`(?:${familyTypes})(?:[A-Z]|$)`)
const chainImplementation = new RegExp(
  `^(?:(?:services|infrastructure)/chains/[\\w-]+/|(?:core|services|infrastructure)/chains/(?:${familyNames.join('|')})(?:/|$)|(?:core|infrastructure)/zcash/)`
)
const chainFeeHelper = new RegExp(`(?:${familyTypes})\\w*(?:Fee|FeePreviews?|TierPreviews?)$`)
const runtimeConsumer = /^background\/(?:account|activity|portfolio|wallet)\//
const chainRuntime = /^background\/chains\/[\w-]+\/[\w-]+-runtime$/
const chainIdSelector = /^(?:chainId|\w+ChainId)$/
const assetIdSelector = /^(?:assetId|\w+AssetId)$/
const namespaceSelector = /^(?:namespace|\w+Namespace)$/
const recoverySelector = /^(?:recovery(?:Action|Family)|\w+Recovery(?:Action|Family))$/
const familyChainIds = /^(?:evm|bitcoin|zcash|near|solana|dash)ChainId(s)?$/i
const chainNamespaceLiteral =
  /^(?:[a-z][a-z\d-]*:|(?:eip155|bip122|bitcoin|zcash|near|solana|dash)$)/
const sendChainLiteral = /^(?:chain\.[\w-]+|evm|bitcoin|zcash|near|solana|dash|tron|eip155|bip122)$/
const chainPolicyReference = /^(?:resolve\w+FeatureRuntimePolicy|[A-Z\d]+_CHAIN_FEATURE_FLAG)$/
const restrictedServiceDomains = new Map([
  ['chains', ['swap', 'shield', 'workflows']],
  ['swap', ['shield', 'workflows']],
  ['shield', ['swap', 'workflows']]
])

function forbiddenServiceDomain(from, target) {
  if (from === 'clients') return target !== 'clients'
  return restrictedServiceDomains.get(from)?.includes(target)
}

function staticString(node, sourceCode, seen = new Set()) {
  node = unwrapExpression(node)
  if (!node || seen.has(node)) return
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node.type === 'Identifier') {
    const declaration = bindingDefinition(node, sourceCode)?.node
    if (declaration?.parent?.kind === 'const' && declaration.id.type === 'Identifier') {
      return staticString(declaration.init, sourceCode, new Set(seen).add(node))
    }
  }
  if (node.type === 'TemplateLiteral') {
    let value = node.quasis[0].value.cooked
    for (const [index, expression] of node.expressions.entries()) {
      const part = staticString(expression, sourceCode, seen)
      if (part === undefined) return
      value += part + node.quasis[index + 1].value.cooked
    }
    return value
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = staticString(node.left, sourceCode, seen)
    const right = staticString(node.right, sourceCode, seen)
    if (left !== undefined && right !== undefined) return left + right
  }
}

function sourcePath(filename) {
  return relative(sourceRoot, filename).split(sep).join('/')
}

function modulePath(path) {
  return path.replace(/\/$/, '').replace(/(?:\.d)?\.[cm]?[jt]sx?$/, '')
}

function isTypeOnlyReference(node) {
  return (
    node.type === 'TSImportType' ||
    node.importKind === 'type' ||
    node.exportKind === 'type' ||
    (node.specifiers?.length > 0 &&
      node.specifiers.every(
        specifier => specifier.importKind === 'type' || specifier.exportKind === 'type'
      ))
  )
}

function referencesRuntimeExport(declaration, name) {
  const namedOnly = name instanceof RegExp
  if (declaration.type !== 'ImportDeclaration' && declaration.type !== 'ExportNamedDeclaration') {
    return !namedOnly
  }
  return (
    (!namedOnly && !declaration.specifiers.length) ||
    declaration.specifiers.some(specifier => {
      if (specifier.importKind === 'type' || specifier.exportKind === 'type') return false
      const binding =
        specifier.type === 'ImportSpecifier'
          ? specifier.imported
          : specifier.type === 'ExportSpecifier'
            ? specifier.local
            : undefined
      if (!binding) return !namedOnly
      const exported = binding.name ?? binding.value
      return namedOnly ? name.test(exported) : exported === name
    })
  )
}

function isContractDeclaration(node) {
  if (['TSInterfaceDeclaration', 'TSTypeAliasDeclaration', 'EmptyStatement'].includes(node.type)) {
    return true
  }
  if (node.type === 'ImportDeclaration' || node.type === 'TSImportEqualsDeclaration') {
    return isTypeOnlyReference(node)
  }
  if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration') {
    return node.declaration ? isContractDeclaration(node.declaration) : isTypeOnlyReference(node)
  }
  return node.type === 'ExportAllDeclaration' && node.exportKind === 'type'
}

function referencePath(specifier, filename) {
  const [path] = specifier.split(/[?#]/, 1)
  if (/^(react|react-dom)(\/|$)/.test(path)) return 'react'
  if (path.startsWith('@/')) return sourcePath(resolve(sourceRoot, path.slice(2)))
  if (/^\/?src\//.test(path)) return sourcePath(resolve(sourceRoot, path.replace(/^\/?src\//, '')))
  if (isAbsolute(path) || /^\.{1,2}(\/|$)/.test(path))
    return sourcePath(resolve(dirname(filename), path))
}

function isTransactionExecution(targetModule) {
  return transactionSigning.test(targetModule) || transactionSubmission.test(targetModule)
}

function forbidden(layer, target) {
  if (layer.startsWith('services/') && layer !== publicChainEntry) {
    const [targetLayer, domain] = target.split('/')
    return targetLayer === 'services' && forbiddenServiceDomain(layer.split('/')[1], domain)
  }
  if (target === 'react') return nonReactLayers.has(layer)
  const entry = modulePath(target)
  const targetModule = entry.replace(/\/index$/, '')
  if (obsoleteAdapterEntry.test(entry)) return true
  if ((layer === 'popup' || layer === publicChainEntry) && isTransactionExecution(targetModule)) {
    return true
  }
  if (layer === 'core' && /^lib\/fetch(?:\/index)?(?:\.[cm]?[jt]sx?)?$/.test(target)) return true
  return restrictedLayers.get(layer)?.includes(target.split('/')[0])
}

function boundaryVisitors(context, collect) {
  const filename = context.physicalFilename
  const file = sourcePath(filename)
  const entry = modulePath(file)
  const generic = genericChainFlows.has(entry)
  const transferUi = sharedTransferUi.has(entry)
  const transactionScope = transactionChainFlows.get(entry)
  const { sourceCode } = context
  const contract = /^core\/chains\/contracts\/[^/]+\.ts$/.test(file)
  const publicChains = entry === publicChainEntry
  const transfer = entry === transferAdapters
  const signing = entry === signingAdapters
  const readers = entry === 'infrastructure/chains/readers'
  const blocksSubmission = transfer || signing || readers
  const [layer, ...directories] = sourcePath(dirname(filename)).split('/')
  const sharedPopup = layer === 'popup' && (transferUi || generic || transactionScope !== undefined)
  const publicConsumer = layer === 'popup' || (layer === 'services' && directories[0] !== 'chains')
  const references = collect && new Set()
  collect?.set(file, references)

  function checkRegistration(declaration) {
    if (isTypeOnlyReference(declaration)) return
    if (declaration.type === 'ImportDeclaration') {
      const bindings = context.sourceCode.getDeclaredVariables(declaration)
      for (const specifier of declaration.specifiers) {
        if (specifier.importKind === 'type') continue
        if (specifier.type !== 'ImportSpecifier') {
          context.report({ node: specifier, message: 'Use a named import from chain operations.' })
          continue
        }
        if ((specifier.imported.name ?? specifier.imported.value) !== 'defineChainCapabilities')
          continue
        const binding = bindings.find(variable => variable.name === specifier.local.name)
        for (const { identifier } of binding.references) {
          const call = identifier.parent
          const kind =
            call.type === 'CallExpression' && call.callee === identifier
              ? staticString(call.arguments[0], context.sourceCode)
              : undefined
          if (registrationLayers.get(kind) !== layer) {
            context.report({
              node: identifier,
              message:
                'Register chain capabilities directly in the layer that owns the capability kind.'
            })
          }
        }
      }
      return
    }
    if (
      declaration.type === 'ExportNamedDeclaration' &&
      declaration.specifiers.every(
        specifier =>
          specifier.exportKind === 'type' ||
          (specifier.local.name ?? specifier.local.value) !== 'defineChainCapabilities'
      )
    )
      return
    context.report({
      node: declaration,
      message: 'Import defineChainCapabilities by name and register it in its owning layer.'
    })
  }

  function check(node, glob = false) {
    const specifier = staticString(node, context.sourceCode)
    if (specifier === undefined || (glob && /[*?{}[\]!]/.test(specifier))) {
      context.report({
        node,
        message: 'Use a statically resolvable module path so architecture checks can verify it.'
      })
      return
    }
    const target = referencePath(specifier, filename)
    if (!target) return
    references?.add(target)
    const targetEntry = modulePath(target)
    const targetModule = targetEntry.replace(/\/index$/, '')
    const declaration =
      node.parent.type === 'TSExternalModuleReference' ? node.parent.parent : node.parent
    const runtimeReference = !isTypeOnlyReference(declaration)
    if (targetEntry === operationsModule) checkRegistration(declaration)
    const [targetLayer, domain] = target.split('/')
    if (targetLayer === 'wasm' && layer !== 'infrastructure' && layer !== 'wasm') {
      context.report({ node, message: 'Access WASM packages through Infrastructure adapters.' })
    } else if (forbidden(layer, target)) {
      context.report({ node, message: `The ${layer} layer must not reference ${target}.` })
    } else if (publicChains && isTransactionExecution(targetModule)) {
      context.report({ node, message: `Keep signing and broadcast execution out of ${entry}.` })
    } else if (
      runtimeReference &&
      (((transfer || readers) && transactionSigning.test(targetModule)) ||
        (blocksSubmission && transactionSubmission.test(targetModule)) ||
        ((layer === 'popup' || publicChains || blocksSubmission) && targetModule === rawBroadcast))
    ) {
      context.report({ node, message: `Keep signing and broadcast execution out of ${entry}.` })
    } else if (targetModule === quoteTransfers) {
      const internalConsumer =
        layer === 'services' && ['chains', 'swap'].includes(directories[0]) && !publicChains
      if (!internalConsumer || declaration.type.startsWith('Export')) {
        context.report({ node, message: 'Keep quote transfers internal to Chains and Swap.' })
      } else if (declaration.type === 'ImportDeclaration') {
        for (const binding of sourceCode.getDeclaredVariables(declaration)) {
          for (const { identifier } of binding.references) {
            if (['ExportSpecifier', 'ExportDefaultDeclaration'].includes(identifier.parent.type)) {
              context.report({
                node: identifier,
                message: 'Keep quote transfers internal to Chains and Swap.'
              })
            }
          }
        }
      }
    }
    const walletClient = /^services\/chains\/[\w-]+\/[\w-]+-wallet-client$/.test(targetModule)
    const directChainBusiness =
      sharedPopup &&
      !walletClient &&
      !isTransactionExecution(targetModule) &&
      (chainImplementation.test(targetModule) ||
        (/^services\/(?:send|swap)\//.test(targetModule) &&
          referencesRuntimeExport(declaration, chainFeeHelper)))
    if (
      runtimeReference &&
      (directChainBusiness ||
        (publicConsumer &&
          (targetModule === transferAdapters || familyTransferCapability.test(targetModule))) ||
        (layer === 'popup' &&
          targetModule === coreAddresses &&
          referencesRuntimeExport(declaration, 'addressAdapters')) ||
        (publicConsumer &&
          targetModule === 'services/chains/zcash/zcash-transfer' &&
          ['buildZcashTransaction', 'sendZcashTransaction'].some(method =>
            referencesRuntimeExport(declaration, method)
          )))
    ) {
      context.report({ node, message: publicChainMessage })
    }
    if (
      runtimeReference &&
      layer === 'background' &&
      targetModule === signingAdapters &&
      entry !== trustedChainEntry
    ) {
      context.report({ node, message: 'Use getTrustedChainAdapter for signing.' })
    }
    if (runtimeReference && runtimeConsumer.test(entry) && chainRuntime.test(targetModule)) {
      context.report({
        node,
        message: 'Use a registered runtime capability in shared business logic.'
      })
    }
    if (publicConsumer && !deviceHandoffs.has(entry)) {
      if (
        walletClient ||
        (layer === 'popup' && targetModule === 'services/chains/wallet-runtime-client')
      ) {
        const declaration = node.parent
        const allowed =
          declaration.type === 'TSImportType' ||
          declaration.importKind === 'type' ||
          declaration.exportKind === 'type' ||
          (declaration.type === 'ImportDeclaration' &&
            declaration.specifiers.length > 0 &&
            declaration.specifiers.every(
              specifier =>
                specifier.importKind === 'type' ||
                (specifier.type === 'ImportSpecifier' &&
                  specifier.imported.name?.endsWith('WalletClientError'))
            ))
        if (!allowed)
          context.report({
            node,
            message: publicChainMessage
          })
      }
    }
    if (layer === 'popup') {
      if (
        /^(lib\/fetch(?:\/index)?|services\/api\/noir-api-client)(?:\.[cm]?[jt]sx?)?$/.test(target)
      ) {
        context.report({
          node,
          message: 'Call a business service instead of a transport client from Popup.'
        })
      }
      const entry = target.match(/^(services\/(?:balance|market)|store\/(?:balance|price))\//)?.[1]
      if (entry) context.report({ node, message: `Use the public @/${entry} entry point.` })
    }
    if (layer !== 'services' || targetLayer !== 'services') return
    const from = directories[0]
    if (forbiddenServiceDomain(from, domain)) {
      context.report({
        node,
        message: `services/${from} must not reference services/${domain} directly.`
      })
    }
  }

  function inTransactionFlow(node) {
    return (
      transactionScope === null ||
      Boolean(transactionScope && isInsideFunction(node, transactionScope))
    )
  }

  function matchesChainLiteral(selector, literal, prefix = false) {
    if (literal === undefined) return false
    const known = knownChainNamespace.test(literal)
    const chainId = known || chainIdPrefix.test(literal)
    return (
      (chainId && matchesSelector(selector, chainIdSelector, sourceCode)) ||
      ((transferUi ? known : !prefix || chainId) &&
        matchesSelector(selector, namespaceSelector, sourceCode)) ||
      (transferUi &&
        known &&
        literal.includes(':') &&
        matchesSelector(selector, assetIdSelector, sourceCode))
    )
  }

  function inSendAvailability(node) {
    if (entry === sendFamilyEntry) return isInsideFunction(node, sendAvailabilityFunctions)
    for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
      if (parent.type === 'VariableDeclarator' && parent.id.name === 'multichainSendEnabled') {
        return parent.init === child
      }
    }
    return false
  }

  function checkSendAvailability(node) {
    if (!inSendAvailability(node)) return
    const imported = node.type === 'Identifier' ? bindingDefinition(node, sourceCode)?.node : null
    if (
      matchesSelector(node, chainPolicyReference, sourceCode) ||
      chainPolicyReference.test(imported?.imported?.name ?? imported?.imported?.value) ||
      sendChainLiteral.test(staticString(node, sourceCode)) ||
      (node.type === 'MemberExpression' &&
        matchesSelector(node.object, /^CHAIN_FAMILY_POLICY$/, sourceCode) &&
        sendChainLiteral.test(propertyName(node, sourceCode)))
    ) {
      context.report({
        node,
        message: 'Derive multichain send availability from registered send capabilities.'
      })
    }
  }

  function reportChainDispatch(node) {
    context.report({
      node,
      message:
        'Dispatch through a registered capability instead of branching on a chain family in a shared workflow.'
    })
  }

  return {
    ...(sharedTransactionModel.test(entry) && {
      'TSPropertySignature[optional=true]'(node) {
        if (!chainField.test(propertyName(node, sourceCode))) return
        let owner = node.parent.parent
        if (
          owner.type === 'TSTypeParameterInstantiation' &&
          owner.parent.typeName?.name === 'Readonly'
        ) {
          owner = owner.parent.parent
        }
        if (chainType.test(owner.id?.name)) return
        if (
          node.parent.type === 'TSTypeLiteral' &&
          owner.type !== 'TSTypeAliasDeclaration' &&
          owner.type !== 'TSTypeAnnotation'
        )
          return
        context.report({
          node,
          message: 'Keep chain-specific optional fields out of shared transaction models.'
        })
      }
    }),
    ...(layer === 'store' && {
      'Identifier[name="setInterval"]'(node) {
        if (sourceCode.isGlobalReference(node)) {
          context.report({ node, message: 'Schedule periodic refreshes in the owning runtime.' })
        }
      }
    }),
    ...(['services', 'store'].includes(layer) && {
      MemberExpression(node) {
        const owner = unwrapExpression(node.object)
        if (owner.type !== 'Identifier' || !sourceCode.isGlobalReference(owner)) return
        const key = propertyName(node, sourceCode)
        if (
          layer === 'store' &&
          key === 'setInterval' &&
          ['window', 'globalThis', 'self'].includes(owner.name)
        ) {
          context.report({ node, message: 'Schedule periodic refreshes in the owning runtime.' })
        }
        if (
          layer === 'services' &&
          ((owner.name === 'window' && ['close', 'focus', 'open'].includes(key)) ||
            (owner.name === 'document' &&
              [
                'body',
                'activeElement',
                'querySelector',
                'querySelectorAll',
                'getElementById'
              ].includes(key)))
        ) {
          context.report({
            node,
            message: 'Manage page elements and window interactions in Popup.'
          })
        }
      }
    }),
    ...((entry === 'popup/app' || entry === sendFamilyEntry) && {
      'Identifier, MemberExpression, Literal, TemplateLiteral, BinaryExpression[operator="+"]':
        checkSendAvailability
    }),
    'BinaryExpression, SwitchCase'(node) {
      const transaction = inTransactionFlow(node)
      if (!generic && !transaction && !transferUi && entry !== activityDetail) return
      const pairs =
        node.type === 'SwitchCase'
          ? [[node.parent.discriminant, node.test]]
          : ['===', '!==', '==', '!='].includes(node.operator)
            ? [
                [node.left, node.right],
                [node.right, node.left]
              ]
            : []
      const dispatches = pairs.some(([selector, value]) => {
        const literal = staticString(value, sourceCode)
        const matches = pattern => matchesSelector(selector, pattern, sourceCode)
        if (literal !== undefined) {
          if ((generic || transaction || transferUi) && matches(familySelector)) {
            const coveredBySendAvailability =
              entry === sendFamilyEntry &&
              sendChainLiteral.test(literal) &&
              inSendAvailability(value)
            return !coveredBySendAvailability
          }
          if (
            (transaction || entry === activityDetail) &&
            literal !== 'none' &&
            matches(recoverySelector)
          )
            return true
        }
        return (
          (transaction || transferUi) &&
          (matchesChainLiteral(selector, literal) ||
            (matches(chainIdSelector) && matchesSelector(value, familyChainIds, sourceCode)))
        )
      })
      if (dispatches) reportChainDispatch(node)
    },
    'CallExpression[callee.type="MemberExpression"]'(node) {
      const transaction = transferUi || inTransactionFlow(node)
      if (!generic && !transaction) return
      const {
        callee,
        arguments: [argument]
      } = node
      const method = propertyName(callee, sourceCode)
      const receiver = unwrapExpression(callee.object)
      if (transaction && method === 'startsWith') {
        const prefix = staticString(argument, sourceCode)
        if (matchesChainLiteral(receiver, prefix, true)) reportChainDispatch(node)
      }
      if (
        method === 'includes' &&
        ((transaction &&
          matchesSelector(receiver, familyChainIds, sourceCode) &&
          matchesSelector(argument, chainIdSelector, sourceCode)) ||
          (receiver.type === 'ArrayExpression' &&
            receiver.elements.some(element => {
              const literal = staticString(element, sourceCode)
              return (
                literal !== undefined &&
                (matchesSelector(argument, familySelector, sourceCode) ||
                  (transaction && matchesChainLiteral(argument, literal)))
              )
            })))
      ) {
        reportChainDispatch(node)
      }
    },
    Program(node) {
      if (layer === 'ports') {
        context.report({ node, message: 'Keep shared contracts in their owning Core domain.' })
      }
      if (obsoleteAdapterEntry.test(entry)) {
        context.report({ node, message: 'Use the capability-specific chain adapter entry points.' })
      }
      if (contract) {
        for (const declaration of node.body) {
          if (!isContractDeclaration(declaration)) {
            context.report({
              node: declaration,
              message:
                'Chain contracts must contain only type declarations and type-only imports or exports.'
            })
          }
        }
      }
      if (['core', ...runtimes].includes(layer) && directories.includes('services')) {
        context.report({
          node,
          message: `Use the top-level services layer instead of a services directory inside ${layer}.`
        })
      }
    },
    'ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression, TSImportType'(
      node
    ) {
      if (node.source) check(node.source)
    },
    TSExternalModuleReference: node => check(node.expression),
    "CallExpression[callee.name='require'], CallExpression[callee.object.name='require'][callee.property.name='resolve']"(
      node
    ) {
      if (node.arguments.length) check(node.arguments[0])
    },
    "CallExpression[callee.object.type='MetaProperty'][callee.property.name='glob']"(node) {
      check(node.arguments[0] ?? node, true)
    },
    'JSXElement, JSXFragment'(node) {
      if (nonReactLayers.has(layer)) context.report({ node, message: `Keep JSX out of ${layer}.` })
    }
  }
}

export function extensionBoundaries(collect) {
  const rule = { meta: { schema: [] }, create: context => boundaryVisitors(context, collect) }
  return {
    files: ['packages/extension/src/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'],
    ignores: ['packages/extension/src/wasm/zcash/**', 'packages/extension/src/wasm/**/*.d.ts'],
    languageOptions: {
      parser: tseslint.parser,
      globals: {
        document: 'readonly',
        window: 'readonly',
        self: 'readonly',
        setInterval: 'readonly'
      }
    },
    plugins: { architecture: { rules: { 'direct-layer-references': rule } } },
    rules: { 'architecture/direct-layer-references': 'error' }
  }
}

export function indirectViolations(graph) {
  const violations = []
  const serviceDomains = ['clients', ...restrictedServiceDomains.keys()].map(
    name => `services/${name}`
  )
  for (const boundary of [...restrictedLayers.keys(), ...serviceDomains, publicChainEntry]) {
    const roots = [...graph.keys()].filter(file =>
      boundary === publicChainEntry
        ? modulePath(file) === publicChainEntry
        : file.startsWith(`${boundary}/`)
    )
    const seen = new Set(roots)
    const queue = roots.map(file => [file])
    for (const chain of queue) {
      for (const target of graph.get(chain.at(-1)) ?? []) {
        if (seen.has(target)) continue
        seen.add(target)
        if (forbidden(boundary, target)) {
          if (chain.length > 1) violations.push([...chain, target])
        } else if (graph.has(target)) queue.push([...chain, target])
      }
    }
  }
  return violations
}
