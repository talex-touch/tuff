/**
 * @fileoverview Main process TuffTransport implementation
 * @module @talex-touch/utils/transport/sdk/main-transport
 */

import type {
  IpcMainInvokeEvent,
  MessagePortMain,
  WebContents,
} from "electron";
import type { TuffEvent } from "../event/types";
import type {
  TransportBatchRequest,
  TransportBatchResponse,
  TransportBatchResultItem,
  TransportPortConfirmPayload,
  TransportPortEnvelope,
  TransportPortScope,
  TransportPortUpgradeResponse,
} from "../events";
import type {
  HandlerContext,
  ITuffTransportMain,
  MainInvokeContext,
  PluginActivationIdentity,
  PluginCallerIdentity,
  PluginInvokeContext,
  PluginKeyManager,
  PluginSecurityContext,
  StreamContext,
} from "../types";
import { randomUUID } from "node:crypto";
import * as electron from "electron";
import { assertTuffEvent } from "../event/builder";
import { TransportEvents } from "../events";
import { isPluginFacingEvent } from "../security/plugin-facing-events";
import {
  isAuthoritativePluginContext,
  issuePluginSecurityContext,
} from "../security/plugin-identity";
import {
  TRANSPORT_BATCH_DISPATCH_EVENT,
  TRANSPORT_MUX_CHANNEL,
  UNIFIED_RPC_INVOKE_CHANNEL,
} from "./constants";
import {
  getStaticChannelId,
  isMuxFrame,
  MUX_FRAME_VERSION,
  MuxChannelTable,
  postMuxFrame,
  type MuxNotifyFrame,
  type MuxStreamDataFrame,
  type MuxStreamEndFrame,
  type MuxStreamErrorFrame,
} from "./mux-protocol";
import { isPortChannelEnabled } from "./port-policy";
import {
  createServerStreamRuntime,
  type ServerStreamOwnerKey,
  type ServerStreamRuntime,
} from "./stream/server-runtime";
import { projectStreamError } from "./stream/protocol";

const { ipcMain, MessageChannelMain } = electron;
const BRIDGE_CHANNEL = {
  MAIN: "main",
  PLUGIN: "plugin",
} as const;
const BRIDGE_SUCCESS_CODE = 200;
const MAX_BATCH_REQUEST_ITEMS = 500;
/** Stands in for a plugin-channel registration that default-deny refused to make (#688). */
const NOOP_UNREGISTER = (): void => {};
type BridgeChannelType = (typeof BRIDGE_CHANNEL)[keyof typeof BRIDGE_CHANNEL];
type BridgeChannelCallback = (data: any) => unknown;
type MainChannelBridge = {
  regChannel: (
    type: BridgeChannelType,
    eventName: string,
    callback: BridgeChannelCallback,
  ) => () => void;
  sendTo: (
    win: Electron.BrowserWindow,
    type: BridgeChannelType,
    eventName: string,
    arg: unknown,
  ) => Promise<any>;
  sendPlugin: (
    pluginName: string,
    eventName: string,
    arg?: unknown,
  ) => Promise<any>;
  broadcast: (
    type: BridgeChannelType,
    eventName: string,
    arg?: unknown,
  ) => void;
  broadcastTo: (
    win: Electron.BrowserWindow,
    type: BridgeChannelType,
    eventName: string,
    arg?: unknown,
    plugin?: PluginActivationIdentity,
  ) => void;
  broadcastPlugin: (
    pluginName: string,
    eventName: string,
    arg?: unknown,
  ) => void;
};

const NORMAL_PORT_CLOSE_REASONS = new Set([
  "closed",
  "port_closed",
  "plugin_identity_invalidated",
  "sender_destroyed",
]);

interface UnifiedHandlerEntry {
  transport: TuffMainTransport;
  handler: (payload: unknown, context: HandlerContext) => unknown | Promise<unknown>;
}

/**
 * Single authoritative handler dispatch table shared across local `invoke()`,
 * the single unified `@tuff-rpc-invoke` `ipcMain.handle` endpoint, wire-level
 * `BatchFrame` dispatch, and the persistent multiplexed `MessagePort`.
 */
const unifiedHandlers = new Map<string, Set<UnifiedHandlerEntry>>();

interface RegisteredStreamDispatcher {
  handleMuxStart: (
    streamId: string,
    payload: unknown,
    sender: WebContents,
    plugin: PluginSecurityContext | undefined,
    portId: string,
  ) => void;
  handleMuxCancel: (
    streamId: string,
    sender: WebContents,
    plugin: PluginSecurityContext | undefined,
  ) => void;
  handleMuxStop: (
    streamId: string,
    sender: WebContents,
    plugin: PluginSecurityContext | undefined,
  ) => void;
}

let unifiedRpcHandlerRegisteredFor: unknown = null;

/**
 * Whether an invoke arrived from a frame nested inside another document.
 *
 * `senderFrame` is null once the frame has been destroyed — a race on window close rather than an
 * attack — so that case is left to the handler, which sees a dead sender anyway. Only a frame that
 * has a parent is refused.
 */
export function isSubframeSender(event: Pick<IpcMainInvokeEvent, "senderFrame">): boolean {
  const frame = event.senderFrame;
  return Boolean(frame && frame.parent);
}

/**
 * Registers a single unified `ipcMain.handle('@tuff-rpc-invoke', ...)` endpoint instead of
 * registering 568+ redundant per-event `ipcMain.handle` channels.
 */
function ensureUnifiedRpcInvokeHandler(): void {
  const handleFn = ipcMain?.handle;
  if (typeof handleFn !== "function") {
    return;
  }
  if (unifiedRpcHandlerRegisteredFor === handleFn) {
    return;
  }
  unifiedRpcHandlerRegisteredFor = handleFn;

  handleFn.call(ipcMain, UNIFIED_RPC_INVOKE_CHANNEL, async (event: IpcMainInvokeEvent, rawRequest: unknown) => {
    // Subframes cannot invoke. Guard MUST run before handler lookup (#692).
    if (isSubframeSender(event)) {
      return undefined;
    }

    const request =
      rawRequest && typeof rawRequest === "object"
        ? (rawRequest as { event?: unknown; payload?: unknown })
        : null;
    const eventName =
      typeof request?.event === "string" ? request.event.trim() : "";
    if (!eventName) {
      return undefined;
    }

    const active = unifiedHandlers.get(eventName);
    if (!active || active.size === 0) {
      return undefined;
    }

    let result: unknown;
    for (const entry of active) {
      const plugin = entry.transport.resolveSenderPluginContextForDispatch(event.sender);
      if (plugin && !isPluginFacingEvent(eventName)) {
        throw new Error(
          `Event "${eventName}" is not available to plugin senders`,
        );
      }
      const context: HandlerContext = {
        sender: event.sender as any,
        senderFrame: event.senderFrame,
        eventName,
        plugin,
      };
      result = await entry.handler(request?.payload, context);
    }
    return result;
  });
}

function registerUnifiedHandler(
  eventName: string,
  entry: UnifiedHandlerEntry,
): () => void {
  ensureUnifiedRpcInvokeHandler();
  let handlers = unifiedHandlers.get(eventName);
  if (!handlers) {
    handlers = new Set();
    unifiedHandlers.set(eventName, handlers);
  }
  handlers.add(entry);

  return () => {
    const current = unifiedHandlers.get(eventName);
    if (!current) {
      return;
    }
    current.delete(entry);
    if (current.size === 0) {
      unifiedHandlers.delete(eventName);
    }
  };
}

function resolveDefaultSender(): WebContents | undefined {
  const focused = electron.BrowserWindow.getFocusedWindow()?.webContents;
  if (focused && !focused.isDestroyed()) {
    return focused;
  }

  for (const win of electron.BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      const wc = win.webContents;
      if (wc && !wc.isDestroyed()) {
        return wc;
      }
    }
  }

  return undefined;
}

interface PortRecord {
  port: MessagePortMain;
  sender: WebContents;
  channel: string;
  scope: TransportPortScope;
  windowId?: number;
  plugin?: string;
  pluginContext?: PluginSecurityContext;
  permissions?: string[];
  confirmed: boolean;
  createdAt: number;
  confirmTimeout?: NodeJS.Timeout;
  isMux?: boolean;
  muxChannelTable?: MuxChannelTable;
  ownerTransport?: TuffMainTransport;
}

