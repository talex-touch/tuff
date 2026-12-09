/**
 * Rule: `tuffex/no-nested-cards`
 *
 * Flags `<TxCard>` nested inside another `<TxCard>` (at any descendant depth in Vue templates or JSX).
 * Nested elevated surfaces create border-on-border seams and ambiguous hierarchy;
 * group related content with `<TxSection>`, whitespace, or a hairline divider instead.
 */

import {
  defineTemplateAndScriptVisitor,
  getJsxTagName,
  toPascalCase,
} from '../utils/ast.mjs'

const CARD_TAGS = new Set(['TxCard', 'TuffCard'])

function isCardTag(rawName) {
  return CARD_TAGS.has(toPascalCase(rawName))
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow nesting <TxCard> inside another <TxCard>; suggest <TxSection> instead.',
      recommended: true,
    },
    schema: [],
    messages: {
      nestedCard:
        'Avoid nesting <{{tag}}> inside another <TxCard>. Use <TxSection>, whitespace, or a hairline divider to group content.',
    },
  },

  create(context) {
    let vueCardDepth = 0
    let jsxCardDepth = 0

    const templateVisitor = {
      VElement(node) {
        const rawName = node.rawName || node.name
        if (!isCardTag(rawName))
          return
        if (vueCardDepth > 0) {
          context.report({
            node: node.startTag || node,
            messageId: 'nestedCard',
            data: { tag: rawName },
          })
        }
        vueCardDepth += 1
      },
      'VElement:exit': (node) => {
        const rawName = node.rawName || node.name
        if (isCardTag(rawName))
          vueCardDepth = Math.max(0, vueCardDepth - 1)
      },
    }

    const scriptVisitor = {
      JSXElement(node) {
        const tagName = getJsxTagName(node.openingElement)
        if (!isCardTag(tagName))
          return
        if (jsxCardDepth > 0) {
          context.report({
            node: node.openingElement || node,
            messageId: 'nestedCard',
            data: { tag: tagName },
          })
        }
        jsxCardDepth += 1
      },
      'JSXElement:exit': (node) => {
        const tagName = getJsxTagName(node.openingElement)
        if (isCardTag(tagName))
          jsxCardDepth = Math.max(0, jsxCardDepth - 1)
      },
    }

    return defineTemplateAndScriptVisitor(context, templateVisitor, scriptVisitor)
  },
}
