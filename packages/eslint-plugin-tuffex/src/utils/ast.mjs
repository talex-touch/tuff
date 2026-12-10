/**
 * Shared AST helpers for ESLint 9 rules operating across Vue SFC templates
 * (`vue-eslint-parser`) and TS/TSX/JS/JSX files (`@typescript-eslint/parser` / Espree).
 */

/**
 * Registers both Vue template-body visitors (when `vue-eslint-parser` is active)
 * and standard JS/TS/JSX script visitors.
 */
export function defineTemplateAndScriptVisitor(context, templateVisitor, scriptVisitor = {}) {
  const parserServices = context.sourceCode?.parserServices ?? context.parserServices
  if (parserServices && typeof parserServices.defineTemplateBodyVisitor === 'function')
    return parserServices.defineTemplateBodyVisitor(templateVisitor, scriptVisitor)
  return scriptVisitor
}

/**
 * Normalize a Vue/JSX tag name to PascalCase for comparison.
 * e.g., `tx-card` -> `TxCard`, `TxCard` -> `TxCard`, `t-modal` -> `TModal`.
 */
export function toPascalCase(rawName) {
  if (!rawName || typeof rawName !== 'string')
    return ''
  if (!rawName.includes('-') && !rawName.includes('_'))
    return rawName[0].toUpperCase() + rawName.slice(1)
  return rawName
    .split(/[-_]+/)
    .filter(Boolean)
    .map(part => part[0].toUpperCase() + part.slice(1))
    .join('')
}

/**
 * Returns true if the tag name belongs to TuffEx (`Tx*` / `tx-*` / `Tuff*` / `tuff-*` / `TModal`).
 */
export function isTuffexComponentName(rawName) {
  const pascal = toPascalCase(rawName)
  return /^Tx[A-Z]/.test(pascal) || /^Tuff[A-Z]/.test(pascal) || pascal === 'TModal'
}

/**
 * Extract the JSX opening element tag name (e.g., `TxCard`, `Foo.Bar`).
 */
export function getJsxTagName(openingElement) {
  const nameNode = openingElement?.name
  if (!nameNode)
    return ''
  if (nameNode.type === 'JSXIdentifier')
    return nameNode.name
  if (nameNode.type === 'JSXMemberExpression')
    return `${getJsxTagName({ name: nameNode.object })}.${nameNode.property?.name ?? ''}`
  return ''
}

/**
 * Read the static attribute name of a Vue `VAttribute` (handles both `foo="..."` and `:foo="..."` / `v-bind:foo="..."`).
 * Returns `{ name, isDirective, directiveName }`.
 */
export function getVueAttrInfo(attr) {
  if (!attr || attr.type !== 'VAttribute')
    return null
  if (!attr.directive) {
    return {
      name: attr.key?.rawName || attr.key?.name || '',
      isDirective: false,
      directiveName: null,
    }
  }
  const directiveName = attr.key?.name?.name || attr.key?.name?.rawName || ''
  const arg = attr.key?.argument
  const argName = arg?.type === 'VIdentifier' ? (arg.rawName || arg.name || '') : ''
  return {
    name: argName,
    isDirective: true,
    directiveName,
  }
}

/**
 * Extract all static string literals reachable inside a Vue/JS expression node
 * (handles `Literal`, `TemplateLiteral` quasis, `ConditionalExpression`, `LogicalExpression`,
 * `ArrayExpression`, `ObjectExpression` keys when `includeObjectKeys` is true, and `CallExpression` args).
 */
export function collectExpressionStrings(node, { includeObjectKeys = false, includeObjectValues = false } = {}) {
  const results = []
  if (!node)
    return results

  const visit = (current) => {
    if (!current || typeof current !== 'object')
      return

    switch (current.type) {
      case 'Literal':
        if (typeof current.value === 'string')
          results.push({ value: current.value, node: current })
        break
      case 'VLiteral':
        if (typeof current.value === 'string')
          results.push({ value: current.value, node: current })
        break
      case 'TemplateLiteral':
        for (const quasi of current.quasis || []) {
          const val = quasi.value?.cooked ?? quasi.value?.raw ?? ''
          if (val)
            results.push({ value: val, node: quasi })
        }
        for (const expr of current.expressions || [])
          visit(expr)
        break
      case 'ConditionalExpression':
        visit(current.consequent)
        visit(current.alternate)
        break
      case 'LogicalExpression':
        visit(current.left)
        visit(current.right)
        break
      case 'BinaryExpression':
        if (current.operator === '+') {
          visit(current.left)
          visit(current.right)
        }
        break
      case 'ArrayExpression':
        for (const el of current.elements || [])
          visit(el)
        break
      case 'ObjectExpression':
        for (const prop of current.properties || []) {
          if (prop.type === 'Property') {
            if (includeObjectKeys) {
              if (prop.key?.type === 'Literal' && typeof prop.key.value === 'string')
                results.push({ value: prop.key.value, node: prop.key })
              else if (!prop.computed && prop.key?.type === 'Identifier')
                results.push({ value: prop.key.name, node: prop.key })
            }
            if (includeObjectValues)
              visit(prop.value)
          }
          else if (prop.type === 'SpreadElement') {
            visit(prop.argument)
          }
        }
        break
      case 'CallExpression':
        for (const arg of current.arguments || [])
          visit(arg)
        break
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSTypeAssertion':
      case 'ChainExpression':
        visit(current.expression)
        break
      case 'VExpressionContainer':
      case 'JSXExpressionContainer':
        visit(current.expression)
        break
      default:
        break
    }
  }

  visit(node)
  return results
}

/**
 * Extract a single static string literal value from a Vue attribute or JSX attribute value,
 * returning `null` if the attribute value is dynamic/non-literal.
 */
export function getStaticStringAttrValue(valueNode) {
  if (!valueNode)
    return null
  if (valueNode.type === 'VLiteral' || valueNode.type === 'Literal')
    return typeof valueNode.value === 'string' ? valueNode.value : null
  if (valueNode.type === 'VExpressionContainer' || valueNode.type === 'JSXExpressionContainer') {
    const expr = valueNode.expression
    if (!expr)
      return null
    if (expr.type === 'Literal' && typeof expr.value === 'string')
      return expr.value
    if (expr.type === 'TemplateLiteral' && expr.expressions.length === 0 && expr.quasis.length === 1)
      return expr.quasis[0].value?.cooked ?? expr.quasis[0].value?.raw ?? null
  }
  return null
}

/**
 * Class-builder helper function names commonly used in Vue/TSX codebases.
 */
export const CLASS_HELPER_NAMES = new Set(['cn', 'clsx', 'classNames', 'classnames', 'twMerge', 'cva'])
