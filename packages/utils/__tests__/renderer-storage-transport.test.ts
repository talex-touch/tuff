import { afterEach, describe, expect, it, vi } from "vitest";
import { reactive, ref } from "vue";
import { initializeRendererStorage } from "../renderer/storage/bootstrap";
import {
  initStorageChannel,
  TouchStorage,
} from "../renderer/storage/base-storage";
import {
  getSubscriptionManager,
  initStorageSubscription,
  subscribeStorage,
} from "../renderer/storage/storage-subscription";
import { StorageEvents } from "../transport/events";

function createTransportMock(seed: Record<string, unknown> = {}) {
  return {
    send: vi.fn(async (_event: unknown, payload?: { key?: string }) => {
      if (payload?.key) {
        return seed[payload.key] ?? null;
      }
      return null;
    }),
    stream: vi.fn(async () => ({
      cancel: vi.fn(),
      cancelled: false,
      streamId: "storage-stream",
    })),
    on: vi.fn(() => vi.fn()),
    flush: vi.fn(async () => undefined),
    destroy: vi.fn(),
  };
}

function createLegacyChannelMock(seed: Record<string, unknown> = {}) {
  const cleanup = vi.fn();

  return {
    cleanup,
    channel: {
      send: vi.fn(async (_event: string, key?: string) => {
        if (key) {
          return seed[key] ?? null;
        }
        return null;
      }),
      regChannel: vi.fn(() => cleanup),
      unRegChannel: vi.fn(() => true),
    },
  };
}

