import { CatalogContractError, CATALOG_ERROR_CODES } from "./catalog";

export const APP_PRIOR_CATALOG_MAX_MANIFEST_BYTES = 16 * 1024;
export const APP_PRIOR_CATALOG_MAX_PACK_BYTES = 512 * 1024;
export const APP_PRIOR_CATALOG_MAX_ENTRIES = 2_000;

export const APP_PRIOR_CATALOG_PUBLIC_MIRRORS = [
  "https://cdn.tuff.tagzxia.com/catalog/app-prior/v1",
  "https://cdn.jsdelivr.net/gh/talex-touch/tuff-app-catalog@dist/v1",
  "https://raw.githubusercontent.com/talex-touch/tuff-app-catalog/dist/v1",
] as const;

const ID_PATTERN = /^app\.[a-z0-9_-]+\.[a-z0-9_-]+$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const REVISION_PATTERN = /^\d{4}-\d{2}$/;

export interface AppPriorCatalogIdentifiersV1 {
  darwin?: { bundleIds?: readonly string[]; appNames?: readonly string[] };
  win32?: { aumids?: readonly string[]; executables?: readonly string[]; shortcutNames?: readonly string[] };
  linux?: { desktopIds?: readonly string[]; binaries?: readonly string[] };
  commonNeedles?: readonly string[];
  excludeNeedles?: readonly string[];
}

export interface AppPriorCatalogWeightsV1 {
  globalBase: number;
  platforms: Readonly<Partial<Record<string, number>>>;
  regions?: Readonly<Partial<Record<string, number>>>;
  personas?: Readonly<Partial<Record<string, number>>>;
}

export interface AppPriorCatalogPackEntryV1 {
  id: string;
  canonicalName: string;
  categories: readonly string[];
  identifiers: AppPriorCatalogIdentifiersV1;
  aliases: { common: readonly string[]; zh?: readonly string[]; ja?: readonly string[]; ko?: readonly string[] };
  weights: AppPriorCatalogWeightsV1;
  contextTags?: readonly string[];
  status?: "active" | "deprecated";
  replacedBy?: string;
}

export interface AppPriorCatalogPackV1 {
  contractVersion: 1;
  type: "app-prior-catalog";
  packId: string;
  version: string;
  catalogVersion: number;
  schemaVersion: 1;
  revision: string;
  lastReviewedAt: string;
  reviewCycleDays: number;
  nextReviewDueAt: string;
  createdAt: string;
  entries: readonly AppPriorCatalogPackEntryV1[];
}

export type AppPriorCatalogWirePackV1 = AppPriorCatalogPackV1;

export function normalizeAppPriorCatalogPack(value: unknown): AppPriorCatalogPackV1 {
  const record = requireRecord(value, "Catalog pack must be an object");
  assertKeys(record, [
    "contractVersion", "type", "packId", "version", "catalogVersion", "schemaVersion",
    "revision", "lastReviewedAt", "reviewCycleDays", "nextReviewDueAt", "createdAt", "entries",
  ]);
  requireLiteral(record.contractVersion, 1, "Unsupported catalog contract version");
  requireLiteral(record.type, "app-prior-catalog", "Unsupported catalog pack type");
  requireLiteral(record.schemaVersion, 1, "Unsupported catalog schema version");
  const catalogVersion = requireInteger(record.catalogVersion, 1, Number.MAX_SAFE_INTEGER, "catalogVersion");
  const reviewCycleDays = requireInteger(record.reviewCycleDays, 1, 365, "reviewCycleDays");
  const entriesValue = record.entries;
  if (!Array.isArray(entriesValue) || entriesValue.length > APP_PRIOR_CATALOG_MAX_ENTRIES) {
    fail(entriesValue === undefined ? "entries is required" : "Catalog entry count exceeds the supported limit");
  }
  const ids = new Set<string>();
  const entries = entriesValue.map((entry) => {
    const normalized = normalizeEntry(entry);
    if (ids.has(normalized.id)) fail("Catalog contains a duplicate entry id");
    ids.add(normalized.id);
    return normalized;
  });
  return Object.freeze({
    contractVersion: 1,
    type: "app-prior-catalog",
    packId: requireString(record.packId, "packId"),
    version: requireString(record.version, "version"),
    catalogVersion,
    schemaVersion: 1,
    revision: requirePattern(record.revision, REVISION_PATTERN, "revision"),
    lastReviewedAt: requirePattern(record.lastReviewedAt, DATE_PATTERN, "lastReviewedAt"),
    reviewCycleDays,
    nextReviewDueAt: requirePattern(record.nextReviewDueAt, DATE_PATTERN, "nextReviewDueAt"),
    createdAt: requirePattern(record.createdAt, UTC_TIMESTAMP_PATTERN, "createdAt"),
    entries: Object.freeze(entries),
  });
}

