/**
 * Rule: `tuffex/no-primitive-colors`
 *
 * Blocks hardcoded hex colors and raw Tailwind/UnoCSS color palettes
 * (e.g. `bg-blue-500`, `text-gray-600`, `border-slate-200`, `bg-white`, `bg-[#123456]`,
 * `style="color: #fff"`) in favor of `--tx-*` CSS tokens and `presetTuffex()` semantic utilities
 * (`bg-tx-*`, `text-tx-*`, `border-tx-*`, `ring-tx-*`).
 */

import {
  CLASS_HELPER_NAMES,
  collectExpressionStrings,
  defineTemplateAndScriptVisitor,
  getVueAttrInfo,
} from '../utils/ast.mjs'

const COLOR_PREFIXES = '(?:bg|text|border(?:-[trblxy])?|ring|outline|divide|from|via|to|fill|stroke|accent|caret|decoration|placeholder)'
const PRIMITIVE_FAMILIES = '(?:slate|gray|grey|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)'
const SHADE_SCALE = '(?:50|100|200|300|400|500|600|700|800|900|950)'

// Matches: bg-blue-500, hover:text-gray-600/80, !border-slate-200
const PRIMITIVE_PALETTE_TOKEN_RE = new RegExp(
  `^!?(?:[a-z0-9[\\]()-]+:)*${COLOR_PREFIXES}-${PRIMITIVE_FAMILIES}-${SHADE_SCALE}(?:/(?:\\d+|\\[[^\\]]+\\]))?$`,
)

// Matches: bg-white, text-black, border-white/20, hover:bg-black/10
const PRIMITIVE_BW_TOKEN_RE = new RegExp(
  `^!?(?:[a-z0-9[\\]()-]+:)*${COLOR_PREFIXES}-(?:white|black)(?:/(?:\\d+|\\[[^\\]]+\\]))?$`,
)

// Matches: bg-[#fff], text-[#3b82f6], border-[rgb(0,0,0)], ring-[hsl(210,50%,50%)]
const ARBITRARY_COLOR_TOKEN_RE = new RegExp(
  `^!?(?:[a-z0-9[\\]()-]+:)*${COLOR_PREFIXES}-\\[(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|oklch|oklab)\\([^\\]]+\\))\\](?:/\\d+)?$`,
  'i',
)

const HEX_COLOR_RE = /#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})(?![0-9a-f])/gi

const STYLE_COLOR_PROPS = new Set([
  'color',
  'background',
  'backgroundColor',
  'background-color',
  'borderColor',
  'border-color',
  'borderTopColor',
  'borderRightColor',
  'borderBottomColor',
  'borderLeftColor',
  'outlineColor',
  'outline-color',
  'fill',
  'stroke',
  'boxShadow',
  'box-shadow',
  'caretColor',
  'accentColor',
])

const COMPONENT_COLOR_PROPS = new Set([
  'color',
  'backgroundColor',
  'background-color',
  'borderColor',
  'border-color',
  'surfaceColor',
  'surface-color',
])

function stripVarFallbacks(cssText) {
  // Remove `var(--tx-..., #fallback)` segments so sanctioned CSS token fallbacks never trigger false positives.
  return cssText.replace(/var\(\s*--tx-[a-z0-9-]+\s*,[^)]+\)/gi, 'var(--tx-token)')
}

export function findPrimitiveColorUtilities(classString) {
  if (!classString || typeof classString !== 'string')
    return []
  const violations = []
  const tokens = classString.split(/\s+/).filter(Boolean)
  for (const token of tokens) {
    if (
      PRIMITIVE_PALETTE_TOKEN_RE.test(token)
      || PRIMITIVE_BW_TOKEN_RE.test(token)
      || ARBITRARY_COLOR_TOKEN_RE.test(token)
    ) {
      violations.push(token)
    }
  }
  return violations
}

