/**
 * Rule: `tuffex/no-deprecated-props`
 *
 * Flags legacy prop values on TuffEx components:
 * 1. Legacy `size` spellings (`small`, `medium`, `large`, `default`, `xlarge`, `mini`, `xsmall`, `xl`)
 *    -> canonical `TxSize` (`xs | sm | md | lg`).
 * 2. Legacy `pure`/`flat` surface mode aliases -> `solid` (canonical `refraction` / `solid` /
 *    `elevated` / `recessed` / `plain` / `mask` surface modes are all allowed).
 */

import {
  defineTemplateAndScriptVisitor,
  getJsxTagName,
  getStaticStringAttrValue,
  getVueAttrInfo,
  isTuffexComponentName,
  toPascalCase,
} from '../utils/ast.mjs'

export const LEGACY_SIZE_MAP = {
  mini: 'xs',
  xsmall: 'xs',
  small: 'sm',
  medium: 'md',
  default: 'md',
  large: 'lg',
  xlarge: 'lg',
  xl: 'lg',
}

export const LEGACY_SURFACE_MAP = {
  pure: 'solid',
  flat: 'solid',
}

const SURFACE_PROP_NAMES = new Set(['background', 'surface', 'panelBackground', 'panel-background'])

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow legacy size spellings and deprecated pure/flat surface aliases on TuffEx components.',
      recommended: true,
    },
    schema: [],
    messages: {
      deprecatedSize:
        'Legacy size="{{value}}" on <{{component}}> is deprecated; use canonical TxSize "{{replacement}}" (xs | sm | md | lg).',
      deprecatedSurfaceAlias:
        'Legacy {{prop}}="{{value}}" on <{{component}}> is deprecated; use "solid" instead.',
    },
  },

  create(context) {
    function checkProp(componentRawName, propName, valueStr, reportNode) {
      if (!componentRawName || !propName || typeof valueStr !== 'string')
        return
      if (!isTuffexComponentName(componentRawName))
        return

      const pascalComp = toPascalCase(componentRawName)
      const val = valueStr.trim()

      if (propName === 'size') {
        const replacement = LEGACY_SIZE_MAP[val]
        if (replacement) {
          context.report({
            node: reportNode,
            messageId: 'deprecatedSize',
            data: {
              value: val,
              component: pascalComp,
              replacement,
            },
          })
        }
        return
      }

      if (SURFACE_PROP_NAMES.has(propName)) {
        const replacement = LEGACY_SURFACE_MAP[val]
        if (replacement) {
          context.report({
            node: reportNode,
            messageId: 'deprecatedSurfaceAlias',
            data: {
              prop: propName,
              value: val,
              component: pascalComp,
            },
          })
        }
      }
    }

    const templateVisitor = {
      VElement(el) {
        const tagName = el.rawName || el.name
        if (!isTuffexComponentName(tagName))
          return
        for (const attr of el.startTag?.attributes || []) {
          const info = getVueAttrInfo(attr)
          if (!info)
            continue
          if (info.isDirective && info.directiveName !== 'bind')
            continue
          const val = getStaticStringAttrValue(attr.value)
          if (val !== null)
            checkProp(tagName, info.name, val, attr)
        }
      },
    }

    const scriptVisitor = {
      JSXOpeningElement(el) {
        const tagName = getJsxTagName(el)
        if (!isTuffexComponentName(tagName))
          return
        for (const attr of el.attributes || []) {
          if (attr.type !== 'JSXAttribute')
            continue
          const propName = attr.name?.name
          const val = getStaticStringAttrValue(attr.value)
          if (propName && val !== null)
            checkProp(tagName, propName, val, attr)
        }
      },
    }

    return defineTemplateAndScriptVisitor(context, templateVisitor, scriptVisitor)
  },
}
