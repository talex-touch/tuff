import type { ESLint, Linter, Rule } from 'eslint'

export interface TuffexPlugin extends ESLint.Plugin {
  meta: {
    name: string
    version: string
  }
  rules: {
    'no-primitive-colors': Rule.RuleModule
    'no-dark-variant': Rule.RuleModule
    'no-deprecated-components': Rule.RuleModule
    'no-deprecated-props': Rule.RuleModule
    'no-nested-cards': Rule.RuleModule
    'no-cross-layer-imports': Rule.RuleModule
  }
  configs: {
    recommended: Linter.Config
    strict: Linter.Config
  }
}

declare const plugin: TuffexPlugin
export default plugin
export declare const rules: TuffexPlugin['rules']
export declare const configs: TuffexPlugin['configs']
