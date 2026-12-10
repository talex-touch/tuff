/**
 * Rule: `tuffex/no-deprecated-components`
 *
 * Reads `component-registry.json` (via `loadDeprecatedComponents`) and flags deprecated
 * overlapping TuffEx components (e.g. `TxBlowDialog`, `TxBottomDialog`, `TxPopperDialog`,
 * `TxFlatSelect`, `TxFlatDropdown`, `TxBlankSlate`, `TxNoData`, etc.) in Vue templates,
 * JSX, and `@talex-touch/tuffex*` imports with the exact canonical replacement.
 */

import {
  defineTemplateAndScriptVisitor,
  getJsxTagName,
  toPascalCase,
} from '../utils/ast.mjs'
import { loadDeprecatedComponents } from '../utils/registry.mjs'

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow deprecated overlapping TuffEx components and suggest their canonical replacement.',
      recommended: true,
    },
    schema: [
      {
        type: 'object',
        properties: {
          registryPath: { type: 'string' },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      deprecatedComponent:
        'Component "{{name}}" is deprecated; use "{{replacement}}" instead.{{reasonSuffix}}',
    },
  },

  create(context) {
    const options = context.options?.[0] ?? {}
    const deprecatedMap = loadDeprecatedComponents(options.registryPath)

    // Case-insensitive lookup normalized to PascalCase
    const lookup = new Map()
    for (const [name, info] of Object.entries(deprecatedMap))
      lookup.set(name.toLowerCase(), { canonicalName: name, ...info })

    function findDeprecation(rawName) {
      if (!rawName)
        return null
      const pascal = toPascalCase(rawName)
      return lookup.get(pascal.toLowerCase()) || null
    }

    function reportDeprecated(node, rawName, info) {
      context.report({
        node,
        messageId: 'deprecatedComponent',
        data: {
          name: rawName,
          replacement: info.replacement,
          reasonSuffix: info.reason ? ` (${info.reason})` : '',
        },
      })
    }

    const templateVisitor = {
      VElement(node) {
        const rawName = node.rawName || node.name
        const info = findDeprecation(rawName)
        if (info)
          reportDeprecated(node.startTag || node, rawName, info)
      },
    }

    const scriptVisitor = {
      ImportDeclaration(node) {
        const source = node.source?.value
        if (typeof source !== 'string' || !source.startsWith('@talex-touch/tuffex'))
          return
        for (const spec of node.specifiers || []) {
          if (spec.type !== 'ImportSpecifier')
            continue
          const importedName = spec.imported?.name || spec.imported?.value
          const info = findDeprecation(importedName)
          if (info)
            reportDeprecated(spec, importedName, info)
        }
      },

      JSXOpeningElement(node) {
        const tagName = getJsxTagName(node)
        const info = findDeprecation(tagName)
        if (info)
          reportDeprecated(node.name || node, tagName, info)
      },
    }

    return defineTemplateAndScriptVisitor(context, templateVisitor, scriptVisitor)
  },
}