const PORT_CONFIRM_TIMEOUT_MS = 10000;
const MAX_PORTS_PER_SENDER = 32;
const portRegistry = new Map<string, PortRecord>();
const portsBySender = new WeakMap<WebContents, Set<string>>();
const muxPortIdBySender = new WeakMap<WebContents, string>();
const senderCleanupRegistered = new WeakSet<WebContents>();
const keyManagerPortCleanup = new WeakMap<
  PluginKeyManager,
  { count: number; unsubscribe: () => void }
>();

interface PortLookup {
  portId: string;
  record: PortRecord;
}

function isSamePluginCaller(
  left: PluginSecurityContext | undefined,
  right: PluginSecurityContext | undefined,
): boolean {
  if (
    !isAuthoritativePluginContext(left) ||
    !isAuthoritativePluginContext(right)
  ) {
    return false;
  }
  return (
    left.identity.pluginName === right.identity.pluginName &&
    left.identity.pluginInstanceId === right.identity.pluginInstanceId &&
    left.identity.activationGeneration ===
      right.identity.activationGeneration &&
    left.uniqueKey === right.uniqueKey
  );
}

function removePortRecord(portId: string, reason?: string): void {
  const record = portRegistry.get(portId);
  if (!record) return;

  if (record.confirmTimeout) {
    clearTimeout(record.confirmTimeout);
  }
  if (record.isMux && record.confirmed) {
    postMuxFrame(record.port, {
      v: MUX_FRAME_VERSION,
      t: "bye",
      ...(reason ? { reason } : {}),
    });
  }
  try {
    record.port.close();
  } catch {}

  portRegistry.delete(portId);
  if (record.isMux && muxPortIdBySender.get(record.sender) === portId) {
    muxPortIdBySender.delete(record.sender);
  }
  record.muxChannelTable?.clear();

  const senderPorts = portsBySender.get(record.sender);
  if (senderPorts) {
    senderPorts.delete(portId);
    if (senderPorts.size === 0) {
      portsBySender.delete(record.sender);
    }
  }

  if (record.scope === "plugin" && record.ownerTransport) {
    const km = record.ownerTransport.keyManager;
    const tracker = keyManagerPortCleanup.get(km);
    if (tracker) {
      tracker.count -= 1;
      if (tracker.count <= 0) {
        keyManagerPortCleanup.delete(km);
        tracker.unsubscribe();
      }
    }
  }

  if (reason && !NORMAL_PORT_CLOSE_REASONS.has(reason)) {
    console.warn(`[TuffTransport] Port ${portId} closed: ${reason}`);
  }
}

function trackPluginPortInvalidation(keyManager: PluginKeyManager): void {
  const existing = keyManagerPortCleanup.get(keyManager);
  if (existing) {
    existing.count += 1;
    return;
  }
  const unsubscribe =
    keyManager.watchIdentityInvalidated?.((identity) => {
      for (const [portId, record] of [...portRegistry]) {
        if (
          record.scope === "plugin" &&
          record.pluginContext?.uniqueKey === identity.key
        ) {
          removePortRecord(portId, "plugin_identity_invalidated");
        }
      }
    }) ?? NOOP_UNREGISTER;
  keyManagerPortCleanup.set(keyManager, { count: 1, unsubscribe });
}

function resolvePortRecord(
  channel: string,
  sender: WebContents,
  scope?: TransportPortScope,
  plugin?: string,
  requestedPortId?: string,
  pluginContext?: PluginSecurityContext,
): PortLookup | null {
  const portIds = portsBySender.get(sender);
  if (!portIds) return null;

  const resolveCandidate = (portId: string): PortLookup | null => {
    const record = portRegistry.get(portId);
    if (!record || !record.confirmed) return null;
    if (record.sender !== sender) return null;
    if (record.channel !== channel) return null;
    if (scope && record.scope !== scope) return null;
    if (
      record.scope === "window" &&
      record.windowId !== undefined &&
      record.windowId !== sender.id
    )
      return null;
    if (
      scope === "plugin" &&
      plugin &&
      record.plugin &&
      record.plugin !== plugin
    )
      return null;
    if (
      scope === "plugin" &&
      !isSamePluginCaller(record.pluginContext, pluginContext)
    )
      return null;
    return { portId, record };
  };

  if (requestedPortId) {
    return portIds.has(requestedPortId)
      ? resolveCandidate(requestedPortId)
      : null;
  }

  for (const portId of portIds) {
    const lookup = resolveCandidate(portId);
    if (lookup) return lookup;
  }
  return null;
}

function resolveConfirmedMuxPort(
  sender: WebContents,
  scope?: TransportPortScope,
  pluginContext?: PluginSecurityContext,
  requestedPortId?: string,
): PortLookup | null {
  const portId = requestedPortId ?? muxPortIdBySender.get(sender);
  if (!portId) return null;
  const record = portRegistry.get(portId);
  if (!record || !record.confirmed || !record.isMux) return null;
  if (record.sender !== sender) return null;
  if (scope && record.scope !== scope) return null;
  if (
    record.scope === "plugin" &&
    !isSamePluginCaller(record.pluginContext, pluginContext)
  ) {
    return null;
  }
  return { portId, record };
}

function postPortMessage(
  lookup: PortLookup,
  message: TransportPortEnvelope,
): boolean {
  try {
    lookup.record.port.postMessage(message);
    return true;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.warn(
      `[TuffTransport] Port send failed for \"${message.channel}\": ${errorMessage}`,
    );
    return false;
  }
}

