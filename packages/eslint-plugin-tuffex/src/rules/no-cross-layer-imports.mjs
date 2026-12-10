/**
 * Rule: `tuffex/no-cross-layer-imports`
 *
 * Enforces the strict unidirectional package DAG across `@talex-touch/tuffex*`:
 *   - Layer 0: `@talex-touch/tuffex-core` (cannot import Layer 1 or Layer 2)
 *   - Layer 1: `@talex-touch/tuffex` (cannot import any Layer 2 package)
 *   - Layer 2: `@talex-touch/tuffex-{fx,ai,charts,editors,terminal}` (mutually independent;
 *              each may depend ONLY on Layer 0 + Layer 1, never on another Layer 2 package)
 *
 * Also blocks deep internal source/dist path imports across `@talex-touch/tuffex*` package
 * boundaries in all consumer and library files.
 */

export const PACKAGE_LAYERS = {
  '@talex-touch/tuffex-core': { layer: 0, dir: 'tuffex-core' },
  '@talex-touch/tuffex': { layer: 1, dir: 'tuffex' },
  '@talex-touch/tuffex-fx': { layer: 2, dir: 'tuffex-fx' },
  '@talex-touch/tuffex-ai': { layer: 2, dir: 'tuffex-ai' },
  '@talex-touch/tuffex-charts': { layer: 2, dir: 'tuffex-charts' },
  '@talex-touch/tuffex-editors': { layer: 2, dir: 'tuffex-editors' },
  '@talex-touch/tuffex-terminal': { layer: 2, dir: 'tuffex-terminal' },
}

const DIR_TO_PACKAGE = Object.fromEntries(
  Object.entries(PACKAGE_LAYERS).map(([pkg, meta]) => [meta.dir, pkg]),
)

const DEEP_INTERNAL_RE = /^@talex-touch\/tuffex(?:-(?:core|fx|ai|charts|editors|terminal))?\/(?:packages\/|src\/|dist\/)/
const RELATIVE_CROSS_PKG_RE = /(?:\.\.\/)+(?:.*\/)?(tuffex(?:-(?:core|fx|ai|charts|editors|terminal))?)(?:\/|$)/

export function detectOwningPackage(filename, explicitPackage) {
  if (explicitPackage && PACKAGE_LAYERS[explicitPackage])
    return explicitPackage
  if (!filename || typeof filename !== 'string')
    return null
  const normalized = filename.replace(/\\/g, '/')
  const match = /(?:^|\/)packages\/(tuffex(?:-(?:core|fx|ai|charts|editors|terminal))?)\//.exec(normalized)
  if (!match)
    return null
  return DIR_TO_PACKAGE[match[1]] || null
}

export function extractTargetPackage(specifier) {
  if (!specifier || typeof specifier !== 'string')
    return null
  const match = /^(@talex-touch\/tuffex(?:-(?:core|fx|ai|charts|editors|terminal))?)(?:\/|$)/.exec(specifier)
  return match ? match[1] : null
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Enforce strict unidirectional DAG across @talex-touch/tuffex* layers and disallow deep internal cross-package imports.',
      recommended: true,
    },
    schema: [
      {
        type: 'object',
        properties: {
          currentPackage: {
            type: 'string',
            enum: Object.keys(PACKAGE_LAYERS),
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      upwardImport:
        'Cross-layer DAG violation: {{fromPkg}} (Layer {{fromLayer}}) cannot import {{toPkg}} (Layer {{toLayer}}).',
      lateralLayer2Import:
        'Cross-layer DAG violation: Layer 2 package {{fromPkg}} cannot import sibling Layer 2 package {{toPkg}}. Share contracts via @talex-touch/tuffex-core or @talex-touch/tuffex.',
      deepInternalImport:
        'Avoid deep internal import "{{specifier}}". Import from the package public entrypoint instead.',
      relativeCrossPackageImport:
        'Avoid relative cross-package import "{{specifier}}" into {{toPkg}}. Import via package name or respect the layer DAG.',
    },
  },

  create(context) {
    const options = context.options?.[0] ?? {}
    const filename = context.filename ?? context.getFilename?.() ?? ''
    const currentPkg = detectOwningPackage(filename, options.currentPackage)
    const currentMeta = currentPkg ? PACKAGE_LAYERS[currentPkg] : null

    function checkSpecifier(specifier, reportNode) {
      if (typeof specifier !== 'string' || !specifier)
        return

      // 1. Block deep internal `@talex-touch/tuffex*/src/...` or `/packages/...` or `/dist/...` everywhere
      if (DEEP_INTERNAL_RE.test(specifier)) {
        context.report({
          node: reportNode,
          messageId: 'deepInternalImport',
          data: { specifier },
        })
        return
      }

      // 2. Check package-to-package DAG rules
      const targetPkg = extractTargetPackage(specifier)
      if (targetPkg && currentMeta && targetPkg !== currentPkg) {
        const targetMeta = PACKAGE_LAYERS[targetPkg]
        if (!targetMeta)
          return

        if (targetMeta.layer > currentMeta.layer) {
          context.report({
            node: reportNode,
            messageId: 'upwardImport',
            data: {
              fromPkg: currentPkg,
              fromLayer: String(currentMeta.layer),
              toPkg: targetPkg,
              toLayer: String(targetMeta.layer),
            },
          })
          return
        }

        if (currentMeta.layer === 2 && targetMeta.layer === 2) {
          context.report({
            node: reportNode,
            messageId: 'lateralLayer2Import',
            data: {
              fromPkg: currentPkg,
              toPkg: targetPkg,
            },
          })
          return
        }
      }

      // 3. Block relative escapes jumping into another tuffex* package directory
      if (specifier.startsWith('..')) {
        const relMatch = RELATIVE_CROSS_PKG_RE.exec(specifier)
        if (relMatch) {
          const targetDir = relMatch[1]
          const relTargetPkg = DIR_TO_PACKAGE[targetDir]
          if (relTargetPkg && relTargetPkg !== currentPkg) {
            context.report({
              node: reportNode,
              messageId: 'relativeCrossPackageImport',
              data: {
                specifier,
                toPkg: relTargetPkg,
              },
            })
          }
        }
      }
    }

    return {
      ImportDeclaration(node) {
        checkSpecifier(node.source?.value, node.source || node)
      },
      ExportNamedDeclaration(node) {
        if (node.source)
          checkSpecifier(node.source.value, node.source)
      },
      ExportAllDeclaration(node) {
        if (node.source)
          checkSpecifier(node.source.value, node.source)
      },
      ImportExpression(node) {
        if (node.source?.type === 'Literal' && typeof node.source.value === 'string')
          checkSpecifier(node.source.value, node.source)
      },
    }
  },
}