describe("renderer storage transport bootstrap", () => {
  afterEach(() => {
    getSubscriptionManager().dispose();
    vi.restoreAllMocks();
  });

  it("subscribes and reads through StorageEvents app transport by default", async () => {
    const transport = createTransportMock({
      "app-setting.ini": { dev: { advancedSettings: true } },
    });
    const callback = vi.fn();

    initializeRendererStorage(transport as any);
    subscribeStorage("app-setting.ini", callback);
    await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1));

    expect(transport.stream).toHaveBeenCalledWith(
      StorageEvents.app.updated,
      undefined,
      expect.objectContaining({ onData: expect.any(Function) }),
    );
    expect(transport.send).toHaveBeenCalledWith(StorageEvents.app.get, {
      key: "app-setting.ini",
    });
    expect(callback).toHaveBeenCalledWith({ dev: { advancedSettings: true } });
  });

  it("does not expose retired raw storage update namespace", () => {
    const retiredNamespace = ["leg", "acy"].join("");
    expect(retiredNamespace in StorageEvents).toBe(false);
  });

  it("ignores compat storage subscription channels and uses transport", async () => {
    const compat = createLegacyChannelMock({
      "app-setting.ini": { source: "compat" },
    });
    const transport = createTransportMock({
      "app-setting.ini": { source: "transport" },
    });
    const callback = vi.fn();

    initStorageSubscription(compat.channel as any);
    initStorageSubscription(undefined, transport as any);
    subscribeStorage("app-setting.ini", callback);
    await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1));

    expect(compat.channel.regChannel).not.toHaveBeenCalled();
    expect(transport.stream).toHaveBeenCalledWith(
      StorageEvents.app.updated,
      undefined,
      expect.objectContaining({ onData: expect.any(Function) }),
    );
    expect(transport.send).toHaveBeenCalledWith(StorageEvents.app.get, {
      key: "app-setting.ini",
    });
    expect(compat.channel.send).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledWith({ source: "transport" });
  });

  it("keeps TouchStorage reads and saves on transport when a compat channel is present", async () => {
    const compat = createLegacyChannelMock({
      "hard-cut.ini": { source: "compat" },
    });
    const transport = createTransportMock({
      "hard-cut.ini": { data: { source: "transport" }, version: 7 },
    });
    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          return { success: true, version: 8 };
        }
        if (payload?.key) {
          return { data: { source: "transport" }, version: 7 };
        }
        return null;
      },
    );

    initStorageChannel(compat.channel as any);
    initializeRendererStorage(transport as any, {
      legacyChannel: compat.channel as any,
    });
    const storage = new TouchStorage("hard-cut.ini", { source: "initial" });

    await storage.whenHydrated();
    await storage.saveToRemote({ force: true });

    expect(storage.data.source).toBe("transport");
    expect(transport.send).toHaveBeenCalledWith(
      StorageEvents.app.getVersioned,
      {
        key: "hard-cut.ini",
      },
    );
    expect(transport.send).toHaveBeenCalledWith(
      StorageEvents.app.save,
      expect.objectContaining({ key: "hard-cut.ini" }),
    );
    expect(compat.channel.send).not.toHaveBeenCalled();
  });

  it("sends a plain cloneable payload when storage contains nested Vue refs", async () => {
    const transport = createTransportMock({
      "plain-save.ini": { data: {}, version: 1 },
    });
    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          return { success: true, version: 2 };
        }
        if (payload?.key) {
          return { data: {}, version: 1 };
        }
        return null;
      },
    );

    initializeRendererStorage(transport as any);
    const storage = new TouchStorage("plain-save.ini", {
      nested: reactive({
        models: [ref("gpt-4.1"), reactive({ id: "claude-sonnet-4" })],
      }),
    });

    await storage.whenHydrated();
    storage.data.nested = reactive({
      models: [ref("gpt-5"), reactive({ id: "gemini-2.5-pro" })],
    });
    await storage.saveToRemote({ force: true });

    expect(transport.send).toHaveBeenCalledWith(
      StorageEvents.app.save,
      expect.objectContaining({
        value: {
          nested: {
            models: ["gpt-5", { id: "gemini-2.5-pro" }],
          },
        },
      }),
    );
  });

  it.each([
    { caseName: "matching defaults", initialMode: "off" },
    { caseName: "replaced defaults", initialMode: "initial" },
  ])(
    "auto-saves the first local edit after hydration ($caseName)",
    async ({ caseName, initialMode }) => {
      const storageKey = `first-auto-save-${caseName.replace(" ", "-")}.ini`;
      const transport = createTransportMock();
      let saveCalls = 0;

      transport.send.mockImplementation(
        async (event: unknown, payload?: { key?: string }) => {
          if (event === StorageEvents.app.save) {
            saveCalls++;
            return { success: true, version: 2 };
          }
          if (
            event === StorageEvents.app.getVersioned &&
            payload?.key === storageKey
          ) {
            return { data: { mode: "off" }, version: 1 };
          }
          return null;
        },
      );

      initializeRendererStorage(transport as any);
      const storage = new TouchStorage(storageKey, {
        mode: initialMode,
      }).setAutoSave(true);

      await storage.whenHydrated();
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(saveCalls).toBe(0);

      storage.data.mode = "review";

      await vi.waitFor(() => expect(saveCalls).toBe(1), { timeout: 1500 });
      expect(transport.send).toHaveBeenLastCalledWith(StorageEvents.app.save, {
        key: storageKey,
        value: { mode: "review" },
        clear: false,
        version: 1,
      });
    },
  );

  it("preserves edits made while a save is in flight across a newer remote snapshot", async () => {
    const transport = createTransportMock();
    let getVersionedCalls = 0;
    let saveCalls = 0;
    let resolveFirstSave:
      | ((result: { success: boolean; version: number }) => void)
      | undefined;
    const firstSaveResult = new Promise<{
      success: boolean;
      version: number;
    }>((resolve) => {
      resolveFirstSave = resolve;
    });

    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          saveCalls++;
          if (saveCalls === 1) {
            return await firstSaveResult;
          }
          return { success: true, version: 4 };
        }
        if (
          event === StorageEvents.app.getVersioned &&
          payload?.key === "in-flight-save.ini"
        ) {
          getVersionedCalls++;
          return getVersionedCalls === 1
            ? {
                data: { mode: "off", serverMarker: "initial" },
                version: 1,
              }
            : {
                data: { mode: "off", serverMarker: "remote" },
                version: 3,
              };
        }
        return null;
      },
    );

    initializeRendererStorage(transport as any);
    const storage = new TouchStorage("in-flight-save.ini", {
      mode: "off",
      serverMarker: "initial",
    });

    await storage.whenHydrated();
    storage.data.mode = "review";
    const firstSave = storage.saveToRemote({ force: true });
    await vi.waitFor(() => expect(saveCalls).toBe(1));

    storage.data.mode = "full";
    resolveFirstSave?.({ success: true, version: 2 });
    await firstSave;

    const storageStreamCall = transport.stream.mock.calls.at(-1) as unknown[];
    const streamOptions = storageStreamCall[2] as {
      onData(payload: { key: string; version: number }): void;
    };
    streamOptions.onData({ key: "in-flight-save.ini", version: 3 });

    await vi.waitFor(() => expect(getVersionedCalls).toBe(2));
    await vi.waitFor(() => {
      expect(storage.data).toMatchObject({
        mode: "full",
        serverMarker: "remote",
      });
    });
    await vi.waitFor(() => expect(saveCalls).toBe(2), { timeout: 2000 });
    expect(transport.send).toHaveBeenLastCalledWith(
      StorageEvents.app.save,
      expect.objectContaining({
        key: "in-flight-save.ini",
        value: { mode: "full", serverMarker: "remote" },
        version: 3,
      }),
    );
  });

  it("applies a newer remote snapshot without resaving unchanged acknowledged data", async () => {
    const transport = createTransportMock();
    let getVersionedCalls = 0;
    let saveCalls = 0;

    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          saveCalls++;
          return { success: true, version: 2 };
        }
        if (
          event === StorageEvents.app.getVersioned &&
          payload?.key === "acknowledged-save.ini"
        ) {
          getVersionedCalls++;
          return getVersionedCalls === 1
            ? {
                data: { mode: "off", serverMarker: "initial" },
                version: 1,
              }
            : {
                data: { mode: "full", serverMarker: "remote" },
                version: 3,
              };
        }
        return null;
      },
    );

    initializeRendererStorage(transport as any);
    const storage = new TouchStorage("acknowledged-save.ini", {
      mode: "off",
      serverMarker: "initial",
    });

    await storage.whenHydrated();
    storage.data.mode = "review";
    await storage.saveToRemote({ force: true });

    const storageStreamCall = transport.stream.mock.calls.at(-1) as unknown[];
    const streamOptions = storageStreamCall[2] as {
      onData(payload: { key: string; version: number }): void;
    };
    streamOptions.onData({ key: "acknowledged-save.ini", version: 3 });

    await vi.waitFor(() => expect(getVersionedCalls).toBe(2));
    await vi.waitFor(() => {
      expect(storage.data).toMatchObject({
        mode: "full",
        serverMarker: "remote",
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(saveCalls).toBe(1);
  });

  // TouchStorage is published and instantiated by external plugins. It used to print three
  // unconditional console.debug lines per hydrate/save, each probing `background.source` -- a
  // field belonging to one specific app store. Consumers could neither disable nor interpret
  // them (#883).
  it("does not print debug noise during a normal hydrate and save", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    try {
      const transport = createTransportMock({
        "quiet-save.ini": { data: {}, version: 1 },
      });
      transport.send.mockImplementation(
        async (event: unknown, payload?: { key?: string }) => {
          if (event === StorageEvents.app.save) {
            return { success: true, version: 2 };
          }
          if (payload?.key) {
            return { data: {}, version: 1 };
          }
          return null;
        },
      );

      initializeRendererStorage(transport as any);
      const storage = new TouchStorage("quiet-save.ini", { value: "initial" });

      await storage.whenHydrated();
      storage.data.value = "changed";
      await storage.saveToRemote({ force: true });

      expect(debugSpy).not.toHaveBeenCalled();
    } finally {
      debugSpy.mockRestore();
    }
  });

  it("reloads and retries without rejecting when save detects a version conflict", async () => {
    const transport = createTransportMock();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    let getVersionedCalls = 0;
    let saveCalls = 0;

    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          saveCalls++;
          if (saveCalls === 1) {
            return { success: false, version: 2, conflict: true };
          }
          return { success: true, version: 3 };
        }
        if (
          event === StorageEvents.app.getVersioned &&
          payload?.key === "conflict-save.ini"
        ) {
          getVersionedCalls++;
          return getVersionedCalls === 1
            ? { data: { source: "initial", theme: "light" }, version: 1 }
            : { data: { source: "remote", theme: "light" }, version: 2 };
        }
        return null;
      },
    );

    initializeRendererStorage(transport as any);
    const storage = new TouchStorage("conflict-save.ini", {
      source: "initial",
      theme: "light",
    });

    await storage.whenHydrated();
    storage.data.theme = "dark";

    await expect(
      storage.saveToRemote({ force: true }),
    ).resolves.toBeUndefined();
    await vi.waitFor(() => expect(saveCalls).toBe(2), { timeout: 2000 });

    expect(storage.data.source).toBe("remote");
    expect(storage.data.theme).toBe("dark");
    expect(storage.getVersion()).toBe(3);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Conflict detected for "conflict-save.ini"'),
    );
    expect(transport.send).toHaveBeenLastCalledWith(
      StorageEvents.app.save,
      expect.objectContaining({
        key: "conflict-save.ini",
        value: { source: "remote", theme: "dark" },
        version: 2,
      }),
    );
  });

  it("rejects explicit save when conflict reload fails", async () => {
    const transport = createTransportMock();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    let getVersionedCalls = 0;

    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          return { success: false, version: 2, conflict: true };
        }
        if (
          event === StorageEvents.app.getVersioned &&
          payload?.key === "conflict-reload-fail.ini"
        ) {
          getVersionedCalls++;
          if (getVersionedCalls === 1) {
            return { data: { source: "initial" }, version: 1 };
          }
          throw new Error("reload unavailable");
        }
        return null;
      },
    );

    initializeRendererStorage(transport as any);
    const storage = new TouchStorage("conflict-reload-fail.ini", {
      source: "initial",
    });

    await storage.whenHydrated();
    storage.data.source = "local";

    await expect(storage.saveToRemote({ force: true })).rejects.toMatchObject({
      details: {
        key: "conflict-reload-fail.ini",
        reason: "conflict-reload-failed",
        version: 2,
      },
    });
    expect(storage.savingState.value).toBe(false);
  });

  it("rejects explicit save when conflict retry save fails", async () => {
    const transport = createTransportMock();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let getVersionedCalls = 0;
    let saveCalls = 0;

    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          saveCalls++;
          return saveCalls === 1
            ? { success: false, version: 2, conflict: true }
            : (undefined as unknown as null);
        }
        if (
          event === StorageEvents.app.getVersioned &&
          payload?.key === "conflict-retry-fail.ini"
        ) {
          getVersionedCalls++;
          return getVersionedCalls === 1
            ? { data: { source: "initial", theme: "light" }, version: 1 }
            : { data: { source: "remote", theme: "light" }, version: 2 };
        }
        return null;
      },
    );

    initializeRendererStorage(transport as any);
    const storage = new TouchStorage("conflict-retry-fail.ini", {
      source: "initial",
      theme: "light",
    });

    await storage.whenHydrated();
    storage.data.theme = "dark";

    await expect(storage.saveToRemote({ force: true })).rejects.toMatchObject({
      details: {
        key: "conflict-retry-fail.ini",
        reason: "rejected",
        version: 2,
      },
    });
    expect(storage.data.source).toBe("remote");
    expect(storage.data.theme).toBe("dark");
    expect(storage.savingState.value).toBe(false);
    expect(saveCalls).toBe(2);
  });

  it("reports a rejected save when transport returns undefined", async () => {
    const transport = createTransportMock({
      "unstable-save.ini": { data: { source: "transport" }, version: 3 },
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          return undefined as unknown as null;
        }
        if (payload?.key) {
          return { data: { source: "transport" }, version: 3 };
        }
        return null;
      },
    );

    initializeRendererStorage(transport as any);
    const storage = new TouchStorage("unstable-save.ini", {
      source: "initial",
    });

    await storage.whenHydrated();
    await expect(storage.saveToRemote({ force: true })).rejects.toMatchObject({
      details: {
        key: "unstable-save.ini",
        reason: "rejected",
        version: 3,
      },
    });

    expect(storage.savingState.value).toBe(false);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        '#executeSave("unstable-save.ini") received invalid save result',
      ),
      expect.objectContaining({ resultType: "undefined" }),
    );
  });

  it("reports a rejected save when transport returns a malformed result", async () => {
    const transport = createTransportMock({
      "malformed-save.ini": { data: { source: "transport" }, version: 4 },
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          return { version: 5 };
        }
        if (payload?.key) {
          return { data: { source: "transport" }, version: 4 };
        }
        return null;
      },
    );

    initializeRendererStorage(transport as any);
    const storage = new TouchStorage("malformed-save.ini", {
      source: "initial",
    });

    await storage.whenHydrated();
    await expect(storage.saveToRemote({ force: true })).rejects.toMatchObject({
      details: {
        key: "malformed-save.ini",
        reason: "rejected",
        version: 4,
      },
    });

    expect(storage.savingState.value).toBe(false);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        '#executeSave("malformed-save.ini") received invalid save result',
      ),
      expect.objectContaining({ resultType: "object" }),
    );
  });

  it("reports a transport failure when the save send never reaches main", async () => {
    const transport = createTransportMock();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          throw new Error("IPC timed out before delivery");
        }
        if (payload?.key === "undelivered-save.ini") {
          return { data: { source: "initial" }, version: 3 };
        }
        return null;
      },
    );

    initializeRendererStorage(transport as any);
    const storage = new TouchStorage("undelivered-save.ini", {
      source: "initial",
    });

    await storage.whenHydrated();
    storage.data.source = "local";

    await expect(storage.saveToRemote({ force: true })).rejects.toMatchObject({
      details: {
        key: "undelivered-save.ini",
        reason: "transport",
        version: 3,
      },
    });

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'save("undelivered-save.ini") transport send failed',
      ),
      expect.any(Error),
    );
  });

  it("surfaces the failure reason main reported for an unsuccessful save", async () => {
    const transport = createTransportMock();
    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          return { success: false, version: 7, reason: "credential-rejected" };
        }
        if (payload?.key === "credential-refused.ini") {
          return { data: { source: "initial" }, version: 6 };
        }
        return null;
      },
    );

    initializeRendererStorage(transport as any);
    const storage = new TouchStorage("credential-refused.ini", {
      source: "initial",
    });

    await storage.whenHydrated();
    storage.data.source = "local";

    await expect(storage.saveToRemote({ force: true })).rejects.toMatchObject({
      details: {
        key: "credential-refused.ini",
        reason: "credential-rejected",
        version: 7,
      },
    });
  });

  it("falls back to a rejected save when main reports an unlabelled failure", async () => {
    const transport = createTransportMock();
    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          return { success: false, version: 9 };
        }
        if (payload?.key === "unlabelled-failure.ini") {
          return { data: { source: "initial" }, version: 8 };
        }
        return null;
      },
    );

    initializeRendererStorage(transport as any);
    const storage = new TouchStorage("unlabelled-failure.ini", {
      source: "initial",
    });

    await storage.whenHydrated();
    storage.data.source = "local";

    await expect(storage.saveToRemote({ force: true })).rejects.toMatchObject({
      details: {
        key: "unlabelled-failure.ini",
        reason: "rejected",
        version: 9,
      },
    });
  });

  it("skips saveSync IPC for unhydrated or clean storages and flushes only dirty edits", async () => {
    let resolveHydrate:
      | ((value: { data: { theme: string }; version: number }) => void)
      | undefined;
    const hydratePromise = new Promise<{
      data: { theme: string };
      version: number;
    }>((resolve) => {
      resolveHydrate = resolve;
    });
    const transport = createTransportMock();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    let saveCalls = 0;

    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          saveCalls++;
          return { success: true, version: 2 };
        }
        if (
          event === StorageEvents.app.getVersioned &&
          payload?.key === "beforeunload-sync.ini"
        ) {
          return await hydratePromise;
        }
        return null;
      },
    );

    initializeRendererStorage(transport as any);
    const storage = new TouchStorage("beforeunload-sync.ini", {
      theme: "light",
    });

    // Unhydrated beforeunload must not emit warnings or IPC saves.
    storage.saveSync();
    await Promise.resolve();
    expect(saveCalls).toBe(0);
    expect(warnSpy).not.toHaveBeenCalled();

    resolveHydrate?.({ data: { theme: "light" }, version: 1 });
    await storage.whenHydrated();

    // Clean hydrated storage must not blast storage:app:save on beforeunload.
    storage.saveSync();
    await Promise.resolve();
    expect(saveCalls).toBe(0);

    // Synchronous local edit (even with autoSave off) MUST still flush on saveSync().
    storage.data.theme = "dark";
    storage.saveSync();
    await vi.waitFor(() => expect(saveCalls).toBe(1));
    expect(transport.send).toHaveBeenLastCalledWith(StorageEvents.app.save, {
      key: "beforeunload-sync.ini",
      value: { theme: "dark" },
      clear: false,
      version: 1,
    });

    // After the edit is synced, another beforeunload saveSync() is a no-op again.
    storage.saveSync();
    await Promise.resolve();
    expect(saveCalls).toBe(1);
  });

  it("skips non-forced saveToRemote when data matches last synced snapshot", async () => {
    const transport = createTransportMock();
    let saveCalls = 0;

    transport.send.mockImplementation(
      async (event: unknown, payload?: { key?: string }) => {
        if (event === StorageEvents.app.save) {
          saveCalls++;
          return { success: true, version: 2 };
        }
        if (
          event === StorageEvents.app.getVersioned &&
          payload?.key === "reverted-edit.ini"
        ) {
          return { data: { mode: "off" }, version: 1 };
        }
        return null;
      },
    );

    initializeRendererStorage(transport as any);
    const storage = new TouchStorage("reverted-edit.ini", { mode: "off" });

    await storage.whenHydrated();
    storage.data.mode = "review";
    storage.data.mode = "off";
    await storage.saveToRemote();

    expect(saveCalls).toBe(0);
  });
});
