import dgram from 'node:dgram'
import { Buffer } from 'node:buffer'

export const TUFF_COMPANION_MDNS_SERVICE = '_tuff-companion._tcp.local'
const MDNS_MULTICAST_ADDR = '224.0.0.251'
const MDNS_PORT = 5353

export interface CompanionMdnsAdvertisement {
  serviceName: string
  hostId: string
  hostName: string
  address: string
  port: number
}

export interface CompanionMdnsHandle {
  readonly serviceName: string
  readonly active: boolean
  announce(): void
  stop(): Promise<void>
}

function encodeDnsName(name: string): Buffer {
  const labels = name.replace(/\.$/, '').split('.').filter(Boolean)
  const parts: Buffer[] = []
  for (const label of labels) {
    const buf = Buffer.from(label, 'utf8')
    parts.push(Buffer.from([Math.min(63, buf.length)]), buf.subarray(0, 63))
  }
  parts.push(Buffer.from([0]))
  return Buffer.concat(parts)
}

function encodeTxtRecord(entries: Record<string, string>): Buffer {
  const parts: Buffer[] = []
  for (const [k, v] of Object.entries(entries)) {
    const entry = Buffer.from(`${k}=${v}`, 'utf8')
    parts.push(Buffer.from([Math.min(255, entry.length)]), entry.subarray(0, 255))
  }
  return Buffer.concat(parts)
}

function encodeDnsRecord(name: string, type: number, ttlSec: number, rdata: Buffer): Buffer {
  const nameBuf = encodeDnsName(name)
  const meta = Buffer.alloc(10)
  meta.writeUInt16BE(type, 0)
  meta.writeUInt16BE(0x8001, 2) // Class IN + cache-flush bit
  meta.writeUInt32BE(ttlSec, 4)
  meta.writeUInt16BE(rdata.length, 8)
  return Buffer.concat([nameBuf, meta, rdata])
}

/**
 * Builds a standards-compliant mDNS unsolicited announcement packet advertising
 * `_tuff-companion._tcp.local` PTR + SRV + TXT records so iOS/Android companions can
 * re-discover a paired desktop host when DHCP assigns a new LAN IP (L075).
 */
export function buildCompanionMdnsPacket(info: CompanionMdnsAdvertisement, ttlSec = 120): Buffer {
  const safeInstance =
    info.hostName
      .replace(/[^A-Za-z0-9-_ ]/g, '')
      .trim()
      .slice(0, 48) || 'TuffDesktop'
  const instanceFqdn = `${safeInstance}.${TUFF_COMPANION_MDNS_SERVICE}`
  const targetHost = `${safeInstance.replace(/\s+/g, '-').toLowerCase()}.local`

  const header = Buffer.alloc(12)
  header.writeUInt16BE(0, 0) // Transaction ID
  header.writeUInt16BE(0x8400, 2) // Standard response, authoritative
  header.writeUInt16BE(0, 4) // QDCOUNT
  header.writeUInt16BE(3, 6) // ANCOUNT (PTR + SRV + TXT)
  header.writeUInt16BE(0, 8)
  header.writeUInt16BE(0, 10)

  const ptrData = encodeDnsName(instanceFqdn)
  const srvTarget = encodeDnsName(targetHost)
  const srvHead = Buffer.alloc(6)
  srvHead.writeUInt16BE(0, 0) // priority
  srvHead.writeUInt16BE(0, 2) // weight
  srvHead.writeUInt16BE(info.port, 4)
  const srvData = Buffer.concat([srvHead, srvTarget])

  const txtData = encodeTxtRecord({
    v: '1',
    hostId: info.hostId.slice(0, 64),
    addr: info.address,
    port: String(info.port),
    path: '/companion'
  })

  return Buffer.concat([
    header,
    encodeDnsRecord(TUFF_COMPANION_MDNS_SERVICE, 12, ttlSec, ptrData),
    encodeDnsRecord(instanceFqdn, 33, ttlSec, srvData),
    encodeDnsRecord(instanceFqdn, 16, ttlSec, txtData)
  ])
}

export function startCompanionMdnsAdvertiser(
  info: CompanionMdnsAdvertisement,
  options: { bindSocket?: boolean } = {}
): CompanionMdnsHandle {
  const serviceName = `${info.hostName.replace(/[^A-Za-z0-9-_ ]/g, '').trim() || 'TuffDesktop'}.${TUFF_COMPANION_MDNS_SERVICE}`
  if (options.bindSocket === false) {
    return {
      serviceName,
      active: false,
      announce() {},
      async stop() {}
    }
  }

  let socket: dgram.Socket | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let active = false

  const sendPacket = (ttlSec: number): void => {
    if (!socket) return
    try {
      const packet = buildCompanionMdnsPacket(info, ttlSec)
      socket.send(packet, MDNS_PORT, MDNS_MULTICAST_ADDR)
    } catch {
      // Best-effort LAN discovery; failure never blocks companion WebSocket operation.
    }
  }

  try {
    socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    socket.on('error', () => {
      active = false
    })
    socket.bind(0, () => {
      if (!socket) return
      active = true
      socket.unref()
      sendPacket(120)
    })
    timer = setInterval(() => sendPacket(120), 45_000)
    timer.unref?.()
  } catch {
    socket = null
    active = false
  }

  return {
    serviceName,
    get active() {
      return active
    },
    announce() {
      sendPacket(120)
    },
    async stop() {
      if (timer) {
        clearInterval(timer)
        timer = null
      }
      if (socket) {
        const wasActive = active
        if (wasActive) {
          sendPacket(0) // Goodbye packet (TTL=0)
        }
        const closing = socket
        socket = null
        active = false
        await new Promise<void>((resolve) => {
          let settled = false
          const finish = (): void => {
            if (settled) return
            settled = true
            clearTimeout(fallbackTimer)
            resolve()
          }
          const fallbackTimer = setTimeout(finish, 200)
          fallbackTimer.unref?.()
          try {
            closing.close(finish)
          } catch {
            finish()
          }
        })
      }
    }
  }
}
