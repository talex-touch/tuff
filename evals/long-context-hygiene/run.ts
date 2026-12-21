import process from 'node:process'
import { executeSuiteCli } from '../shared/runner'
import { LONG_CONTEXT_HYGIENE_SUITE } from './grader'

async function main(): Promise<void> {
  const result = await executeSuiteCli(LONG_CONTEXT_HYGIENE_SUITE, process.argv.slice(2))
  process.exitCode = result.exitCode
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
