import type {
  HandlerContext,
  ITuffTransportMain,
  TuffEvent
} from '@talex-touch/utils/transport/main'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StorageList } from '@talex-touch/utils'
import { StorageEvents } from '@talex-touch/utils/transport/events'
import * as mainTransport from '@talex-touch/utils/transport/main'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { databaseModule } from '../../database'
import { StorageModule } from '../../storage'
import {
  LAUNCHER_WIDGETS_LOCAL_STORAGE_KEY,
  LocalWidgetConfigStore
} from './local-widget-config-store'

type Handler = (payload: unknown, context: HandlerContext) => unknown

class GenericStorageTransport {
  private readonly handlers = new Map<object, Handler>()

  on: ITuffTransportMain['on'] = (event, handler) => {
    this.handlers.set(event, handler as Handler)
    return () => {
      this.handlers.delete(event)
    }
  }

  onStream: ITuffTransportMain['onStream'] = () => () => {}

  async dispatch<Request, Response>(
    event: TuffEvent<Request, Response>,
    payload: Request,
    context: HandlerContext
  ): Promise<Response> {
    const handler = this.handlers.get(event)
    if (!handler) throw new Error('unregistered storage event')
    return (await handler(payload, context)) as Response
  }
}

let storage: StorageModule | undefined
let directory: string | undefined

afterEach(async () => {
  try {
    await storage?.onDestroy()
  } finally {
    storage = undefined
    const cleanupDirectory = directory
    directory = undefined
    vi.restoreAllMocks()
    vi.useRealTimers()
    if (cleanupDirectory) {
      await rm(cleanupDirectory, { recursive: true, force: true })
    }
  }
})