export function findHardcodedHexColors(text, { allowHexInVarFallback = true } = {}) {
  if (!text || typeof text !== 'string')
    return []
  const cleaned = allowHexInVarFallback ? stripVarFallbacks(text) : text
  const matches = cleaned.match(HEX_COLOR_RE)
  return matches ? [...new Set(matches)] : []
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow hardcoded hex colors and primitive Tailwind/UnoCSS color palettes; use --tx-* tokens and presetTuffex() semantic utilities.',
      recommended: true,
    },
    schema: [
      {
        type: 'object',
        properties: {
          allowHexInVarFallback: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      primitiveUtility:
        'Primitive color utility "{{token}}" is disallowed. Use a semantic TuffEx utility from presetTuffex() (bg-tx-*, text-tx-*, border-tx-*, ring-tx-*) instead.',
      hexColor:
        'Hardcoded hex color "{{hex}}" is disallowed. Use a semantic --tx-* CSS token (e.g. var(--tx-color-primary)) or presetTuffex() utility instead.',
    },
  },

  create(context) {
    const options = context.options?.[0] ?? {}
    const allowHexInVarFallback = options.allowHexInVarFallback !== false
    const reported = new Set()

    function reportOnce(node, messageId, data, dedupToken) {
      const range = node?.range ? `${node.range[0]}:${node.range[1]}` : ''
      const key = `${messageId}:${range}:${dedupToken}`
      if (reported.has(key))
        return
      reported.add(key)
      context.report({ node, messageId, data })
    }

    function checkClassString(text, node) {
      for (const token of findPrimitiveColorUtilities(text))
        reportOnce(node, 'primitiveUtility', { token }, token)
    }

    function checkColorValueString(text, node) {
      for (const hex of findHardcodedHexColors(text, { allowHexInVarFallback }))
        reportOnce(node, 'hexColor', { hex }, hex)
    }

    function checkStyleObjectExpression(objNode) {
      if (!objNode || objNode.type !== 'ObjectExpression')
        return
      for (const prop of objNode.properties || []) {
        if (prop.type !== 'Property')
          continue
        const keyName = prop.key?.type === 'Identifier'
          ? prop.key.name
          : prop.key?.type === 'Literal'
            ? String(prop.key.value)
            : ''
        if (!STYLE_COLOR_PROPS.has(keyName))
          continue
        for (const item of collectExpressionStrings(prop.value))
          checkColorValueString(item.value, item.node)
      }
    }

    const templateVisitor = {
      VAttribute(attr) {
        const info = getVueAttrInfo(attr)
        if (!info || !attr.value)
          return

        const isClassAttr = (!info.isDirective && info.name === 'class')
          || (info.isDirective && info.directiveName === 'bind' && info.name === 'class')
        const isStyleAttr = (!info.isDirective && info.name === 'style')
          || (info.isDirective && info.directiveName === 'bind' && info.name === 'style')
        const isColorProp = COMPONENT_COLOR_PROPS.has(info.name)
          && (!info.isDirective || info.directiveName === 'bind')

        if (isClassAttr) {
          for (const item of collectExpressionStrings(attr.value, { includeObjectKeys: true }))
            checkClassString(item.value, item.node)
        }
        else if (isStyleAttr) {
          if (attr.value.type === 'VLiteral') {
            checkColorValueString(attr.value.value, attr.value)
          }
          else if (attr.value.type === 'VExpressionContainer') {
            const expr = attr.value.expression
            if (expr?.type === 'ObjectExpression') {
              checkStyleObjectExpression(expr)
            }
            else if (expr?.type === 'ArrayExpression') {
              for (const el of expr.elements || []) {
                if (el?.type === 'ObjectExpression') {
                  checkStyleObjectExpression(el)
                }
                else {
                  for (const item of collectExpressionStrings(el))
                    checkColorValueString(item.value, item.node)
                }
              }
            }
            else {
              for (const item of collectExpressionStrings(expr, { includeObjectValues: true }))
                checkColorValueString(item.value, item.node)
            }
          }
        }
        else if (isColorProp) {
          for (const item of collectExpressionStrings(attr.value))
            checkColorValueString(item.value, item.node)
        }
      },
    }

    const scriptVisitor = {
      JSXAttribute(attr) {
        const name = attr.name?.name
        if (!name || !attr.value)
          return
        if (name === 'className' || name === 'class') {
          for (const item of collectExpressionStrings(attr.value, { includeObjectKeys: true }))
            checkClassString(item.value, item.node)
        }
        else if (name === 'style') {
          if (attr.value.type === 'JSXExpressionContainer' && attr.value.expression?.type === 'ObjectExpression')
            checkStyleObjectExpression(attr.value.expression)
          else if (attr.value.type === 'Literal' && typeof attr.value.value === 'string')
            checkColorValueString(attr.value.value, attr.value)
        }
        else if (COMPONENT_COLOR_PROPS.has(name)) {
          for (const item of collectExpressionStrings(attr.value))
            checkColorValueString(item.value, item.node)
        }
      },

      CallExpression(node) {
        const calleeName = node.callee?.type === 'Identifier' ? node.callee.name : ''
        if (!CLASS_HELPER_NAMES.has(calleeName))
          return
        for (const arg of node.arguments || []) {
          for (const item of collectExpressionStrings(arg, { includeObjectKeys: true }))
            checkClassString(item.value, item.node)
        }
      },

      Property(node) {
        const keyName = !node.computed && node.key?.type === 'Identifier'
          ? node.key.name
          : node.key?.type === 'Literal'
            ? String(node.key.value)
            : ''
        if (!keyName)
          return
        if (keyName === 'class' || keyName === 'className') {
          for (const item of collectExpressionStrings(node.value, { includeObjectKeys: true }))
            checkClassString(item.value, item.node)
        }
        else if (STYLE_COLOR_PROPS.has(keyName)) {
          for (const item of collectExpressionStrings(node.value))
            checkColorValueString(item.value, item.node)
        }
      },
    }

    return defineTemplateAndScriptVisitor(context, templateVisitor, scriptVisitor)
  },
}
