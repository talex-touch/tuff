import { describe, expect, it } from "vitest";
import {
  APP_PRIOR_CATALOG_MAX_PACK_BYTES,
  buildAppPriorCatalogPackUrl,
  normalizeAppPriorCatalogPack,
  parseAppPriorCatalogPackBytes,
  selectEffectiveAppPriorPack,
  serializeAppPriorCatalogPack,
  type AppPriorCatalogPackV1,
} from "../../i18n/app-prior-catalog-pack";

function validPack(
  overrides: Partial<AppPriorCatalogPackV1> = {},
): AppPriorCatalogPackV1 {
  return {
    contractVersion: 1,
    type: "app-prior-catalog",
    packId: "official.app-prior",
    version: "2026-12",
    catalogVersion: 12,
    schemaVersion: 1,
    revision: "2026-12",
    lastReviewedAt: "2026-12-01",
    reviewCycleDays: 30,
    nextReviewDueAt: "2026-12-31",
    createdAt: "2026-12-01T00:00:00.000Z",
    entries: [
      {
        id: "app.productivity.notes",
        canonicalName: "Notes",
        categories: ["productivity"],
        identifiers: { darwin: { bundleIds: ["com.example.notes"] } },
        aliases: { common: ["notes"] },
        weights: { globalBase: 80, platforms: { darwin: 90 } },
      },
    ],
    ...overrides,
  };
}

describe("App prior catalog pack", () => {
  it("normalizes, serializes, and parses the strict wire contract", () => {
    const pack = normalizeAppPriorCatalogPack(validPack());
    expect(parseAppPriorCatalogPackBytes(serializeAppPriorCatalogPack(pack))).toEqual(pack);
  });

  it("rejects invalid ids and out-of-range weights", () => {
    expect(() => normalizeAppPriorCatalogPack(validPack({ entries: [{ ...validPack().entries[0], id: "notes" }] }))).toThrow();
    expect(() => normalizeAppPriorCatalogPack(validPack({ entries: [{ ...validPack().entries[0], weights: { globalBase: 101, platforms: {} } }] }))).toThrow();
  });

  it("selects the higher catalog version and derives content-addressed URLs", () => {
    const builtin = validPack({ catalogVersion: 12 });
    const remote = validPack({ catalogVersion: 13 });
    expect(selectEffectiveAppPriorPack(builtin, remote)).toBe(remote);
    expect(buildAppPriorCatalogPackUrl("https://cdn.example/v1/", "2026/12", "a".repeat(64))).toBe(
      `https://cdn.example/v1/packs/2026%2F12/${"a".repeat(64)}.json`,
    );
  });

  it("enforces the pack byte bound", () => {
    expect(() => parseAppPriorCatalogPackBytes(new Uint8Array(APP_PRIOR_CATALOG_MAX_PACK_BYTES + 1))).toThrow();
  });
});
