import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const currentDir = dirname(fileURLToPath(import.meta.url))
const pkgRoot = resolve(currentDir, '..')
const distDir = join(pkgRoot, 'dist')

mkdirSync(distDir, { recursive: true })
copyFileSync(join(pkgRoot, 'src/style.css'), join(distDir, 'style.css'))