export const normalizeAppPriorCatalogWirePack = normalizeAppPriorCatalogPack;

export function parseAppPriorCatalogPackBytes(bytes: Uint8Array): AppPriorCatalogPackV1 {
  if (bytes.byteLength > APP_PRIOR_CATALOG_MAX_PACK_BYTES) {
    throw new CatalogContractError(CATALOG_ERROR_CODES.payloadTooLarge, "App prior catalog pack exceeds the supported byte limit");
  }
  try {
    return normalizeAppPriorCatalogPack(JSON.parse(new TextDecoder().decode(bytes)));
  } catch (error) {
    if (error instanceof CatalogContractError) throw error;
    throw new CatalogContractError(CATALOG_ERROR_CODES.packInvalid, "App prior catalog pack is invalid JSON");
  }
}

export function serializeAppPriorCatalogPack(pack: AppPriorCatalogPackV1): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(normalizeAppPriorCatalogPack(pack)));
}

export function buildAppPriorCatalogManifestUrl(mirrorBase: string): string {
  return `${mirrorBase.replace(/\/+$/, "")}/latest.json`;
}

export function buildAppPriorCatalogPackUrl(mirrorBase: string, version: string, payloadSha256: string): string {
  return `${mirrorBase.replace(/\/+$/, "")}/packs/${encodeURIComponent(version)}/${encodeURIComponent(payloadSha256)}.json`;
}

export function selectEffectiveAppPriorPack<T extends Pick<AppPriorCatalogPackV1, 'catalogVersion' | 'schemaVersion'>>(
  builtinPack: T,
  storedActivePack: T | null
): T {
  if (!storedActivePack || storedActivePack.schemaVersion !== builtinPack.schemaVersion) return builtinPack;
  return storedActivePack.catalogVersion > builtinPack.catalogVersion ? storedActivePack : builtinPack;
}

function normalizeEntry(value: unknown): AppPriorCatalogPackEntryV1 {
  const record = requireRecord(value, "Catalog entry must be an object");
  assertKeys(record, ["id", "canonicalName", "categories", "identifiers", "aliases", "weights", "contextTags", "status", "replacedBy"]);
  const categories = requireStringArray(record.categories, "categories", true);
  const aliasesRecord = requireRecord(record.aliases, "aliases");
  assertKeys(aliasesRecord, ["common", "zh", "ja", "ko"]);
  const aliases = { common: requireStringArray(aliasesRecord.common, "aliases.common", true) } as AppPriorCatalogPackEntryV1["aliases"];
  for (const locale of ["zh", "ja", "ko"] as const) {
    if (aliasesRecord[locale] !== undefined) aliases[locale] = requireStringArray(aliasesRecord[locale], `aliases.${locale}`, false);
  }
  const normalized: AppPriorCatalogPackEntryV1 = {
    id: requirePattern(record.id, ID_PATTERN, "id"),
    canonicalName: requireString(record.canonicalName, "canonicalName"),
    categories,
    identifiers: normalizeIdentifiers(record.identifiers),
    aliases,
    weights: normalizeWeights(record.weights),
  };
  if (record.contextTags !== undefined) normalized.contextTags = requireStringArray(record.contextTags, "contextTags", false);
  if (record.status !== undefined) {
    if (record.status !== "active" && record.status !== "deprecated") fail("status is invalid");
    normalized.status = record.status;
  }
  if (record.replacedBy !== undefined) normalized.replacedBy = requirePattern(record.replacedBy, ID_PATTERN, "replacedBy");
  return Object.freeze(normalized);
}

