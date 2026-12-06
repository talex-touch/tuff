import { describe, expect, it } from "vitest";
import {
  fileFilterService,
  rebasePathForExplicitWatchRoot,
} from "../common/file-filter-service";
import { createScanOptions } from "../common/file-scan-utils";

const portableScanOptions = createScanOptions({
  enableSystemPathFilter: false,
  enableDevPathFilter: false,
  enableCachePathFilter: false,
  enablePhotosLibraryFilter: false,
});

describe("FileFilterService", () => {
  it("hides high-confidence application metadata from ordinary search", () => {
    expect(
      fileFilterService.getSearchExclusionReason({
        path: "/Users/demo/Music/Library.tvdb",
      }),
    ).toBe("internal-database");
    expect(
      fileFilterService.getSearchExclusionReason({
        path: "/Users/demo/Music/Genius.itdb",
      }),
    ).toBe("internal-database");
    expect(
      fileFilterService.getSearchExclusionReason({
        path: "/Users/demo/Music/Media.localized",
      }),
    ).not.toBeNull();
    expect(
      fileFilterService.getSearchExclusionReason({
        path: "C:\\Users\\demo\\Desktop\\desktop.ini",
      }),
    ).toBe("system-metadata");
  });

  it("hides bundle interiors without over-matching similar user names", () => {
    expect(
      fileFilterService.getSearchExclusionReason({
        path: "/Users/demo/Music/Music Library.musiclibrary/Genius.itdb",
      }),
    ).toBe("bundle-internal");
    expect(
      fileFilterService.getTraversalExclusionReason(
        "/Users/demo/Music/Automatically Add to Music.localized",
        portableScanOptions,
      ),
    ).toBe("bundle-internal");
    expect(
      fileFilterService.getSearchExclusionReason({
        path: "/Users/demo/Documents/musiclibrary-notes.txt",
      }),
    ).toBeNull();
    expect(
      fileFilterService.getSearchExclusionReason({
        path: "/Users/demo/Documents/My.app.backup/readme.txt",
      }),
    ).toBeNull();
  });

  it("keeps ordinary archives and screenshots visible and indexable", () => {
    for (const path of [
      "/Users/demo/Downloads/WeTypeInstaller_3000.zip",
      "/Users/demo/Pictures/PixPin_2026-07-14.png",
      "/Users/demo/Pictures/Screenshot 2026-07-13.jpg",
    ]) {
      expect(fileFilterService.getSearchExclusionReason({ path })).toBeNull();
      expect(
        fileFilterService.getIndexExclusionReason(
          { path },
          portableScanOptions,
        ),
      ).toBeNull();
    }
  });

  it("lets manual indexing bypass unsupported extensions but not hard metadata", () => {
    expect(
      fileFilterService.getManualIndexExclusionReason({
        path: "/Users/demo/Documents/README",
      }),
    ).toBeNull();
    expect(
      fileFilterService.getManualIndexExclusionReason({
        path: "/Users/demo/Downloads/Installer.dmg",
      }),
    ).toBeNull();
    expect(
      fileFilterService.getManualIndexExclusionReason({
        path: "/Users/demo/Music/Library.tvdb",
      }),
    ).toBe("internal-database");
    expect(
      fileFilterService.getManualIndexExclusionReason({
        path: "/Users/demo/Documents/cache.db",
      }),
    ).toBe("internal-database");
  });

  it("filters typed file items while preserving user and virtual results", () => {
    const visible = fileFilterService.filterSearchItems([
      {
        id: "internal",
        meta: { file: { path: "/Users/demo/Music/Genius.itdb" } },
      },
      {
        id: "screenshot",
        meta: { file: { path: "/Users/demo/Pictures/Screenshot.png" } },
      },
      {
        id: "virtual-shell-entry",
      },
    ]);

    expect(visible.map((item) => item.id)).toEqual([
      "screenshot",
      "virtual-shell-entry",
    ]);
  });

  it("exempts ancestor system/temp segments above an explicit watch root while enforcing rules below it", () => {
    const tempRoots = [
      "/tmp/tuff-split-evidence/home",
      "/private/tmp/tuff-split-evidence/home",
      ...(process.platform !== "win32"
        ? ["/var/folders/ab/cd/T/tuff-split-evidence/home"]
        : []),
    ];
    for (const watchRoot of tempRoots) {
      const options = { watchRoot };
      const docDir = `${watchRoot}/Documents`;
      const docFile = `${docDir}/tuffsplitevidencealpha.txt`;

      expect(rebasePathForExplicitWatchRoot(docDir, watchRoot)).toBe(
        "/__tuff_watch_root__/Documents",
      );
      expect(
        fileFilterService.getTraversalExclusionReason(watchRoot, options),
      ).toBeNull();
      expect(
        fileFilterService.getTraversalExclusionReason(docDir, options),
      ).toBeNull();
      expect(
        fileFilterService.getIndexExclusionReason({ path: docFile }, options),
      ).toBeNull();
      expect(
        fileFilterService.getSearchExclusionReason({ path: docFile }, options),
      ).toBeNull();

      // Exclusions below the explicit root remain enforced.
      expect(
        fileFilterService.getIndexExclusionReason(
          { path: `${watchRoot}/node_modules/pkg/index.js` },
          options,
        ),
      ).toBe("development-path");
      expect(
        fileFilterService.getTraversalExclusionReason(
          `${watchRoot}/.hidden-dir`,
          options,
        ),
      ).toBe("hidden-name");
      expect(
        fileFilterService.getSearchExclusionReason(
          { path: `${watchRoot}/Tool.app/Contents/notes.txt` },
          options,
        ),
      ).toBe("bundle-internal");
      expect(
        fileFilterService.getSearchExclusionReason(
          { path: `${watchRoot}/Documents/.DS_Store` },
          options,
        ),
      ).toBe("hidden-name");
      expect(
        fileFilterService.getSearchExclusionReason(
          { path: `${watchRoot}/Documents/desktop.ini` },
          options,
        ),
      ).toBe("system-metadata");
    }

    // Paths outside the explicit watch root (including sibling prefix collisions) are never rebased.
    expect(
      rebasePathForExplicitWatchRoot(
        "/private/tmp/other/doc.txt",
        "/private/tmp/tuff-split-evidence/home",
      ),
    ).toBe("/private/tmp/other/doc.txt");
    expect(rebasePathForExplicitWatchRoot("/tmp/ab/doc.txt", "/tmp/a")).toBe(
      "/tmp/ab/doc.txt",
    );
    if (process.platform !== "win32") {
      expect(
        fileFilterService.getIndexExclusionReason(
          { path: "/tmp/other/doc.txt" },
          { watchRoot: "/tmp/tuff-split-evidence/home" },
        ),
      ).toBe("system-path");
    }
    if (process.platform === "darwin") {
      expect(
        fileFilterService.getIndexExclusionReason(
          { path: "/private/tmp/other/doc.txt" },
          { watchRoot: "/private/tmp/tuff-split-evidence/home" },
        ),
      ).toBe("system-path");
    }

    // Trailing slashes on explicit temp watch roots still rebase cleanly.
    expect(
      rebasePathForExplicitWatchRoot("/tmp/a/Documents/doc.txt", "/tmp/a/"),
    ).toBe("/__tuff_watch_root__/Documents/doc.txt");

    // customExcludePaths still matches raw paths before rebasing.
    const explicitRoot = "/private/tmp/tuff-split-evidence/home";
    const excludedDocs = `${explicitRoot}/Documents`;
    expect(
      fileFilterService.getTraversalExclusionReason(excludedDocs, {
        watchRoot: explicitRoot,
        customExcludePaths: new Set([excludedDocs]),
      }),
    ).toBe("excluded-path");
    expect(
      fileFilterService.getIndexExclusionReason(
        { path: `${excludedDocs}/doc.txt` },
        {
          watchRoot: explicitRoot,
          customExcludePaths: new Set([excludedDocs]),
        },
      ),
    ).toBe("excluded-path");

    // Real user homes (POSIX & Windows, including repeated trailing backslashes) are untouched.
    const realHome = "/Users/alice";
    expect(
      rebasePathForExplicitWatchRoot(
        `${realHome}/Library/Caches/note.txt`,
        realHome,
      ),
    ).toBe(`${realHome}/Library/Caches/note.txt`);
    expect(
      rebasePathForExplicitWatchRoot(
        `${realHome}/Documents/report.md`,
        `${realHome}/Documents`,
      ),
    ).toBe(`${realHome}/Documents/report.md`);
    expect(
      rebasePathForExplicitWatchRoot(
        "C:\\Users\\alice\\Documents\\report.md",
        "C:\\Users\\alice",
      ),
    ).toBe("C:\\Users\\alice\\Documents\\report.md");
    expect(
      rebasePathForExplicitWatchRoot(
        "C:\\Users\\alice\\Documents\\report.md",
        "C:\\Users\\alice\\\\",
      ),
    ).toBe("C:\\Users\\alice\\Documents\\report.md");
    if (process.platform === "darwin") {
      expect(
        fileFilterService.getIndexExclusionReason(
          { path: `${realHome}/Library/Caches/note.txt` },
          { watchRoot: realHome },
        ),
      ).toBe("system-path");
      expect(
        fileFilterService.getSearchExclusionReason(
          { path: `${realHome}/Library/Caches/note.txt` },
          { watchRoot: realHome },
        ),
      ).toBe("system-path");
    }
    expect(
      fileFilterService.getIndexExclusionReason(
        { path: `${realHome}/go/pkg/mod/foo.go` },
        { watchRoot: realHome },
      ),
    ).toBe("cache-path");
    expect(
      fileFilterService.getIndexExclusionReason(
        { path: `${realHome}/OrbStack/vm/disk.txt` },
        { watchRoot: realHome },
      ),
    ).toBe("cache-path");
    expect(
      fileFilterService.getIndexExclusionReason(
        { path: `${realHome}/workspace/node_modules/pkg/index.js` },
        { watchRoot: realHome },
      ),
    ).toBe("development-path");
    expect(
      fileFilterService.getSearchExclusionReason(
        { path: `${realHome}/Library/Mobile Documents/com~apple~CloudDocs/doc.pdf` },
        { watchRoot: realHome },
      ),
    ).toBeNull();
  });
});