describe('LocalWidgetConfigStore', () => {
  it('reads defaults when storage is unready or malformed and supports isolated partial patches', async () => {
    let ready = false
    let stored: unknown = { weather: 'corrupt', flight: 123 }

    const store = new LocalWidgetConfigStore({
      isReady: () => ready,
      readRaw: () => stored,
      writeDurable: async (next) => {
        stored = next
        return true
      }
    })

    // Unready storage returns empty defaults and refuses writes fail-closed
    expect(store.read()).toEqual({ weather: null, flight: null })
    const unreadyWrite = await store.applyPatch({ flight: { flightNumber: 'BA282' } })
    expect(unreadyWrite.ok).toBe(false)
    expect(unreadyWrite.code).toBe('STORAGE_UNAVAILABLE')

    // Ready storage normalizes corrupt data safely to null
    ready = true
    expect(store.read()).toEqual({ weather: null, flight: null })

    // Set weather location
    const weatherRes = await store.applyPatch({
      weather: {
        city: 'Tokyo',
        country: 'Japan',
        latitude: 35.6762,
        longitude: 139.6503,
        timeZone: 'Asia/Tokyo'
      }
    })
    expect(weatherRes.ok).toBe(true)
    expect(weatherRes.config).toEqual({
      weather: {
        city: 'Tokyo',
        country: 'Japan',
        latitude: 35.6762,
        longitude: 139.6503,
        timeZone: 'Asia/Tokyo'
      },
      flight: null
    })

    // Set flight preserves weather and normalizes IATA designator
    const flightRes = await store.applyPatch({
      flight: { flightNumber: 'ba 282', feedUrl: 'https://flights.example.com/v1/status' }
    })
    expect(flightRes.ok).toBe(true)
    expect(flightRes.config.weather?.city).toBe('Tokyo')
    expect(flightRes.config.flight).toEqual({
      flightNumber: 'BA282',
      feedUrl: 'https://flights.example.com/v1/status'
    })

    // Clear weather preserves flight
    const clearWeather = await store.applyPatch({ weather: null })
    expect(clearWeather.ok).toBe(true)
    expect(clearWeather.config.weather).toBeNull()
    expect(clearWeather.config.flight?.flightNumber).toBe('BA282')

    // Clear flight
    const clearFlight = await store.applyPatch({ flight: null })
    expect(clearFlight.ok).toBe(true)
    expect(clearFlight.config).toEqual({ weather: null, flight: null })
  })

  it('rejects invalid weather coordinates, invalid flight numbers, and non-HTTPS feed URLs without mutating saved state', async () => {
    let stored: unknown = {
      weather: { city: 'London', latitude: 51.5072, longitude: -0.1276, timeZone: 'Europe/London' },
      flight: { flightNumber: 'UA934' }
    }
    const writeDurable = vi.fn(async (next) => {
      stored = next
      return true
    })

    const store = new LocalWidgetConfigStore({
      isReady: () => true,
      readRaw: () => stored,
      writeDurable
    })

    const badWeather = await store.applyPatch({
      weather: { city: 'Nowhere', latitude: 95, longitude: 0 }
    })
    expect(badWeather.ok).toBe(false)
    expect(badWeather.code).toBe('INVALID_WEATHER_LOCATION')
    expect(badWeather.config.weather?.city).toBe('London')

    const badFlight = await store.applyPatch({
      flight: { flightNumber: 'INVALID!!!' }
    })
    expect(badFlight.ok).toBe(false)
    expect(badFlight.code).toBe('INVALID_FLIGHT_NUMBER')
    expect(badFlight.config.flight?.flightNumber).toBe('UA934')

    const badFeed = await store.applyPatch({
      flight: { flightNumber: 'BA282', feedUrl: 'http://insecure.example.com/feed' }
    })
    expect(badFeed.ok).toBe(false)
    expect(badFeed.code).toBe('INVALID_FLIGHT_FEED_URL')
    expect(badFeed.config.flight?.flightNumber).toBe('UA934')

    expect(writeDurable).not.toHaveBeenCalled()
  })

  it('keeps launcher-widgets-local strictly out of StorageList / cloud sync allowlist', () => {
    const storageListValues = Object.values(StorageList) as string[]
    expect(storageListValues).not.toContain(LAUNCHER_WIDGETS_LOCAL_STORAGE_KEY)
  })

  it('redacts launcher-widgets-local on generic storage reads and rejects generic mutations', async () => {
    vi.useFakeTimers()
    const transport = new GenericStorageTransport()
    vi.spyOn(mainTransport, 'getTuffTransportMain').mockReturnValue(
      transport as unknown as ITuffTransportMain
    )
    vi.spyOn(databaseModule, 'getClient').mockReturnValue(null)
    directory = await mkdtemp(join(tmpdir(), 'launcher-widgets-local-boundary-'))

    const privateLocalConfig = {
      weather: {
        city: 'San Francisco',
        country: 'United States',
        latitude: 37.7749,
        longitude: -122.4194,
        timeZone: 'America/Los_Angeles'
      },
      flight: {
        flightNumber: 'BA282',
        feedUrl: 'https://flights.example.com/status'
      }
    }
    const localFile = join(directory, LAUNCHER_WIDGETS_LOCAL_STORAGE_KEY)
    await writeFile(localFile, JSON.stringify(privateLocalConfig), 'utf8')

    storage = new StorageModule()
    await storage.init({
      app: { channel: {} },
      file: { create: true, dirName: 'config', dirPath: directory }
    } as unknown as Parameters<StorageModule['init']>[0])

    const context = { sender: { id: 303 }, eventName: 'generic-storage' } as HandlerContext
    const request = { key: LAUNCHER_WIDGETS_LOCAL_STORAGE_KEY }

    // Main-owned storage retains exact config, while generic renderer storage reads return empty {}
    expect(storage.getConfig(LAUNCHER_WIDGETS_LOCAL_STORAGE_KEY)).toEqual(privateLocalConfig)
    expect(await transport.dispatch(StorageEvents.app.get, request, context)).toEqual({})
    const versioned = await transport.dispatch(StorageEvents.app.getVersioned, request, context)
    expect(versioned?.data).toEqual({})

    // Generic renderer storage mutations fail closed without altering durable local state
    const forged = { weather: null, flight: { flightNumber: 'XX999' } }
    await expect(
      transport.dispatch(StorageEvents.app.set, { ...request, value: forged }, context)
    ).rejects.toThrow('LAUNCHER_WIDGETS_HOST_ONLY')
    await expect(
      transport.dispatch(
        StorageEvents.app.save,
        { ...request, value: forged, persist: true },
        context
      )
    ).rejects.toThrow('LAUNCHER_WIDGETS_HOST_ONLY')
    await expect(transport.dispatch(StorageEvents.app.delete, request, context)).rejects.toThrow(
      'LAUNCHER_WIDGETS_HOST_ONLY'
    )

    expect(storage.getConfig(LAUNCHER_WIDGETS_LOCAL_STORAGE_KEY)).toEqual(privateLocalConfig)
    await storage.persistConfigNow(LAUNCHER_WIDGETS_LOCAL_STORAGE_KEY)
    expect(JSON.parse(await readFile(localFile, 'utf8'))).toEqual(privateLocalConfig)
  })
})
