import { createRequire } from 'node:module'
import tsParser from '@typescript-eslint/parser'
import { ESLint, Linter } from 'eslint'
import tuffexPlugin from '../src/index.mjs'

const require = createRequire(import.meta.url)

function loadVueParser() {
  try {
    return require('vue-eslint-parser')
  }
  catch {
    const antfuReq = createRequire(require.resolve('@antfu/eslint-config'))
    return antfuReq('vue-eslint-parser')
  }
}

export const vueParser = loadVueParser()

export function lintVue(
  code: string,
  ruleName: keyof typeof tuffexPlugin.rules,
  options: unknown[] = [],
  filename = 'src/Example.vue',
) {
  const linter = new Linter({ configType: 'flat' })
  return linter.verify(
    code,
    [
      {
        files: ['**/*.vue'],
        languageOptions: {
          parser: vueParser,
          parserOptions: {
            parser: tsParser,
            ecmaVersion: 'latest',
            sourceType: 'module',
            extraFileExtensions: ['.vue'],
          },
        },
        plugins: {
          tuffex: tuffexPlugin,
        },
        rules: {
          [`tuffex/${ruleName}`]: ['error', ...options],
        },
      },
    ],
    filename,
  )
}

export function lintTsx(
  code: string,
  ruleName: keyof typeof tuffexPlugin.rules,
  options: unknown[] = [],
  filename = 'src/Example.tsx',
) {
  const linter = new Linter({ configType: 'flat' })
  return linter.verify(
    code,
    [
      {
        files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
        languageOptions: {
          parser: tsParser,
          parserOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            ecmaFeatures: { jsx: true },
          },
        },
        plugins: {
          tuffex: tuffexPlugin,
        },
        rules: {
          [`tuffex/${ruleName}`]: ['error', ...options],
        },
      },
    ],
    filename,
  )
}

export function createStrictEslint(cwd?: string) {
  return new ESLint({
    cwd,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['**/*.vue'],
        languageOptions: {
          parser: vueParser,
          parserOptions: {
            parser: tsParser,
            ecmaVersion: 'latest',
            sourceType: 'module',
            extraFileExtensions: ['.vue'],
          },
        },
        ...tuffexPlugin.configs.strict,
      },
      {
        files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
        languageOptions: {
          parser: tsParser,
          parserOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            ecmaFeatures: { jsx: true },
          },
        },
        ...tuffexPlugin.configs.strict,
      },
    ],
  })
}
