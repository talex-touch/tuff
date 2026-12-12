import process from 'node:process'
import { fileURLToPath } from 'node:url'
// `nuxt/kit`, not `@nuxt/kit`: the latter is only a transitive dependency here,
// so its types do not resolve without adding a direct dependency.
import { addComponent, defineNuxtModule } from 'nuxt/kit'
import { registerTuffexNuxtComponents } from '../../../packages/tuffex/packages/script/nuxt-components-module.mjs'
import { isTuffexSourceRequested } from '../build/tuffex-dev-mode'

const WORKSPACE_ROOT = fileURLToPath(new URL('../../..', import.meta.url))

export default defineNuxtModule({
  meta: { name: 'tuffex-components' },
  setup(_options, nuxt) {
    const useTuffexSource = isTuffexSourceRequested(
      nuxt.options.dev === true && process.env.NODE_ENV !== 'test',
      process.env,
    )

    registerTuffexNuxtComponents({
      packages: ['tuffex', 'tuffex-fx', 'tuffex-charts'],
      workspaceRoot: WORKSPACE_ROOT,
      useTuffexSource,
      addComponent,
    })
  },
})
