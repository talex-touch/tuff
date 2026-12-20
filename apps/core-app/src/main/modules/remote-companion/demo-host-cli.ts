import { createDemoHostServer } from './demo-host-server'

function readNumericArg(argv: string[], flag: string, fallback: number): number {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token) continue
    if (token.startsWith(`${flag}=`)) {
      const parsed = Number(token.slice(flag.length + 1))
      if (Number.isInteger(parsed) && parsed >= 0) return parsed
    } else if (token === flag && argv[i + 1]) {
      const parsed = Number(argv[i + 1])
      if (Number.isInteger(parsed) && parsed >= 0) return parsed
    }
  }
  return fallback
}

function readStringArg(argv: string[], flag: string, fallback: string): string {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token) continue
    if (token.startsWith(`${flag}=`)) {
      const value = token.slice(flag.length + 1).trim()
      if (value) return value
    } else if (token === flag && argv[i + 1]) {
      const value = argv[i + 1]!.trim()
      if (value) return value
    }
  }
  return fallback
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const port = readNumericArg(argv, '--port', 43129)
  const streamChunkDelayMs = readNumericArg(argv, '--chunk-delay', 115)
  const bindAddress = readStringArg(argv, '--host', '127.0.0.1')

  const host = await createDemoHostServer({
    port,
    bindAddress,
    advertisedHost: bindAddress === '0.0.0.0' ? '127.0.0.1' : bindAddress,
    streamChunkDelayMs
  })

  const ready = {
    url: host.server.url,
    healthUrl: host.server.healthUrl,
    pairingUri: host.pairingUri,
    pairingCode: host.pairing.pairingCode,
    roomId: host.pairing.roomId,
    keyFingerprint: host.keyFingerprint
  }
  process.stdout.write(`${JSON.stringify(ready)}\n`)

  const shutdown = (): void => {
    void host.server.close().finally(() => process.exit(0))
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

void main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`
  )
  process.exit(1)
})
