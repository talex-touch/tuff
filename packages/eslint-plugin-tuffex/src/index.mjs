/**
 * @talex-touch/eslint-plugin-tuffex
 *
 * ESLint 9 flat-config plugin enforcing TuffEx v2 consumer guardrails across
 * `.vue` templates and `.ts`/`.tsx`/`.js`/`.jsx` files.
 */

import noCrossLayerImports from './rules/no-cross-layer-imports.mjs'
import noDarkVariant from './rules/no-dark-variant.mjs'
import noDeprecatedComponents from './rules/no-deprecated-components.mjs'
import noDeprecatedProps from './rules/no-deprecated-props.mjs'
import noNestedCards from './rules/no-nested-cards.mjs'
import noPrimitiveColors from './rules/no-primitive-colors.mjs'

export const rules = {
  'no-primitive-colors': noPrimitiveColors,
  'no-dark-variant': noDarkVariant,
  'no-deprecated-components': noDeprecatedComponents,
  'no-deprecated-props': noDeprecatedProps,
  'no-nested-cards': noNestedCards,
  'no-cross-layer-imports': noCrossLayerImports,
}

const plugin = {
  meta: {
    name: '@talex-touch/eslint-plugin-tuffex',
    version: '0.1.0',
  },
  rules,
  configs: {},
}

export const configs = {
  recommended: {
    name: 'tuffex/recommended',
    plugins: {
      tuffex: plugin,
    },
    rules: {
      'tuffex/no-primitive-colors': 'error',
      'tuffex/no-dark-variant': 'error',
      'tuffex/no-deprecated-components': 'warn',
      'tuffex/no-deprecated-props': 'warn',
      'tuffex/no-nested-cards': 'error',
      'tuffex/no-cross-layer-imports': 'error',
    },
  },
  strict: {
    name: 'tuffex/strict',
    plugins: {
      tuffex: plugin,
    },
    rules: {
      'tuffex/no-primitive-colors': 'error',
      'tuffex/no-dark-variant': 'error',
      'tuffex/no-deprecated-components': 'error',
      'tuffex/no-deprecated-props': 'error',
      'tuffex/no-nested-cards': 'error',
      'tuffex/no-cross-layer-imports': 'error',
    },
  },
}

plugin.configs = configs

export default plugin
