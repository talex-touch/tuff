import { getEnv } from "../../env";
import { AppEvents, ClipboardEvents, CoreBoxEvents } from "../events";
import { TRANSPORT_MUX_CHANNEL } from "./constants";

const PORT_CHANNELS_ENV = "TALEX_TRANSPORT_PORT_CHANNELS";

// Reserve per-stream on-demand Port upgrades for long-lived subscriptions so short
// search sessions never stall waiting for a fresh 3-step per-stream handshake when
// the persistent multiplexed MessagePort (`TRANSPORT_MUX_CHANNEL`) has not opened yet.
// Once a WebContents's single persistent mux port is active, ALL channels and streams
// (including `core-box:search:session` and AI streams) multiplex over it at zero RTT.
const DEFAULT_PORT_CHANNELS = new Set<string>([
  ClipboardEvents.change.toEventName(),
  AppEvents.fileIndex.progress.toEventName(),
  CoreBoxEvents.search.indexCommitted.toEventName(),
]);

let cachedRaw: string | undefined;
let cachedAllowlist: ReadonlySet<string> | null = null;

function parsePortChannels(raw: string): ReadonlySet<string> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return new Set();
  }
  const entries = trimmed
    .split(/[,;\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  return new Set(entries);
}

export function resolvePortChannelAllowlist(): ReadonlySet<string> {
  const raw = getEnv(PORT_CHANNELS_ENV);
  if (cachedAllowlist && raw === cachedRaw) {
    return cachedAllowlist;
  }
  cachedRaw = raw;
  cachedAllowlist =
    raw === undefined ? DEFAULT_PORT_CHANNELS : parsePortChannels(raw);
  return cachedAllowlist;
}

/**
 * Whether the unified persistent multiplexed MessagePort (`transport:mux:v1`) is enabled.
 * Enabled by default unless `TALEX_TRANSPORT_PORT_CHANNELS` is explicitly blank / disabled.
 */
export function isMuxPortEnabled(): boolean {
  const raw = getEnv(PORT_CHANNELS_ENV);
  if (raw === undefined) {
    return true;
  }
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized === "0" || normalized === "false" || normalized === "none" || normalized === "off") {
    return false;
  }
  return true;
}

export function isPortChannelEnabled(channel: string): boolean {
  if (channel === TRANSPORT_MUX_CHANNEL) {
    return isMuxPortEnabled();
  }
  const allowlist = resolvePortChannelAllowlist();
  return allowlist.has(channel) || allowlist.has("all") || allowlist.has("*");
}