function normalizeIdentifiers(value: unknown): AppPriorCatalogIdentifiersV1 {
  const record = requireRecord(value, "identifiers");
  assertKeys(record, ["darwin", "win32", "linux", "commonNeedles", "excludeNeedles"]);
  const result: AppPriorCatalogIdentifiersV1 = {};
  for (const platform of ["darwin", "win32", "linux"] as const) {
    if (record[platform] === undefined) continue;
    const platformRecord = requireRecord(record[platform], `identifiers.${platform}`);
    const keys = platform === "darwin" ? ["bundleIds", "appNames"] : platform === "win32" ? ["aumids", "executables", "shortcutNames"] : ["desktopIds", "binaries"];
    assertKeys(platformRecord, keys);
    const normalized: Record<string, readonly string[]> = {};
    for (const key of keys) if (platformRecord[key] !== undefined) normalized[key] = requireStringArray(platformRecord[key], `identifiers.${platform}.${key}`, false);
    result[platform] = normalized;
  }
  if (record.commonNeedles !== undefined) result.commonNeedles = requireStringArray(record.commonNeedles, "commonNeedles", false);
  if (record.excludeNeedles !== undefined) result.excludeNeedles = requireStringArray(record.excludeNeedles, "excludeNeedles", false);
  return Object.freeze(result);
}

function normalizeWeights(value: unknown): AppPriorCatalogWeightsV1 {
  const record = requireRecord(value, "weights");
  assertKeys(record, ["globalBase", "platforms", "regions", "personas"]);
  const result: AppPriorCatalogWeightsV1 = { globalBase: requireWeight(record.globalBase, "globalBase"), platforms: normalizeWeightMap(record.platforms, "platforms") };
  if (record.regions !== undefined) result.regions = normalizeWeightMap(record.regions, "regions");
  if (record.personas !== undefined) result.personas = normalizeWeightMap(record.personas, "personas");
  return Object.freeze(result);
}

function normalizeWeightMap(value: unknown, name: string): Readonly<Partial<Record<string, number>>> {
  const record = requireRecord(value, name);
  const entries: Array<[string, number]> = [];
  for (const [key, numberValue] of Object.entries(record)) {
    if (numberValue === undefined) continue;
    entries.push([requireString(key, `${name} key`), requireWeight(numberValue, `${name}.${key}`)]);
  }
  return Object.freeze(Object.fromEntries(entries));
}

function requireRecord(value: unknown, name: string): Record<string, any> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail(`${name} must be an object`);
  return value as Record<string, any>;
}

function assertKeys(record: Record<string, any>, keys: readonly string[]): void {
  if (Object.keys(record).some((key) => !keys.includes(key))) fail("Catalog contains an unknown field");
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) fail(`${name} is invalid`);
  return value;
}

function requirePattern(value: unknown, pattern: RegExp, name: string): string {
  const result = requireString(value, name);
  if (!pattern.test(result)) fail(`${name} is invalid`);
  return result;
}

function requireStringArray(value: unknown, name: string, nonEmpty: boolean): readonly string[] {
  if (!Array.isArray(value) || (nonEmpty && value.length === 0)) fail(`${name} is invalid`);
  return Object.freeze(value.map((item) => requireString(item, name)));
}

function requireWeight(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) fail(`${name} is invalid`);
  return value;
}

function requireInteger(value: unknown, minimum: number, maximum: number, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) fail(`${name} is invalid`);
  return value;
}

function requireLiteral(value: unknown, expected: unknown, message: string): void {
  if (value !== expected) fail(message);
}

function fail(message: string): never {
  throw new CatalogContractError(CATALOG_ERROR_CODES.packInvalid, message);
}
