import process from 'node:process'
import { executeSuiteCli } from '../shared/runner'
import { CLI_HANDOFF_CONTINUITY_SUITE } from './grader'

async function main(): Promise<void> {
  const result = await executeSuiteCli(CLI_HANDOFF_CONTINUITY_SUITE, process.argv.slice(2))
  process.exitCode = result.exitCode
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