function registerPortHandlers(transport: TuffMainTransport): void {
  const buildError = (code: string, message: string) => ({ code, message });

  const ensureSenderCleanup = (sender: WebContents) => {
    if (senderCleanupRegistered.has(sender)) return;
    senderCleanupRegistered.add(sender);
    sender.once("destroyed", () => {
      const portIds = portsBySender.get(sender);
      if (!portIds) return;
      for (const portId of [...portIds]) {
        removePortRecord(portId, "sender_destroyed");
      }
      portsBySender.delete(sender);
      muxPortIdBySender.delete(sender);
    });
  };

  const resolveScope = (
    scope?: TransportPortScope,
  ): TransportPortScope | null => {
    if (!scope) return "window";
    if (scope === "app" || scope === "window" || scope === "plugin")
      return scope;
    return null;
  };

  transport.on(TransportEvents.port.upgrade, async (payload, context) => {
    const sender = context.sender as WebContents | undefined;
    if (!sender || typeof sender.postMessage !== "function") {
      return {
        accepted: false,
        channel: payload?.channel ?? "",
        error: buildError(
          "sender_unavailable",
          "Sender webContents is unavailable",
        ),
      } satisfies TransportPortUpgradeResponse;
    }

    if (!MessageChannelMain) {
      return {
        accepted: false,
        channel: payload?.channel ?? "",
        error: buildError(
          "not_supported",
          "MessageChannelMain is not available",
        ),
      } satisfies TransportPortUpgradeResponse;
    }

    const channel = payload?.channel?.trim();
    if (!channel) {
      return {
        accepted: false,
        channel: "",
        error: buildError("invalid_request", "Channel is required"),
      } satisfies TransportPortUpgradeResponse;
    }

    const requestedScope = resolveScope(payload?.scope);
    if (!requestedScope) {
      return {
        accepted: false,
        channel,
        error: buildError("invalid_scope", "Scope is invalid"),
      } satisfies TransportPortUpgradeResponse;
    }

    const isPluginCaller =
      Boolean(context.plugin) ||
      Boolean(transport.keyManager.resolveSenderIdentity?.(sender));
    const scope: TransportPortScope = isPluginCaller
      ? "plugin"
      : requestedScope;

    if (!isPortChannelEnabled(channel)) {
      return {
        accepted: false,
        channel,
        scope,
        error: buildError(
          "channel_not_allowed",
          "Channel is not enabled for MessagePort transport",
        ),
      } satisfies TransportPortUpgradeResponse;
    }

    const isMux = channel === TRANSPORT_MUX_CHANNEL;
    if (scope === "plugin" && !isMux && !isPluginFacingEvent(channel)) {
      return {
        accepted: false,
        channel,
        scope,
        error: buildError(
          "channel_not_allowed",
          "Channel is not plugin-facing",
        ),
      } satisfies TransportPortUpgradeResponse;
    }

    const windowId = payload?.windowId ?? sender.id;
    if (scope === "window" && windowId !== sender.id) {
      return {
        accepted: false,
        channel,
        scope,
        error: buildError("window_mismatch", "Window id does not match sender"),
      } satisfies TransportPortUpgradeResponse;
    }

    if (scope === "plugin" && !isAuthoritativePluginContext(context.plugin)) {
      return {
        accepted: false,
        channel,
        scope,
        error: buildError(
          "plugin_identity_required",
          "Authoritative plugin identity is required for plugin scope",
        ),
      } satisfies TransportPortUpgradeResponse;
    }

    const plugin =
      scope === "plugin"
        ? context.plugin?.name
        : (payload?.plugin ?? context.plugin?.name);
    if (scope === "plugin" && !plugin) {
      return {
        accepted: false,
        channel,
        scope,
        error: buildError(
          "plugin_required",
          "Plugin name is required for plugin scope",
        ),
      } satisfies TransportPortUpgradeResponse;
    }

    if (
      context.plugin?.name &&
      payload?.plugin &&
      payload.plugin !== context.plugin.name
    ) {
      return {
        accepted: false,
        channel,
        scope,
        error: buildError(
          "plugin_mismatch",
          "Plugin name does not match sender",
        ),
      } satisfies TransportPortUpgradeResponse;
    }

    const existingSenderPorts = portsBySender.get(sender);
    if (
      existingSenderPorts &&
      existingSenderPorts.size >= MAX_PORTS_PER_SENDER
    ) {
      return {
        accepted: false,
        channel,
        scope,
        error: buildError(
          "port_limit_exceeded",
          "Maximum MessagePort limit reached for sender",
        ),
      } satisfies TransportPortUpgradeResponse;
    }

    const { port1, port2 } = new MessageChannelMain();
    const portId = randomUUID();
    const record: PortRecord = {
      port: port2,
      sender,
      channel,
      scope,
      windowId,
      plugin: plugin || undefined,
      pluginContext:
        scope === "plugin" && isAuthoritativePluginContext(context.plugin)
          ? context.plugin
          : undefined,
      confirmed: false,
      createdAt: Date.now(),
      isMux,
      muxChannelTable: isMux ? new MuxChannelTable() : undefined,
      ownerTransport: transport,
    };

    portRegistry.set(portId, record);
    const senderPorts = portsBySender.get(sender) ?? new Set<string>();
    senderPorts.add(portId);
    portsBySender.set(sender, senderPorts);
    ensureSenderCleanup(sender);
    if (scope === "plugin") {
      trackPluginPortInvalidation(transport.keyManager);
    }

    port2.on("close", () => {
      removePortRecord(portId, "port_closed");
    });
    if (isMux) {
      port2.on("message", (msgEvent) => {
        void transport.handleIncomingMuxFrame(portId, record, msgEvent?.data);
      });
    }
    port2.start();

    const confirmPayload: TransportPortConfirmPayload = {
      channel,
      portId,
      scope,
    };

    try {
      sender.postMessage(
        TransportEvents.port.confirm.toEventName(),
        confirmPayload,
        [port1],
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      removePortRecord(portId, `postMessage_failed:${message}`);
      return {
        accepted: false,
        channel,
        scope,
        error: buildError("post_message_failed", message),
      } satisfies TransportPortUpgradeResponse;
    }

    record.confirmTimeout = setTimeout(() => {
      if (!record.confirmed) {
        removePortRecord(portId, "confirm_timeout");
      }
    }, PORT_CONFIRM_TIMEOUT_MS);

    return {
      accepted: true,
      channel,
      scope,
      portId,
    } satisfies TransportPortUpgradeResponse;
  });

  transport.on(TransportEvents.port.confirm, (payload, context) => {
    const portId = payload?.portId;
    if (!portId) return;
    const record = portRegistry.get(portId);
    if (!record) return;
    if (
      context.sender &&
      record.sender !== (context.sender as WebContents)
    ) {
      return;
    }
    if (
      record.scope === "plugin" &&
      !isSamePluginCaller(record.pluginContext, context.plugin)
    ) {
      return;
    }
    record.confirmed = true;
    if (record.confirmTimeout) {
      clearTimeout(record.confirmTimeout);
      record.confirmTimeout = undefined;
    }
    if (record.isMux) {
      const previousMuxId = muxPortIdBySender.get(record.sender);
      if (previousMuxId && previousMuxId !== portId) {
        removePortRecord(previousMuxId, "closed");
      }
      muxPortIdBySender.set(record.sender, portId);
    }
  });

  transport.on(TransportEvents.port.close, (payload, context) => {
    const sender = context.sender as WebContents | undefined;
    const portId = payload?.portId;
    if (portId) {
      if (!sender || portRegistry.get(portId)?.sender === sender) {
        removePortRecord(portId, payload?.reason ?? "closed");
      }
      return;
    }

    if (!sender) return;
    const portIds = portsBySender.get(sender);
    if (!portIds) return;
    for (const id of [...portIds]) {
      const record = portRegistry.get(id);
      if (!record) continue;
      if (payload?.channel && record.channel !== payload.channel) continue;
      removePortRecord(id, payload?.reason ?? "closed");
    }
  });

  transport.on(TransportEvents.port.error, (payload, context) => {
    const portId = payload?.portId;
    if (payload?.error) {
      console.warn("[TuffTransport] Port error:", payload.error);
    }
    if (!portId) return;
    const sender = context.sender as WebContents | undefined;
    if (!sender || portRegistry.get(portId)?.sender === sender) {
      removePortRecord(portId, "error");
    }
  });
}

function isSameActivation(
  left: PluginActivationIdentity,
  right: PluginActivationIdentity,
): boolean {
  return (
    left.name === right.name &&
    left.pluginInstanceId === right.pluginInstanceId &&
    left.activationGeneration === right.activationGeneration &&
    left.key === right.key
  );
}

/**
 * Main process transport implementation.
 * Adapts the current TouchChannel bridge and unified persistent multiplexed MessagePort
 * to the TuffTransportMain interface.
 */
export class TuffMainTransport implements ITuffTransportMain {
  private readonly streamOwnerCleanupsBySender = new WeakMap<
    WebContents,
    Set<() => void>
  >();
  private readonly streamSenderDestroyedHandlers = new WeakMap<
    WebContents,
    () => void
  >();
  private readonly notificationRecipients = new WeakMap<PluginCallerIdentity, WebContents>();
  private readonly registeredStreams = new Map<string, RegisteredStreamDispatcher>();

  constructor(
    private channel: MainChannelBridge,
    public readonly keyManager: PluginKeyManager,
  ) {
    ensureUnifiedRpcInvokeHandler();
    registerPortHandlers(this);
    this.registerBatchHandler();
  }

  private registerBatchHandler(): void {
    this.on(TransportEvents.batch.dispatch, async (payload, context) => {
      return await this.executeBatchRequest(payload, context);
    });
  }

  /**
   * Executes a wire-level `BatchFrame` request in a single round-trip (#867).
   *
   * - `queue` (default) executes strictly sequentially so mutating pairs (e.g. upsert + delete)
   *   cannot reorder.
   * - `dedupe` executes concurrently via `Promise.all` with per-item result correlation.
   */
  private async executeBatchRequest(
    request: TransportBatchRequest,
    context: HandlerContext,
  ): Promise<TransportBatchResponse> {
    const eventName = typeof request?.event === "string" ? request.event.trim() : "";
    const items = Array.isArray(request?.requests) ? request.requests : [];
    if (!eventName) {
      throw new Error("[TuffTransport] Batch event name is required");
    }
    if (eventName === TRANSPORT_BATCH_DISPATCH_EVENT) {
      throw new Error("[TuffTransport] Nested batch dispatch is not allowed");
    }
    if (items.length > MAX_BATCH_REQUEST_ITEMS) {
      throw new Error(
        `[TuffTransport] Batch size ${items.length} exceeds limit ${MAX_BATCH_REQUEST_ITEMS}`,
      );
    }
    if (context.plugin && !isPluginFacingEvent(eventName)) {
      throw new Error(
        `Event "${eventName}" is not available to plugin senders`,
      );
    }

    const active = unifiedHandlers.get(eventName);
    const handlerSnapshot = active
      ? [...active].filter((entry) => entry.transport === this)
      : [];
    if (handlerSnapshot.length === 0) {
      return {
        event: eventName,
        results: items.map((item) => ({
          id: item.id,
          error: `No handler registered for "${eventName}"`,
          errorCode: "no_handler",
        })),
      };
    }

    const itemContext: HandlerContext = {
      sender: context.sender,
      senderFrame: context.senderFrame,
      eventName,
      plugin: context.plugin,
    };

    const runOne = async (
      item: { id: string; payload: unknown },
    ): Promise<TransportBatchResultItem> => {
      try {
        let data: unknown;
        for (const entry of handlerSnapshot) {
          data = await entry.handler(item.payload, itemContext);
        }
        return { id: item.id, data };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const code =
          error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string"
            ? (error as { code: string }).code
            : undefined;
        return {
          id: item.id,
          error: message,
          ...(code ? { errorCode: code } : {}),
        };
      }
    };

    const strategy = request.mergeStrategy ?? "queue";
    if (strategy === "dedupe") {
      const results = await Promise.all(items.map(runOne));
      return { event: eventName, results };
    }

    const results: TransportBatchResultItem[] = [];
    for (const item of items) {
      results.push(await runOne(item));
    }
    return { event: eventName, results };
  }

  /**
   * Handles inbound frames on a confirmed persistent multiplexed `MessagePort`.
   * @internal
   */
  async handleIncomingMuxFrame(
    portId: string,
    record: PortRecord,
    rawData: unknown,
  ): Promise<void> {
    if (!record.confirmed || portRegistry.get(portId) !== record) {
      return;
    }
    if (record.sender.isDestroyed?.()) {
      removePortRecord(portId, "sender_destroyed");
      return;
    }
    if (!isMuxFrame(rawData) || !record.muxChannelTable) {
      return;
    }

    let pluginContext: PluginSecurityContext | undefined;
    if (record.scope === "plugin") {
      const boundPlugin = record.pluginContext;
      if (!isAuthoritativePluginContext(boundPlugin)) {
        removePortRecord(portId, "plugin_identity_invalidated");
        return;
      }
      const liveActivation = this.resolveActivation({
        name: boundPlugin.identity.pluginName,
        pluginInstanceId: boundPlugin.identity.pluginInstanceId,
        activationGeneration: boundPlugin.identity.activationGeneration,
        key: boundPlugin.uniqueKey,
      });
      if (!liveActivation) {
        removePortRecord(portId, "plugin_identity_invalidated");
        return;
      }
      pluginContext = issuePluginSecurityContext(
        liveActivation,
        "message-port",
        {
          senderId: record.sender.id,
          portId,
        },
      );
    }

    switch (rawData.t) {
      case "req": {
        const eventName = record.muxChannelTable.decode(rawData.cid, rawData.ch);
        if (!eventName) {
          postMuxFrame(record.port, {
            v: MUX_FRAME_VERSION,
            t: "res",
            id: rawData.id,
            ok: false,
            err: { message: "Unknown multiplexed channel id", code: "invalid_channel" },
          });
          return;
        }
        if (pluginContext && !isPluginFacingEvent(eventName)) {
          postMuxFrame(record.port, {
            v: MUX_FRAME_VERSION,
            t: "res",
            id: rawData.id,
            ok: false,
            err: {
              message: `Event "${eventName}" is not available to plugin senders`,
              code: "channel_not_allowed",
            },
          });
          return;
        }
        const active = unifiedHandlers.get(eventName);
        const ownedHandlers = active
          ? [...active].filter((entry) => entry.transport === this)
          : [];
        if (ownedHandlers.length === 0) {
          postMuxFrame(record.port, {
            v: MUX_FRAME_VERSION,
            t: "res",
            id: rawData.id,
            ok: false,
            err: {
              message: `No handler registered for "${eventName}"`,
              code: "no_handler",
            },
          });
          return;
        }
        const context: HandlerContext = {
          sender: record.sender,
          eventName,
          plugin: pluginContext,
        };
        try {
          let result: unknown;
          for (const entry of ownedHandlers) {
            result = await entry.handler(rawData.p, context);
          }
          postMuxFrame(record.port, {
            v: MUX_FRAME_VERSION,
            t: "res",
            id: rawData.id,
            ok: true,
            ...(result !== undefined ? { p: result } : {}),
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const code =
            error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string"
              ? (error as { code: string }).code
              : undefined;
          postMuxFrame(record.port, {
            v: MUX_FRAME_VERSION,
            t: "res",
            id: rawData.id,
            ok: false,
            err: { message, ...(code ? { code } : {}) },
          });
        }
        return;
      }

      case "notify": {
        const eventName = record.muxChannelTable.decode(rawData.cid, rawData.ch);
        if (!eventName) return;
        if (pluginContext && !isPluginFacingEvent(eventName)) return;
        const active = unifiedHandlers.get(eventName);
        const ownedHandlers = active
          ? [...active].filter((entry) => entry.transport === this)
          : [];
        if (ownedHandlers.length === 0) return;
        const context: HandlerContext = {
          sender: record.sender,
          eventName,
          plugin: pluginContext,
        };
        for (const entry of ownedHandlers) {
          try {
            await entry.handler(rawData.p, context);
          } catch {
            // One-way notifications do not return errors to sender.
          }
        }
        return;
      }

      case "batch-req": {
        const eventName = record.muxChannelTable.decode(rawData.cid, rawData.ch);
        const rawItems = Array.isArray(rawData.items) ? rawData.items : null;
        if (!eventName || !rawItems) {
          postMuxFrame(record.port, {
            v: MUX_FRAME_VERSION,
            t: "batch-res",
            id: rawData.id,
            results: [],
          });
          return;
        }
        const normalizedItems = rawItems.map((item, idx) => ({
          id:
            item && typeof item === "object" && typeof item.id === "string"
              ? item.id
              : String(idx),
          payload:
            item && typeof item === "object" ? item.p : undefined,
        }));
        const context: HandlerContext = {
          sender: record.sender,
          eventName,
          plugin: pluginContext,
        };
        try {
          const batchResponse = await this.executeBatchRequest(
            {
              event: eventName,
              mergeStrategy: rawData.strat,
              requests: normalizedItems,
            },
            context,
          );
          postMuxFrame(record.port, {
            v: MUX_FRAME_VERSION,
            t: "batch-res",
            id: rawData.id,
            results: batchResponse.results,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          postMuxFrame(record.port, {
            v: MUX_FRAME_VERSION,
            t: "batch-res",
            id: rawData.id,
            results: normalizedItems.map((item) => ({
              id: item.id,
              error: message,
            })),
          });
        }
        return;
      }

      case "s-start": {
        const eventName = record.muxChannelTable.decode(rawData.cid, rawData.ch);
        if (!eventName) return;
        if (pluginContext && !isPluginFacingEvent(eventName)) {
          postMuxFrame(record.port, {
            v: MUX_FRAME_VERSION,
            t: "s-err",
            sid: rawData.sid,
            err: {
              message: `Event "${eventName}" is not available to plugin senders`,
              code: "CHANNEL_NOT_ALLOWED",
            },
          });
          return;
        }
        const streamDispatcher = this.registeredStreams.get(eventName);
        if (!streamDispatcher) {
          postMuxFrame(record.port, {
            v: MUX_FRAME_VERSION,
            t: "s-err",
            sid: rawData.sid,
            err: {
              message: `No stream handler registered for "${eventName}"`,
              code: "NO_HANDLER",
            },
          });
          return;
        }
        try {
          streamDispatcher.handleMuxStart(
            rawData.sid,
            rawData.p,
            record.sender,
            pluginContext,
            portId,
          );
        } catch (error) {
          postMuxFrame(record.port, {
            v: MUX_FRAME_VERSION,
            t: "s-err",
            sid: rawData.sid,
            err: projectStreamError(error),
          });
        }
        return;
      }

      case "s-cancel": {
        const eventName = record.muxChannelTable.decode(rawData.cid, rawData.ch);
        if (!eventName) return;
        if (pluginContext && !isPluginFacingEvent(eventName)) return;
        this.registeredStreams
          .get(eventName)
          ?.handleMuxCancel(rawData.sid, record.sender, pluginContext);
        return;
      }

      case "s-stop": {
        const eventName = record.muxChannelTable.decode(rawData.cid, rawData.ch);
        if (!eventName) return;
        if (pluginContext && !isPluginFacingEvent(eventName)) return;
        this.registeredStreams
          .get(eventName)
          ?.handleMuxStop(rawData.sid, record.sender, pluginContext);
      }
    }
  }

  private registerStreamOwnerCleanup(
    sender: WebContents,
    cleanup: () => void,
  ): () => void {
    let cleanups = this.streamOwnerCleanupsBySender.get(sender);
    if (!cleanups) {
      cleanups = new Set();
      this.streamOwnerCleanupsBySender.set(sender, cleanups);
    }
    cleanups.add(cleanup);

    if (!this.streamSenderDestroyedHandlers.has(sender)) {
      const handleDestroyed = () => {
        const senderCleanups = this.streamOwnerCleanupsBySender.get(sender);
        this.streamOwnerCleanupsBySender.delete(sender);
        this.streamSenderDestroyedHandlers.delete(sender);
        for (const cancel of [...(senderCleanups ?? [])]) {
          try {
            cancel();
          } catch {
            // One stream runtime must not block cleanup of sibling handlers.
          }
        }
      };
      this.streamSenderDestroyedHandlers.set(sender, handleDestroyed);
      sender.once("destroyed", handleDestroyed);
    }

    let registered = true;
    return () => {
      if (!registered) return;
      registered = false;
      const senderCleanups = this.streamOwnerCleanupsBySender.get(sender);
      senderCleanups?.delete(cleanup);
      if (senderCleanups?.size === 0) {
        this.streamOwnerCleanupsBySender.delete(sender);
        const handleDestroyed =
          this.streamSenderDestroyedHandlers.get(sender);
        if (handleDestroyed) {
          sender.removeListener("destroyed", handleDestroyed);
          this.streamSenderDestroyedHandlers.delete(sender);
        }
      }
    };
  }

  private resolveActivation(
    candidate: PluginActivationIdentity | undefined,
  ): PluginActivationIdentity | undefined {
    if (!candidate || !this.keyManager.resolveIdentity) {
      return undefined;
    }
    const current = this.keyManager.resolveIdentity(candidate.key);
    if (!current || !isSameActivation(current, candidate)) {
      return undefined;
    }
    return current;
  }

  private resolveChannelPluginContext(
    data: any,
  ): PluginSecurityContext | undefined {
    const pluginName =
      typeof data?.plugin === "string" ? data.plugin : undefined;
    if (!pluginName) {
      return undefined;
    }

    const uniqueKey =
      typeof data?.header?.uniqueKey === "string" ? data.header.uniqueKey : "";
    const candidate = data?.pluginIdentity as
      | PluginActivationIdentity
      | undefined;
    const activation = this.resolveActivation(candidate);
    const sender = data?.header?.event?.sender as WebContents | undefined;
    if (
      activation &&
      activation.name === pluginName &&
      (!uniqueKey || uniqueKey === activation.key) &&
      sender &&
      !sender.isDestroyed?.()
    ) {
      return issuePluginSecurityContext(activation, "web-contents", {
        senderId: sender.id,
      });
    }

    return { name: pluginName, uniqueKey };
  }

  /** @internal */
  resolveSenderPluginContextForDispatch(
    sender: WebContents,
  ): PluginSecurityContext | undefined {
    if (!this.keyManager.resolveSenderIdentity) {
      return undefined;
    }
    const candidate = this.keyManager.resolveSenderIdentity(sender);
    if (!candidate) {
      return undefined;
    }
    if (sender.isDestroyed?.()) {
      return { name: candidate.name, uniqueKey: candidate.key };
    }
    const activation = this.resolveActivation(candidate);
    if (!activation) {
      return { name: candidate.name, uniqueKey: candidate.key };
    }
    return issuePluginSecurityContext(activation, "web-contents", {
      senderId: sender.id,
    });
  }

  private resolveLocalPluginContext(
    plugin: PluginInvokeContext | undefined,
  ): PluginSecurityContext | undefined {
    if (!plugin) {
      return undefined;
    }
    const candidate = this.keyManager.resolveIdentity?.(plugin.uniqueKey);
    const activation = this.resolveActivation(candidate);
    if (activation && activation.name === plugin.name) {
      const context = issuePluginSecurityContext(activation, "local-host");
      context.sdkapi = plugin.sdkapi;
      return context;
    }
    return {
      name: plugin.name,
      uniqueKey: plugin.uniqueKey,
    };
  }

  /**
   * Registers an event handler in the single unified dispatch table.
   */
  on<TReq, TRes>(
    event: TuffEvent<TReq, TRes>,
    handler: (payload: TReq, context: HandlerContext) => TRes | Promise<TRes>,
  ): () => void {
    assertTuffEvent(event, "TuffMainTransport.on");

    const eventName = event.toEventName();

    const baseHandler = async (payload: TReq, context: HandlerContext) => {
      if (isAuthoritativePluginContext(context.plugin)) {
        this.notificationRecipients.set(context.plugin.identity, context.sender);
      }
      try {
        return await handler(payload, context);
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        console.error(
          `[TuffTransport] Handler error for \"${eventName}\":`,
          errorMessage,
        );
        throw error;
      }
    };

    const channelHandler = async (data: any) => {
      const context: HandlerContext = {
        sender: data.header?.event?.sender as any,
        senderFrame: data.header?.event?.senderFrame,
        eventName,
        plugin: this.resolveChannelPluginContext(data),
      };

      return baseHandler(data.data as TReq, context);
    };

    const unregisterMain = this.channel.regChannel(
      BRIDGE_CHANNEL.MAIN,
      eventName,
      channelHandler,
    );
    // Default-deny on the plugin channel. Binding every handler to it made the whole main
    // process reachable from any plugin view, with each handler's own `context.plugin`
    // check as the only thing between them (#688).
    const unregisterPlugin = isPluginFacingEvent(eventName)
      ? this.channel.regChannel(BRIDGE_CHANNEL.PLUGIN, eventName, channelHandler)
      : NOOP_UNREGISTER;
    const unregisterUnified = registerUnifiedHandler(eventName, {
      transport: this,
      handler: (payload, context) => baseHandler(payload as TReq, context),
    });

    return () => {
      unregisterMain();
      unregisterPlugin();
      unregisterUnified();
    };
  }

  /**
   * Registers a stream handler supporting both the unified persistent multiplexed
   * MessagePort (for ALL streams including `core-box:search:session` and AI streams),
   * legacy per-stream MessagePorts, and single-path channel fallback.
   */
  onStream<TReq, TChunk>(
    event: TuffEvent<TReq, AsyncIterable<TChunk>>,
    handler: (
      payload: TReq,
      context: StreamContext<TChunk>,
    ) => void | Promise<void>,
  ): () => void {
    assertTuffEvent(event, "TuffMainTransport.onStream");

    const eventName = event.toEventName();
    const startEventName = `${eventName}:stream:start`;
    const cancelEventName = `${eventName}:stream:cancel`;
    const stopEventName = `${eventName}:stream:stop`;
    type PluginStreamOwnerRecord = {
      sender: WebContents;
      keys: StreamOwnerKeys;
      pluginKey: string;
      ownerKey: ServerStreamOwnerKey;
    };
    type StreamOwnerKeys = {
      main: ServerStreamOwnerKey;
      unverifiedPlugin: ServerStreamOwnerKey;
      plugins: Map<string, PluginStreamOwnerRecord>;
    };

    const ownerKeysBySender = new Map<WebContents, StreamOwnerKeys>();
    const ownerRecordsByPluginKey = new Map<
      string,
      Set<PluginStreamOwnerRecord>
    >();
    const senderCleanupUnsubscribers = new Set<() => void>();
    let registered = true;
    let runtime: ServerStreamRuntime<
      TReq,
      WebContents,
      StreamContext<TChunk>["plugin"]
    >;

    const indexPluginOwner = (record: PluginStreamOwnerRecord) => {
      const ownerRecords =
        ownerRecordsByPluginKey.get(record.pluginKey) ?? new Set();
      ownerRecords.add(record);
      ownerRecordsByPluginKey.set(record.pluginKey, ownerRecords);
    };

    const detachPluginOwner = (record: PluginStreamOwnerRecord) => {
      if (record.keys.plugins.get(record.pluginKey) === record) {
        record.keys.plugins.delete(record.pluginKey);
      }

      const ownerRecords = ownerRecordsByPluginKey.get(record.pluginKey);
      if (!ownerRecords) return;
      ownerRecords.delete(record);
      if (ownerRecords.size === 0) {
        ownerRecordsByPluginKey.delete(record.pluginKey);
      }
    };

    const cancelPluginOwner = (record: PluginStreamOwnerRecord) => {
      detachPluginOwner(record);
      runtime.cancelOwner(record.ownerKey);
    };

    const cancelSenderOwners = (
      sender: WebContents,
      keys: StreamOwnerKeys,
    ) => {
      if (ownerKeysBySender.get(sender) === keys) {
        ownerKeysBySender.delete(sender);
      }
      runtime.cancelOwner(keys.main);
      runtime.cancelOwner(keys.unverifiedPlugin);
      for (const record of [...keys.plugins.values()]) {
        cancelPluginOwner(record);
      }
      keys.plugins.clear();
    };

    const resolveOwnerKey = (
      channelType: BridgeChannelType,
      sender: WebContents,
      plugin: PluginSecurityContext | undefined,
      create: boolean,
    ): ServerStreamOwnerKey | null => {
      if (!registered || sender.isDestroyed?.()) {
        return null;
      }

      let keys = ownerKeysBySender.get(sender);
      if (!keys) {
        if (!create) return null;
        keys = { main: {}, unverifiedPlugin: {}, plugins: new Map() };
        ownerKeysBySender.set(sender, keys);

        const senderKeys = keys;
        let unregisterSenderCleanup = NOOP_UNREGISTER;
        const cleanupSender = () => {
          unregisterSenderCleanup();
          senderCleanupUnsubscribers.delete(unregisterSenderCleanup);
          cancelSenderOwners(sender, senderKeys);
        };
        unregisterSenderCleanup = this.registerStreamOwnerCleanup(
          sender,
          cleanupSender,
        );
        senderCleanupUnsubscribers.add(unregisterSenderCleanup);
      }

      if (channelType === BRIDGE_CHANNEL.MAIN) {
        return keys.main;
      }

      if (!isAuthoritativePluginContext(plugin)) {
        return keys.unverifiedPlugin;
      }

      const identity = plugin.identity;
      if (identity.senderId !== undefined && identity.senderId !== sender.id) {
        return null;
      }

      const pluginKey = plugin.uniqueKey;
      if (!pluginKey) return null;
      let ownerRecord = keys.plugins.get(pluginKey);
      if (!ownerRecord) {
        if (!create) return null;
        ownerRecord = {
          sender,
          keys,
          pluginKey,
          ownerKey: {},
        };
        keys.plugins.set(pluginKey, ownerRecord);
        indexPluginOwner(ownerRecord);
      }
      return ownerRecord.ownerKey;
    };

    runtime = createServerStreamRuntime<
      TReq,
      TChunk,
      WebContents,
      StreamContext<TChunk>["plugin"]
    >({
      eventName,
      portEnabled: true,
      handler,
      buildContext: (request, baseContext) => ({
        ...baseContext,
        sender: request.sender,
        eventName,
        plugin: request.plugin,
      }),
      resolvePort: (request) => {
        const scope: TransportPortScope = request.plugin ? "plugin" : "window";

        // 1. Check unified persistent multiplexed MessagePort when requested via mux portId.
        const muxLookup = request.portId
          ? resolveConfirmedMuxPort(request.sender, scope, request.plugin, request.portId)
          : null;
        if (muxLookup && muxLookup.record.muxChannelTable) {
          const table = muxLookup.record.muxChannelTable;
          if (request.plugin && muxLookup.record.pluginContext?.identity) {
            const identity = muxLookup.record.pluginContext.identity;
            request.plugin = issuePluginSecurityContext(
              {
                name: identity.pluginName,
                pluginInstanceId: identity.pluginInstanceId,
                activationGeneration: identity.activationGeneration,
                key: muxLookup.record.pluginContext.uniqueKey,
              },
              "message-port",
              {
                senderId: request.sender.id,
                portId: muxLookup.portId,
              },
            );
          }

          const staticCid = getStaticChannelId(eventName);
          return {
            portId: muxLookup.portId,
            send: (message: TransportPortEnvelope) => {
              const liveRecord = portRegistry.get(muxLookup.portId);
              if (!liveRecord || !liveRecord.confirmed || !liveRecord.isMux) {
                return false;
              }
              const sid = message.streamId ?? request.streamId;
              const encoded =
                staticCid !== undefined
                  ? { cid: staticCid, ch: undefined as string | undefined }
                  : table.encode(eventName);
              if (message.type === "data") {
                const payload = message.payload as { chunk?: unknown } | undefined;
                const frame: MuxStreamDataFrame = {
                  v: MUX_FRAME_VERSION,
                  t: "s-data",
                  sid,
                  cid: encoded.cid,
                  p: payload?.chunk,
                };
                if (encoded.ch !== undefined) {
                  frame.ch = encoded.ch;
                }
                return postMuxFrame(liveRecord.port, frame);
              }
              if (message.type === "error") {
                const errPayload = message.payload as
                  | { error?: string; code?: string }
                  | undefined;
                const errMessage =
                  errPayload?.error ?? message.error?.message ?? "Stream error";
                const frame: MuxStreamErrorFrame = {
                  v: MUX_FRAME_VERSION,
                  t: "s-err",
                  sid,
                  cid: encoded.cid,
                  err: {
                    message: errMessage,
                    ...(errPayload?.code ? { code: errPayload.code } : {}),
                  },
                };
                if (encoded.ch !== undefined) {
                  frame.ch = encoded.ch;
                }
                return postMuxFrame(liveRecord.port, frame);
              }
              const frame: MuxStreamEndFrame = {
                v: MUX_FRAME_VERSION,
                t: "s-end",
                sid,
                cid: encoded.cid,
              };
              if (encoded.ch !== undefined) {
                frame.ch = encoded.ch;
              }
              return postMuxFrame(liveRecord.port, frame);
            },
          };
        }

        // 2. Legacy per-channel / per-stream MessagePort when channel is allowlisted.
        if (!isPortChannelEnabled(eventName)) {
          return null;
        }
        const portLookup = resolvePortRecord(
          eventName,
          request.sender,
          scope,
          request.plugin?.name,
          request.portId,
          request.plugin,
        );

        if (!portLookup) {
          return null;
        }

        if (request.plugin && portLookup.record.pluginContext?.identity) {
          const identity = portLookup.record.pluginContext.identity;
          request.plugin = issuePluginSecurityContext(
            {
              name: identity.pluginName,
              pluginInstanceId: identity.pluginInstanceId,
              activationGeneration: identity.activationGeneration,
              key: portLookup.record.pluginContext.uniqueKey,
            },
            "message-port",
            {
              senderId: request.sender.id,
              portId: portLookup.portId,
            },
          );
        }

        return {
          portId: portLookup.portId,
          send: (message: TransportPortEnvelope) => {
            const record = portRegistry.get(portLookup.portId);
            if (!record || !record.confirmed) {
              return false;
            }
            return postPortMessage(
              { portId: portLookup.portId, record },
              message,
            );
          },
        };
      },
      sendFallback: (request, name, payload) => {
        try {
          request.sender.send("@main-process-message", {
            code: BRIDGE_SUCCESS_CODE,
            data: payload,
            name,
            header: { status: "request", type: BRIDGE_CHANNEL.MAIN },
          });
        } catch {
          // Ignore send failures (renderer may have been destroyed)
        }
      },
      onHandlerError: (error) => {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        console.error(
          `[TuffTransport] Stream handler error for \"${eventName}\":`,
          errorMessage,
        );
      },
    });

    const unregisterIdentityInvalidation =
      this.keyManager.watchIdentityInvalidated?.((identity) => {
        const ownerRecords = ownerRecordsByPluginKey.get(identity.key);
        if (!ownerRecords) return;
        for (const record of [...ownerRecords]) {
          cancelPluginOwner(record);
        }
      }) ?? NOOP_UNREGISTER;

    const streamDispatcher: RegisteredStreamDispatcher = {
      handleMuxStart: (streamId, payload, sender, plugin, portId) => {
        if (!registered) return;
        const channelType = plugin ? BRIDGE_CHANNEL.PLUGIN : BRIDGE_CHANNEL.MAIN;
        const ownerKey = resolveOwnerKey(channelType, sender, plugin, true);
        if (!streamId || !ownerKey) {
          throw new Error(
            `[TuffTransport] Invalid stream start for \"${eventName}\"`,
          );
        }
        runtime.handleStart({
          streamId,
          ownerKey,
          portId,
          payload: payload as TReq,
          sender,
          plugin,
        });
      },
      handleMuxCancel: (streamId, sender, plugin) => {
        if (!registered || !streamId) return;
        const channelType = plugin ? BRIDGE_CHANNEL.PLUGIN : BRIDGE_CHANNEL.MAIN;
        const ownerKey = resolveOwnerKey(channelType, sender, plugin, false);
        if (!ownerKey) return;
        runtime.handleCancel({ streamId, ownerKey });
      },
      handleMuxStop: (streamId, sender, plugin) => {
        if (!registered || !streamId) return;
        const channelType = plugin ? BRIDGE_CHANNEL.PLUGIN : BRIDGE_CHANNEL.MAIN;
        const ownerKey = resolveOwnerKey(channelType, sender, plugin, false);
        if (!ownerKey) return;
        runtime.handleStop({ streamId, ownerKey });
      },
    };
    this.registeredStreams.set(eventName, streamDispatcher);

    const createStartHandler =
      (channelType: BridgeChannelType) => (data: any) => {
        if (!registered) return;
        const rawPayload = data?.data as
          | {
              streamId?: string;
              __transportPortId?: string;
              [key: string]: any;
            }
          | undefined;
        const streamId = rawPayload?.streamId;
        const portId = rawPayload?.__transportPortId;
        const sender = data?.header?.event?.sender as WebContents | undefined;
        const plugin =
          channelType === BRIDGE_CHANNEL.PLUGIN
            ? this.resolveChannelPluginContext(data)
            : undefined;
        const ownerKey = sender
          ? resolveOwnerKey(channelType, sender, plugin, true)
          : null;

        if (!streamId || !sender || !ownerKey) {
          throw new Error(
            `[TuffTransport] Invalid stream start for \"${eventName}\"`,
          );
        }

        const payload = rawPayload ? { ...rawPayload } : {};
        delete (payload as any).streamId;
        delete (payload as any).__transportPortId;

        runtime.handleStart({
          streamId,
          ownerKey,
          portId,
          payload: payload as TReq,
          sender,
          plugin,
        });
      };

    const createCancelHandler =
      (channelType: BridgeChannelType) => (data: any) => {
        if (!registered) return;
        const rawPayload = data?.data as { streamId?: string } | undefined;
        const streamId = rawPayload?.streamId;
        const sender = data?.header?.event?.sender as WebContents | undefined;
        if (!streamId || !sender) {
          return;
        }

        const plugin =
          channelType === BRIDGE_CHANNEL.PLUGIN
            ? this.resolveChannelPluginContext(data)
            : undefined;
        const ownerKey = resolveOwnerKey(channelType, sender, plugin, false);
        if (!ownerKey) {
          return;
        }

        runtime.handleCancel({ streamId, ownerKey });
      };

    const createStopHandler =
      (channelType: BridgeChannelType) => (data: any) => {
        if (!registered) return;
        const rawPayload = data?.data as { streamId?: string } | undefined;
        const streamId = rawPayload?.streamId;
        const sender = data?.header?.event?.sender as WebContents | undefined;
        if (!streamId || !sender) {
          return;
        }

        const plugin =
          channelType === BRIDGE_CHANNEL.PLUGIN
            ? this.resolveChannelPluginContext(data)
            : undefined;
        const ownerKey = resolveOwnerKey(channelType, sender, plugin, false);
        if (!ownerKey) {
          return;
        }

        runtime.handleStop({ streamId, ownerKey });
      };

    const startHandlerMain = createStartHandler(BRIDGE_CHANNEL.MAIN);
    const cancelHandlerMain = createCancelHandler(BRIDGE_CHANNEL.MAIN);
    const stopHandlerMain = createStopHandler(BRIDGE_CHANNEL.MAIN);
    const startHandlerPlugin = createStartHandler(BRIDGE_CHANNEL.PLUGIN);
    const cancelHandlerPlugin = createCancelHandler(BRIDGE_CHANNEL.PLUGIN);
    const stopHandlerPlugin = createStopHandler(BRIDGE_CHANNEL.PLUGIN);

    const startCleanupMain = this.channel.regChannel(
      BRIDGE_CHANNEL.MAIN,
      startEventName,
      startHandlerMain,
    );
    const cancelCleanupMain = this.channel.regChannel(
      BRIDGE_CHANNEL.MAIN,
      cancelEventName,
      cancelHandlerMain,
    );
    const stopCleanupMain = this.channel.regChannel(
      BRIDGE_CHANNEL.MAIN,
      stopEventName,
      stopHandlerMain,
    );
    // Same gate as `on()`. Covering only `on()` would leave the entire stream surface bound
    // to the plugin channel, which is the half that is easy to miss (#688).
    const pluginFacing = isPluginFacingEvent(eventName);
    const startCleanupPlugin = pluginFacing
      ? this.channel.regChannel(
          BRIDGE_CHANNEL.PLUGIN,
          startEventName,
          startHandlerPlugin,
        )
      : NOOP_UNREGISTER;
    const cancelCleanupPlugin = pluginFacing
      ? this.channel.regChannel(
          BRIDGE_CHANNEL.PLUGIN,
          cancelEventName,
          cancelHandlerPlugin,
        )
      : NOOP_UNREGISTER;
    const stopCleanupPlugin = pluginFacing
      ? this.channel.regChannel(
          BRIDGE_CHANNEL.PLUGIN,
          stopEventName,
          stopHandlerPlugin,
        )
      : NOOP_UNREGISTER;

    return () => {
      if (!registered) return;
      registered = false;
      if (this.registeredStreams.get(eventName) === streamDispatcher) {
        this.registeredStreams.delete(eventName);
      }
      unregisterIdentityInvalidation();
      for (const unregisterSenderCleanup of senderCleanupUnsubscribers) {
        unregisterSenderCleanup();
      }
      senderCleanupUnsubscribers.clear();
      for (const [sender, keys] of [...ownerKeysBySender]) {
        cancelSenderOwners(sender, keys);
      }
      ownerKeysBySender.clear();
      ownerRecordsByPluginKey.clear();
      runtime.dispose();
      startCleanupMain();
      cancelCleanupMain();
      stopCleanupMain();
      startCleanupPlugin();
      cancelCleanupPlugin();
      stopCleanupPlugin();
    };
  }

  async invoke<TReq, TRes>(
    event: TuffEvent<TReq, TRes>,
    payload: TReq,
    context: MainInvokeContext = {},
  ): Promise<TRes> {
    assertTuffEvent(event, "TuffMainTransport.invoke");

    const eventName = event.toEventName();
    const active = unifiedHandlers.get(eventName);
    const handlers = active
      ? [...active].filter((entry) => entry.transport === this)
      : [];
    if (handlers.length === 0) {
      throw new Error(
        `[TuffTransport] No handler registered for "${eventName}"`,
      );
    }

    const sender = context.sender ?? resolveDefaultSender();
    if (!sender) {
      throw new Error(
        `[TuffTransport] Cannot resolve sender for "${eventName}"`,
      );
    }

    const handlerContext: HandlerContext = {
      sender,
      eventName,
      plugin: this.resolveLocalPluginContext(context.plugin),
    };

    let result: unknown;
    for (const entry of handlers) {
      result = await entry.handler(payload as unknown, handlerContext);
    }
    return result as TRes;
  }

  /**
   * Sends a message to a specific window.
   */
  async sendToWindow<TReq, TRes>(
    windowId: number,
    event: TuffEvent<TReq, TRes>,
    payload: TReq,
  ): Promise<TRes> {
    assertTuffEvent(event, "TuffMainTransport.sendToWindow");

    const eventName = event.toEventName();
    const win = electron.BrowserWindow.fromId(windowId);
    if (!win) {
      throw new Error(
        `[TuffTransport] Cannot find BrowserWindow for id=${windowId}`,
      );
    }
    if (isPortChannelEnabled(eventName)) {
      const portLookup = resolvePortRecord(
        eventName,
        win.webContents,
        "window",
      );
      if (portLookup) {
        const portSent = postPortMessage(portLookup, {
          channel: eventName,
          portId: portLookup.portId,
          type: "data",
          payload,
        });
        if (portSent) {
          return undefined as TRes;
        }
      }
    }
    return this.channel.sendTo(win, BRIDGE_CHANNEL.MAIN, eventName, payload);
  }

  /**
   * Broadcasts a message to a specific window (fire-and-forget).
   * Uses the window's persistent multiplexed MessagePort when confirmed,
   * otherwise falls back cleanly to the channel bridge.
   */
  broadcastToWindow<TReq>(
    windowId: number,
    event: TuffEvent<TReq, void>,
    payload: TReq,
  ): void {
    assertTuffEvent(event, "TuffMainTransport.broadcastToWindow");

    const eventName = event.toEventName();
    const win = electron.BrowserWindow.fromId(windowId);
    if (!win) {
      throw new Error(
        `[TuffTransport] Cannot find BrowserWindow for id=${windowId}`,
      );
    }
    const muxLookup = resolveConfirmedMuxPort(win.webContents, "window");
    if (muxLookup && muxLookup.record.muxChannelTable) {
      const { cid, ch } = muxLookup.record.muxChannelTable.encode(eventName);
      const frame: MuxNotifyFrame = {
        v: MUX_FRAME_VERSION,
        t: "notify",
        cid,
      };
      if (ch !== undefined) {
        frame.ch = ch;
      }
      if (payload !== undefined) {
        frame.p = payload;
      }
      if (postMuxFrame(muxLookup.record.port, frame)) {
        return;
      }
    }
    this.channel.broadcastTo(win, BRIDGE_CHANNEL.MAIN, eventName, payload);
  }

  /**
   * Sends a message to a specific WebContents.
   */
  async sendTo<TReq, TRes>(
    webContents:
      | WebContents
      | { webContents?: WebContents | null }
      | null
      | undefined,
    event: TuffEvent<TReq, TRes>,
    payload: TReq,
  ): Promise<TRes> {
    assertTuffEvent(event, "TuffMainTransport.sendTo");

    const eventName = event.toEventName();
    const hostWebContents = (
      webContents as { webContents?: WebContents | null } | null | undefined
    )?.webContents;
    const directWebContents =
      hostWebContents ??
      (typeof (webContents as WebContents | null | undefined)?.send ===
      "function"
        ? (webContents as WebContents)
        : null);
    const targetWebContents = directWebContents;

    if (
      !targetWebContents ||
      typeof targetWebContents.send !== "function" ||
      typeof targetWebContents.isDestroyed !== "function"
    ) {
      throw new Error("[TuffTransport] Invalid target WebContents.");
    }

    if (targetWebContents.isDestroyed()) {
      throw new Error("[TuffTransport] Target WebContents has been destroyed.");
    }

    if (isPortChannelEnabled(eventName)) {
      const portLookup = resolvePortRecord(
        eventName,
        targetWebContents,
        "window",
      );
      if (portLookup) {
        const portSent = postPortMessage(portLookup, {
          channel: eventName,
          portId: portLookup.portId,
          type: "data",
          payload,
        });
        if (portSent) {
          return undefined as TRes;
        }
      }
    }

    return this.channel.sendTo(
      { webContents: targetWebContents } as Electron.BrowserWindow,
      BRIDGE_CHANNEL.MAIN,
      eventName,
      payload,
    );
  }

  /** Owner-directed notification; never resolves a window or plugin recipient by numeric id/name. */
  notifyTo<TReq>(
    webContents: WebContents,
    event: TuffEvent<TReq, void>,
    payload: TReq,
    plugin?: PluginSecurityContext,
  ): boolean {
    assertTuffEvent(event, "TuffMainTransport.notifyTo");
    if (!webContents || webContents.isDestroyed()) return false;
    let activation: PluginActivationIdentity | undefined;
    if (plugin) {
      if (
        !isAuthoritativePluginContext(plugin) ||
        this.notificationRecipients.get(plugin.identity) !== webContents
      ) {
        return false;
      }
      activation = this.resolveActivation(
        this.keyManager.resolveIdentity?.(plugin.uniqueKey),
      );
      if (
        !activation ||
        activation.name !== plugin.name ||
        activation.pluginInstanceId !== plugin.identity.pluginInstanceId ||
        activation.activationGeneration !== plugin.identity.activationGeneration ||
        activation.key !== plugin.uniqueKey
      ) {
        return false;
      }
      const recipient = this.keyManager.resolveSenderIdentity?.(webContents);
      if (
        !recipient &&
        (plugin.identity.authority === "web-contents" ||
          plugin.identity.authority === "message-port")
      ) {
        return false;
      }
      if (recipient && !isSameActivation(recipient, activation)) return false;
    } else if (this.keyManager.resolveSenderIdentity?.(webContents)) {
      return false;
    }

    const eventName = event.toEventName();
    const muxScope: TransportPortScope = activation ? "plugin" : "window";
    const muxLookup = resolveConfirmedMuxPort(webContents, muxScope, plugin);
    if (muxLookup && muxLookup.record.muxChannelTable) {
      const { cid, ch } = muxLookup.record.muxChannelTable.encode(eventName);
      const frame: MuxNotifyFrame = {
        v: MUX_FRAME_VERSION,
        t: "notify",
        cid,
      };
      if (ch !== undefined) {
        frame.ch = ch;
      }
      if (payload !== undefined) {
        frame.p = payload;
      }
      if (postMuxFrame(muxLookup.record.port, frame)) {
        return true;
      }
    }

    this.channel.broadcastTo(
      { webContents } as Electron.BrowserWindow,
      activation ? BRIDGE_CHANNEL.PLUGIN : BRIDGE_CHANNEL.MAIN,
      eventName,
      payload,
      activation,
    );
    return true;
  }

  /**
   * Sends a message to a plugin's renderer.
   */
  async sendToPlugin<TReq, TRes>(
    pluginName: string,
    event: TuffEvent<TReq, TRes>,
    payload: TReq,
  ): Promise<TRes> {
    assertTuffEvent(event, "TuffMainTransport.sendToPlugin");

    const eventName = event.toEventName();
    return this.channel.sendPlugin(pluginName, eventName, payload);
  }

  /**
   * Sends a message to the main window only (fire-and-forget), despite the name: CoreBox, the
   * OmniPanel and other windows do not receive it. Reach those with `broadcastToWindow`.
   */
  broadcast<TReq>(event: TuffEvent<TReq, void>, payload: TReq): void {
    assertTuffEvent(event, "TuffMainTransport.broadcast");

    const eventName = event.toEventName();
    this.channel.broadcast(BRIDGE_CHANNEL.MAIN, eventName, payload);
  }

  /**
   * Broadcasts a message to a specific plugin's renderer (fire-and-forget).
   */
  broadcastPlugin<TReq>(
    pluginName: string,
    event: TuffEvent<TReq, void> | string,
    payload: TReq,
  ): void {
    let eventName: string;

    if (typeof event === "string") {
      eventName = event;
    } else {
      assertTuffEvent(event, "TuffMainTransport.broadcastPlugin");
      eventName = event.toEventName();
    }

    this.channel.broadcastPlugin(pluginName, eventName, payload);
  }
}
