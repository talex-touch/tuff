/**
 * Rule: `tuffex/no-dark-variant`
 *
 * Blocks redundant `dark:` utility prefixes (e.g. `dark:bg-slate-900`, `hover:dark:text-white`).
 * TuffEx semantic `--tx-*` tokens and `presetTuffex()` utilities automatically adapt across
 * light, dark, and high-contrast themes without manual `dark:` overrides.
 */

import {
  CLASS_HELPER_NAMES,
  collectExpressionStrings,
  defineTemplateAndScriptVisitor,
  getVueAttrInfo,
} from '../utils/ast.mjs'

const DARK_VARIANT_TOKEN_RE = /^!?(?:[a-z0-9[\]()-]+:)*dark:/

export function findDarkVariantTokens(classString) {
  if (!classString || typeof classString !== 'string')
    return []
  return classString
    .split(/\s+/)
    .filter(Boolean)
    .filter(token => DARK_VARIANT_TOKEN_RE.test(token))
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow redundant dark: utility prefixes; rely on semantic --tx-* tokens and presetTuffex() utilities.',
      recommended: true,
    },
    schema: [],
    messages: {
      noDarkVariant:
        'Avoid "{{token}}" — TuffEx semantic utilities (bg-tx-*, text-tx-*, border-tx-*, ring-tx-*) adapt automatically to dark and high-contrast themes.',
    },
  },

  create(context) {
    const reported = new Set()

    function inspectClassText(text, node) {
      const range = node?.range ? `${node.range[0]}:${node.range[1]}` : ''
      for (const token of findDarkVariantTokens(text)) {
        const key = `${range}:${token}`
        if (reported.has(key))
          continue
        reported.add(key)
        context.report({
          node,
          messageId: 'noDarkVariant',
          data: { token },
        })
      }
    }

    const templateVisitor = {
      VAttribute(attr) {
        const info = getVueAttrInfo(attr)
        if (!info || !attr.value)
          return
        const isClassAttr = (!info.isDirective && info.name === 'class')
          || (info.isDirective && info.directiveName === 'bind' && info.name === 'class')
        if (!isClassAttr)
          return
        for (const item of collectExpressionStrings(attr.value, { includeObjectKeys: true }))
          inspectClassText(item.value, item.node)
      },
    }

    const scriptVisitor = {
      JSXAttribute(attr) {
        const name = attr.name?.name
        if ((name !== 'className' && name !== 'class') || !attr.value)
          return
        for (const item of collectExpressionStrings(attr.value, { includeObjectKeys: true }))
          inspectClassText(item.value, item.node)
      },

      CallExpression(node) {
        const calleeName = node.callee?.type === 'Identifier' ? node.callee.name : ''
        if (!CLASS_HELPER_NAMES.has(calleeName))
          return
        for (const arg of node.arguments || []) {
          for (const item of collectExpressionStrings(arg, { includeObjectKeys: true }))
            inspectClassText(item.value, item.node)
        }
      },

      Property(node) {
        const keyName = !node.computed && node.key?.type === 'Identifier'
          ? node.key.name
          : node.key?.type === 'Literal'
            ? String(node.key.value)
            : ''
        if (keyName !== 'class' && keyName !== 'className')
          return
        for (const item of collectExpressionStrings(node.value, { includeObjectKeys: true }))
          inspectClassText(item.value, item.node)
      },
    }

    return defineTemplateAndScriptVisitor(context, templateVisitor, scriptVisitor)
  },
}
