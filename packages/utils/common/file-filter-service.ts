import type { FileScanOptions } from "./file-scan-constants";
import {
  BLACKLISTED_BUNDLE_SUFFIXES,
  BLACKLISTED_EXTENSIONS,
  BLACKLISTED_FILE_PREFIXES,
  BLACKLISTED_FILE_SUFFIXES,
  CONTEXT_DEPENDENT_BLACKLISTED_DIRS,
  DATABASE_FILE_EXTENSIONS,
  DEFAULT_SCAN_OPTIONS,
  DEV_BLACKLISTED_DIRS,
  INTERNAL_DATABASE_FILE_EXTENSIONS,
  PATH_PATTERNS,
  PHOTOS_LIBRARY_CONFIG,
  PROJECT_MARKER_ENTRIES,
  PROJECT_MARKER_SUFFIXES,
  SEARCH_HIDDEN_FILE_EXTENSIONS,
  SYSTEM_BLACKLISTED_DIRS,
  SYSTEM_METADATA_FILE_NAMES,
  SYSTEM_METADATA_FILE_PREFIXES,
  TEMP_BLACKLISTED_DIRS,
} from "./file-scan-constants";

export type FileFilterReason =
  | "hidden-name"
  | "temporary-name"
  | "system-metadata"
  | "internal-database"
  | "bundle-internal"
  | "system-path"
  | "development-path"
  | "cache-path"
  | "excluded-path"
  | "unsupported-extension";

export interface FileFilterTarget {
  path: string;
  name?: string;
  extension?: string | null;
  isDirectory?: boolean;
}

/**
 * What the caller knows about the directory it is asking about, beyond the path itself (#1727).
 *
 * Only the traversal can fill this in, and only because it has already read the parent directory.
 * Everything else — index upserts, manual adds, the file-level containing-path check — passes
 * nothing and keeps the stricter pre-#1727 behaviour.
 */
export interface TraversalContext {
  /**
   * Entry names of the directory containing the path being classified, i.e. its siblings.
   *
   * Present-but-empty is a real answer ("read it, found nothing"); `undefined` means the caller
   * never looked, which is why the two cannot be collapsed.
   */
  siblingNames?: readonly string[];
  /**
   * The parent or a folder above it holds a project marker, a home directory never counting (see
   * {@link FileFilterService.isInsideProject}). Siblings only answer for the parent, while the
   * build output of a monorepo package (`packages/x/dist`) or of an app folder (`web/out`) sits
   * below a project whose marker is further up. On 2026-10-20, 761 of the 844 files a
   * sibling-only check admitted from ordinary-word folders under one workspace folder were such
   * output.
   */
  insideProject?: boolean;
  /**
   * A walk has already classified every directory above the path with its siblings in hand, so
   * the context-dependent names (`build`, `tmp`, …) were decided there. Without the sibling list
   * they could only get the strict answer here, so they are left alone; every other rule still
   * applies, to every ancestor.
   */
  contextDependentNamesDecided?: boolean;
}

export interface FileSearchItemLike {
  meta?: {
    file?: {
      path: string;
      extension?: string;
      isDir?: boolean;
    };
  };
}

const LOWERCASE_BUNDLE_SUFFIXES = lowerCaseSet(BLACKLISTED_BUNDLE_SUFFIXES);
const LOWERCASE_DATABASE_EXTENSIONS = lowerCaseSet(DATABASE_FILE_EXTENSIONS);
const LOWERCASE_DEV_DIRS = lowerCaseSet(DEV_BLACKLISTED_DIRS);
const LOWERCASE_INTERNAL_DATABASE_EXTENSIONS = lowerCaseSet(
  INTERNAL_DATABASE_FILE_EXTENSIONS,
);
const LOWERCASE_SYSTEM_DIRS = lowerCaseSet(SYSTEM_BLACKLISTED_DIRS);
const LOWERCASE_TEMP_DIRS = lowerCaseSet(TEMP_BLACKLISTED_DIRS);
const LOWERCASE_CONTEXT_DEPENDENT_DIRS = lowerCaseSet(
  CONTEXT_DEPENDENT_BLACKLISTED_DIRS,
);

/**
 * The system names that sit under a home directory instead of the filesystem root.
 *
 * Intersected with the platform's own list rather than written out, so a Linux user's
 * `/home/me/Library` stays indexed -- `Library` is only a system location where the platform says
 * it is. On Linux the intersection is empty, which is the correct answer, not a gap.
 */
const HOME_ANCHORED_SYSTEM_DIRS = new Set(
  ["library", "appdata", "localappdata"].filter((name) =>
    LOWERCASE_SYSTEM_DIRS.has(name),
  ),
);

/**
 * Toolchain caches that sit directly under a home directory without a dot prefix, as lowercase
 * segment paths relative to the home directory. A rule matches the directory it names and every
 * directory below it.
 *
 * These are not document folders, and they are large: on the 2026-09-26 dev profile `~/go/pkg`
 * (Go's module cache and build artefacts) held 222,047 of the 276,277 indexed files, and
 * `~/OrbStack` is a mount of virtual-machine filesystems. Neither is caught by the leaf-name lists
 * (`go`, `pkg`, `mod`, `orbstack` are ordinary words) nor by the dot-prefix rule.
 */
const HOME_ANCHORED_TOOLCHAIN_PATHS: ReadonlyArray<readonly string[]> = [
  ["go", "pkg"],
  ["orbstack"],
];
const LOWERCASE_SYSTEM_METADATA_NAMES = lowerCaseSet(
  SYSTEM_METADATA_FILE_NAMES,
);
const LOWERCASE_SEARCH_HIDDEN_EXTENSIONS = lowerCaseSet(
  SEARCH_HIDDEN_FILE_EXTENSIONS,
);
const WATCH_ROOT_REBASE_SENTINEL = "/__tuff_watch_root__";

function lowerCaseSet(values: ReadonlySet<string>): ReadonlySet<string> {
  return new Set(Array.from(values, (value) => value.toLowerCase()));
}

function normalizePath(value: string): string {
  return value.trim().replace(/\\/g, "/");
}

function trimTrailingSlash(normalized: string): string {
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

function pathSegments(value: string): string[] {
  return normalizePath(value).split("/").filter(Boolean);
}

function isWatchRootAncestorExcluded(rawWatchRoot: string): boolean {
  const trimmed = rawWatchRoot.trim();
  if (!trimmed) return false;
  const normalized = trimTrailingSlash(normalizePath(trimmed));
  const segments = pathSegments(normalized);
  if (segments.length === 0) return false;
  const lowerLeaf = (segments.at(-1) ?? "").toLowerCase();
  if (
    isFilesystemRootChild(normalized, segments) &&
    LOWERCASE_SYSTEM_DIRS.has(lowerLeaf)
  ) {
    return true;
  }
  const normalizedWithSlash = normalized.endsWith("/")
    ? normalized
    : `${normalized}/`;
  const trimmedNoTrailing = trimmed.replace(/[\\/]+$/, "");
  const rawWithSep = `${trimmedNoTrailing}${trimmed.includes("\\") ? "\\" : "/"}`;
  const candidates =
    rawWithSep === normalizedWithSlash
      ? [normalizedWithSlash]
      : [rawWithSep, normalizedWithSlash];
  return candidates.some(
    (candidate) =>
      matchesPattern(candidate, PATH_PATTERNS.SYSTEM_PATHS) ||
      matchesPattern(candidate, PATH_PATTERNS.CACHE_PATHS) ||
      matchesPattern(candidate, PATH_PATTERNS.DEV_PATHS),
  );
}

/**
 * Rebases paths inside an explicitly configured watch root ONLY when that root's own ancestor
 * prefix would otherwise trigger a system/cache/dev path exclusion (e.g. `/tmp/...` or
 * `/var/folders/...`). Normal user roots such as `/Users/<user>` are returned untouched so
 * home-anchored rules (`~/Library`, `~/go/pkg`, `~/OrbStack`, iCloud Drive) behave identically.
 */
export function rebasePathForExplicitWatchRoot(
  targetPath: string,
  watchRoot?: string,
): string {
  if (!watchRoot) return targetPath;
  const normalizedRoot = trimTrailingSlash(normalizePath(watchRoot));
  if (!normalizedRoot || normalizedRoot === "/") return targetPath;
  const normalizedTarget = trimTrailingSlash(normalizePath(targetPath));
  if (
    normalizedTarget !== normalizedRoot &&
    !normalizedTarget.startsWith(`${normalizedRoot}/`)
  ) {
    return targetPath;
  }
  if (!isWatchRootAncestorExcluded(watchRoot)) return targetPath;
  const suffix = normalizedTarget.slice(normalizedRoot.length);
  return suffix ? `${WATCH_ROOT_REBASE_SENTINEL}${suffix}` : WATCH_ROOT_REBASE_SENTINEL;
}

/**
 * Whether `segments` names a directory sitting directly at the filesystem root (#1727).
 *
 * `SYSTEM_BLACKLISTED_DIRS` is a list of OS locations -- `usr`, `var`, `tmp`, `private`, `dev`,
 * `Library`, `Windows.old` -- and every one of them is also an ordinary word someone may name a
 * folder. Matched on the leaf name alone it excluded `~/Documents/tmp`, `~/Pictures/private` and
 * `~/Documents/Library`, silently: the check runs before `readdir`, so nothing errors, nothing is
 * counted, and the file simply never appears in search.
 *
 * Measured on one default install: six of 545 directories under the default roots, five of them
 * real user content.
 *
 * POSIX roots are one segment *and* a leading `/` -- the separator is what distinguishes `/usr`
 * from a relative `usr`, which `pathSegments` renders identically. Windows roots are two segments,
 * because the drive is one (`C:/Windows`); `C:Library` is drive-relative, stays a single segment
 * and is therefore not a root.
 *
 * `~/Library` and `%APPDATA%` are the exception #1727 called out: system locations that live under
 * the user's home rather than at the root, so the root anchor above cannot reach them. The first
 * version of this comment claimed `PATH_PATTERNS.SYSTEM_PATHS` covered them, and that was off by
 * one separator -- `/^\/Users\/[^/]+\/Library\//` needs a slash *after* `Library`, so it excludes
 * everything inside `~/Library` but not `~/Library` itself. Measured on one Mac: all 111
 * subdirectories were still excluded, and six direct files were not. `isHomeDirectoryChild` closes
 * that level.
 */
function isFilesystemRootChild(
  normalizedPath: string,
  segments: readonly string[],
): boolean {
  // `pathSegments` drops the separators, so the segment count alone cannot tell `/usr` from a
  // relative `usr` -- both are one segment. The original path has to carry the root marker.
  if (segments.length === 1) return normalizedPath.startsWith("/");
  return segments.length === 2 && /^[a-z]:$/i.test(segments[0] ?? "");
}

/**
 * `/Users/<user>/X`, `/home/<user>/X` or `C:/Users/<user>/X` -- one level below a home directory.
 *
 * The home container is matched by name because this module has no filesystem and no `os.homedir`;
 * it is a pure path classifier, and `file-scan-utils` only reaches for `node:fs` lazily precisely
 * because some hosts do not have it. That makes this a shape rule, not a resolved-home check: a
 * literal directory named `Users` two levels up is enough. The names it gates are drawn from the
 * platform's own system list, so the false positive is confined to a folder named `Library` sitting
 * directly under a folder named `Users` on macOS.
 */
function isHomeDirectoryChild(
  normalizedPath: string,
  segments: readonly string[],
): boolean {
  return homeRelativeSegments(normalizedPath, segments)?.length === 1;
}

/**
 * The segments below the home directory, or `null` when the path is not inside one.
 *
 * Same shape rule as {@link isHomeDirectoryChild}: `/Users/<u>/…` and `/home/<u>/…` on POSIX,
 * `<drive>:/Users/<u>/…` on Windows. The home directory itself yields an empty array.
 */
function homeRelativeSegments(
  normalizedPath: string,
  segments: readonly string[],
): readonly string[] | null {
  if (
    normalizedPath.startsWith("/") &&
    segments.length >= 2 &&
    /^(?:users|home)$/i.test(segments[0] ?? "")
  ) {
    return segments.slice(2);
  }
  if (
    segments.length >= 3 &&
    /^[a-z]:$/i.test(segments[0] ?? "") &&
    /^users$/i.test(segments[1] ?? "")
  ) {
    return segments.slice(3);
  }
  return null;
}

/** Whether the directory is one of {@link HOME_ANCHORED_TOOLCHAIN_PATHS} or sits below one. */
function isHomeAnchoredToolchainPath(
  normalizedPath: string,
  segments: readonly string[],
): boolean {
  const relative = homeRelativeSegments(normalizedPath, segments);
  if (!relative || relative.length === 0) return false;
  return HOME_ANCHORED_TOOLCHAIN_PATHS.some(
    (rule) =>
      rule.length <= relative.length &&
      rule.every((segment, index) => relative[index]?.toLowerCase() === segment),
  );
}

/** `~/Library/Mobile Documents` and below: iCloud Drive, the one user-document area under Library. */
function isInsideICloudDrive(
  normalizedPath: string,
  segments: readonly string[],
): boolean {
  const relative = homeRelativeSegments(normalizedPath, segments);
  if (!relative || relative.length < 2) return false;
  return (
    relative[0]?.toLowerCase() === "library" &&
    relative[1]?.toLowerCase() === "mobile documents"
  );
}

/** A home directory or a filesystem root: where the search for an enclosing project stops. */
function isProjectSearchBoundary(value: string): boolean {
  const normalized = normalizePath(value);
  const segments = pathSegments(normalized);
  if (segments.length === 0) return true;
  if (segments.length === 1 && /^[a-z]:$/i.test(segments[0] ?? "")) return true;
  return homeRelativeSegments(normalized, segments)?.length === 0;
}

/**
 * Whether a folder with these entries is a project root for the enclosing-project search. A home
 * directory or a filesystem root never is: a dotfiles `.git` or a stray `package.json` in `~`
 * would otherwise put every ordinary-word folder in the user's documents inside a project.
 */
export function holdsProjectMarker(
  directoryPath: string,
  entryNames: readonly string[],
): boolean {
  return (
    !isProjectSearchBoundary(directoryPath) && entryNames.some(isProjectMarker)
  );
}

function parentDirectory(value: string): string {
  const trimmed = value.replace(/[\\/]+$/, "");
  const separator = Math.max(
    trimmed.lastIndexOf("/"),
    trimmed.lastIndexOf("\\"),
  );
  if (separator < 0) return value;
  return separator === 0 ? trimmed.slice(0, 1) : trimmed.slice(0, separator);
}

export function isProjectMarker(entryName: string): boolean {
  const lower = entryName.toLowerCase();
  if (PROJECT_MARKER_ENTRIES.has(lower)) return true;
  return PROJECT_MARKER_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/**
 * Whether the contents of a folder's `.git` file make that folder a linked worktree: another
 * checkout of a repository that is indexed where its main checkout lives. A linked worktree's
 * `.git` is a file reading `gitdir: <repository>/worktrees/<name>`; a submodule's points into
 * `modules/` instead and is not a duplicate. The file index skips linked worktrees below a scan
 * root (2026-10-21: worktree-like paths were 15% of one machine's indexed files).
 */
export function isLinkedWorktreeGitFile(contents: string): boolean {
  const gitDir = /^gitdir:\s*(.+?)\s*$/m.exec(contents)?.[1];
  if (!gitDir) return false;
  return /[\\/]worktrees[\\/][^\\/]+[\\/]?$/.test(gitDir);
}

/**
 * Whether the leaf-name blacklists should fire for this directory (#1727).
 *
 * Names outside `CONTEXT_DEPENDENT_BLACKLISTED_DIRS` are unaffected — `node_modules` excludes
 * wherever it appears, as it always did. The ordinary English words fire only where a project
 * marker sits beside the directory, and a caller that supplied no sibling list is treated as
 * "cannot tell", which keeps the stricter pre-#1727 answer.
 */
function leafNameFilterApplies(
  lowerDirectoryName: string,
  context: TraversalContext | undefined,
): boolean {
  if (!LOWERCASE_CONTEXT_DEPENDENT_DIRS.has(lowerDirectoryName)) return true;
  if (context?.contextDependentNamesDecided) return false;
  if (context?.insideProject) return true;
  const siblings = context?.siblingNames;
  if (!siblings) return true;
  return siblings.some(isProjectMarker);
}

function basename(value: string): string {
  const normalized = normalizePath(value).replace(/\/+$/, "");
  const separator = normalized.lastIndexOf("/");
  return separator >= 0 ? normalized.slice(separator + 1) : normalized;
}

function normalizeExtension(
  extension: string | null | undefined,
  name: string,
): string {
  const candidate = extension?.trim();
  if (candidate) {
    const normalized = candidate.startsWith(".") ? candidate : `.${candidate}`;
    return normalized.toLowerCase();
  }

  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

function resolveTargetName(target: FileFilterTarget): string {
  return basename(target.path) || target.name?.trim() || "";
}

function resolveTargetExtension(
  target: FileFilterTarget,
  name: string,
): string {
  return (
    normalizeExtension(undefined, name) ||
    normalizeExtension(target.extension, name)
  );
}

function hasHiddenSegment(segments: readonly string[]): boolean {
  return segments.some((segment) => segment.startsWith("."));
}

function hasBundleSegment(segments: readonly string[]): boolean {
  return segments.some((segment) => {
    const lower = segment.toLowerCase();
    for (const suffix of LOWERCASE_BUNDLE_SUFFIXES) {
      if (lower.endsWith(suffix)) return true;
    }
    return false;
  });
}

/** A name with no glob syntax or separator in it, which a glob can therefore spell literally. */
function isPlainGlobName(name: string): boolean {
  return !/[*?[\]{}\\!#/]/.test(name);
}

/** The lists are compared lowercased; one class per letter lets fd match the same way. */
function caseInsensitiveGlob(name: string): string {
  let glob = "";
  for (const char of name) {
    const lower = char.toLowerCase();
    const upper = char.toUpperCase();
    glob += lower === upper ? char : `[${lower}${upper}]`;
  }
  return glob;
}

/**
 * Blanks the context-dependent segments, so the path patterns can still match every other
 * segment (`node_modules`, `.git`) but none of those.
 */
function maskContextDependentSegments(path: string): string {
  return path.replace(/[^/\\]+/g, (segment) =>
    LOWERCASE_CONTEXT_DEPENDENT_DIRS.has(segment.toLowerCase())
      ? "\0"
      : segment,
  );
}

function matchesPattern(path: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(path));
}

function hasConfiguredFilePrefix(name: string): boolean {
  return name.length > 0 && BLACKLISTED_FILE_PREFIXES.has(name.charAt(0));
}

function hasConfiguredFileSuffix(name: string): boolean {
  const lower = name.toLowerCase();
  for (const suffix of BLACKLISTED_FILE_SUFFIXES) {
    if (lower.endsWith(suffix.toLowerCase())) return true;
  }
  return false;
}

function isPhotosLibraryPathAllowed(path: string): boolean {
  const config = PHOTOS_LIBRARY_CONFIG;
  if (config.PATH_PATTERNS.BLOCKED.some((pattern) => path.includes(pattern)))
    return false;
  return config.PATH_PATTERNS.ALLOWED.some((pattern) => path.includes(pattern));
}

function optionEnabled(
  value: boolean | undefined,
  fallback: boolean | undefined,
): boolean {
  return value ?? fallback ?? false;
}

function getSearchExtensionReason(extension: string): FileFilterReason | null {
  if (!LOWERCASE_SEARCH_HIDDEN_EXTENSIONS.has(extension)) return null;
  if (extension === ".localized") return "system-metadata";
  if (LOWERCASE_INTERNAL_DATABASE_EXTENSIONS.has(extension))
    return "internal-database";
  return "temporary-name";
}

export class FileFilterService {
  getTraversalExclusionReason(
    directoryPath: string,
    options: FileScanOptions = DEFAULT_SCAN_OPTIONS,
    context?: TraversalContext,
  ): FileFilterReason | null {
    const rawPath = directoryPath.trim();
    if (!rawPath) return "excluded-path";
    if (options.customExcludePaths?.has(rawPath)) return "excluded-path";

    const path = rebasePathForExplicitWatchRoot(rawPath, options.watchRoot);
    const segments = pathSegments(path);
    const directoryName = segments.at(-1) ?? "";
    const lowerDirectoryName = directoryName.toLowerCase();

    if (directoryName.startsWith(".")) return "hidden-name";
    if (hasBundleSegment(segments)) return "bundle-internal";
    if (options.customBlacklistedDirs?.has(directoryName))
      return "excluded-path";
    const byLeafName = leafNameFilterApplies(lowerDirectoryName, context);
    if (byLeafName && LOWERCASE_DEV_DIRS.has(lowerDirectoryName))
      return "development-path";
    const normalized = normalizePath(path);
    if (
      (isFilesystemRootChild(normalized, segments) &&
        LOWERCASE_SYSTEM_DIRS.has(lowerDirectoryName)) ||
      (isHomeDirectoryChild(normalized, segments) &&
        HOME_ANCHORED_SYSTEM_DIRS.has(lowerDirectoryName))
    ) {
      return "system-path";
    }
    if (isHomeAnchoredToolchainPath(normalized, segments)) return "cache-path";
    if (byLeafName && LOWERCASE_TEMP_DIRS.has(lowerDirectoryName))
      return "cache-path";

    if (
      optionEnabled(
        options.enableSystemPathFilter,
        DEFAULT_SCAN_OPTIONS.enableSystemPathFilter,
      ) &&
      matchesPattern(path, PATH_PATTERNS.SYSTEM_PATHS)
    ) {
      return "system-path";
    }

    /**
     * `DEV_PATHS` and `CACHE_PATHS` restate the same names as unanchored substrings — `/build\//`,
     * `/\/tmp\//` — so they match on an *ancestor* segment. Relaxing only the leaf name above would
     * therefore fix `~/Documents/build` and still lose `~/Documents/build/2026`: half a fix, and the
     * half that looks right in a shallow test.
     *
     * A caller that supplied sibling names is walking top-down and has already had this same rule
     * applied at every ancestor, so for it these patterns can only re-assert a decision already
     * made one level too late. Every name they carry is in `DEV_BLACKLISTED_DIRS` /
     * `TEMP_BLACKLISTED_DIRS` or starts with a dot, so nothing is lost by skipping them there.
     *
     * `SYSTEM_PATHS` above stays unconditional: it is the one of the three that catches paths the
     * per-level name rule does not, `/usr/bin` being exactly the case once `bin` is relaxed.
     */
    const walksEveryLevel = context?.siblingNames !== undefined;
    const patternPath = context?.contextDependentNamesDecided
      ? maskContextDependentSegments(path)
      : path;
    if (
      !walksEveryLevel &&
      optionEnabled(
        options.enableDevPathFilter,
        DEFAULT_SCAN_OPTIONS.enableDevPathFilter,
      ) &&
      matchesPattern(patternPath, PATH_PATTERNS.DEV_PATHS)
    ) {
      return "development-path";
    }
    if (
      !walksEveryLevel &&
      optionEnabled(
        options.enableCachePathFilter,
        DEFAULT_SCAN_OPTIONS.enableCachePathFilter,
      ) &&
      matchesPattern(patternPath, PATH_PATTERNS.CACHE_PATHS)
    ) {
      return "cache-path";
    }

    return null;
  }

  /**
   * The directories below `rootPath` that {@link getTraversalExclusionReason} rejects in every
   * context, as globs for the bundled fd's `--exclude` (gitignore syntax: a leading `/` anchors to
   * the scan root, a trailing `/` matches directories only). Hidden names are pruned as files too,
   * because admission rejects a hidden file name as well.
   *
   * Pruning is the optimization boundary only. On 2026-10-20, fd listed 1,892,378 paths under one
   * workspace folder for the scanner to reject 96% of them one by one; with these globs it listed
   * 110,257, and the same 70,464 files were admitted. Every rule here is unconditional, so a pruned
   * directory is one the walk would have rejected anyway, and the scanner still applies the whole
   * policy to whatever fd returns. Names that depend on a project marker (`build`, `dist`),
   * option-gated patterns and custom exclusions are left to the scanner.
   */
  /**
   * Whether `directoryPath` or a directory above it holds a project marker, read through the
   * caller's `readdir` because this module has no filesystem. The search stops at a home
   * directory or a filesystem root without reading it (see {@link holdsProjectMarker}). A folder
   * that cannot be read counts as holding no marker.
   */
  async isInsideProject(
    directoryPath: string,
    readdir: (directoryPath: string) => Promise<readonly string[]>,
  ): Promise<boolean> {
    let current = directoryPath;
    while (!isProjectSearchBoundary(current)) {
      let names: readonly string[] = [];
      try {
        names = await readdir(current);
      } catch {
        // unreadable: no marker
      }
      if (holdsProjectMarker(current, names)) return true;
      const parent = parentDirectory(current);
      if (parent === current) return false;
      current = parent;
    }
    return false;
  }

  getTraversalPruneGlobs(rootPath: string): string[] {
    const globs = new Set([".*"]);
    for (const name of [...LOWERCASE_DEV_DIRS, ...LOWERCASE_TEMP_DIRS]) {
      if (
        name.startsWith(".") ||
        LOWERCASE_CONTEXT_DEPENDENT_DIRS.has(name) ||
        !isPlainGlobName(name)
      ) {
        continue;
      }
      globs.add(`${caseInsensitiveGlob(name)}/`);
    }
    for (const suffix of LOWERCASE_BUNDLE_SUFFIXES) {
      if (isPlainGlobName(suffix))
        globs.add(`*${caseInsensitiveGlob(suffix)}/`);
    }

    const normalizedRoot = normalizePath(rootPath);
    if (
      homeRelativeSegments(normalizedRoot, pathSegments(normalizedRoot))
        ?.length === 0
    ) {
      for (const name of HOME_ANCHORED_SYSTEM_DIRS) {
        globs.add(`/${caseInsensitiveGlob(name)}/`);
      }
      for (const rule of HOME_ANCHORED_TOOLCHAIN_PATHS) {
        globs.add(`/${rule.map(caseInsensitiveGlob).join("/")}/`);
      }
    }
    return [...globs];
  }

  getIndexExclusionReason(
    target: FileFilterTarget,
    options: FileScanOptions = DEFAULT_SCAN_OPTIONS,
  ): FileFilterReason | null {
    const path = target.path.trim();
    if (!path) return "excluded-path";
    if (options.customExcludePaths?.has(path)) return "excluded-path";

    if (target.isDirectory)
      return this.getTraversalExclusionReason(path, options);

    const name = resolveTargetName(target);
    const lowerName = name.toLowerCase();
    if (LOWERCASE_SYSTEM_METADATA_NAMES.has(lowerName))
      return "system-metadata";
    if (
      SYSTEM_METADATA_FILE_PREFIXES.some((prefix) =>
        lowerName.startsWith(prefix),
      )
    ) {
      return "system-metadata";
    }

    const extension = resolveTargetExtension(target, name);
    if (!extension) return "unsupported-extension";

    if (
      BLACKLISTED_EXTENSIONS.has(extension) ||
      options.customBlacklistedExtensions?.has(extension)
    ) {
      return getSearchExtensionReason(extension) ?? "unsupported-extension";
    }
    if (hasConfiguredFilePrefix(name)) return "hidden-name";
    if (hasConfiguredFileSuffix(name)) return "temporary-name";

    if (
      optionEnabled(
        options.enablePhotosLibraryFilter,
        DEFAULT_SCAN_OPTIONS.enablePhotosLibraryFilter,
      ) &&
      path.includes("Photos Library.photoslibrary") &&
      !isPhotosLibraryPathAllowed(path)
    ) {
      return "bundle-internal";
    }

    const traversalReason = this.getContainingPathExclusionReason(
      path,
      options,
    );
    return traversalReason;
  }

  getManualIndexExclusionReason(
    target: FileFilterTarget,
  ): FileFilterReason | null {
    const searchReason = this.getSearchExclusionReason(target);
    if (searchReason) return searchReason;

    const name = resolveTargetName(target);
    const extension = resolveTargetExtension(target, name);
    return LOWERCASE_DATABASE_EXTENSIONS.has(extension)
      ? "internal-database"
      : null;
  }

  getSearchExclusionReason(
    target: FileFilterTarget,
    options?: Pick<FileScanOptions, "watchRoot">,
  ): FileFilterReason | null {
    const path = target.path.trim();
    if (!path) return null;

    const effectivePath = rebasePathForExplicitWatchRoot(
      path,
      options?.watchRoot,
    );
    const segments = pathSegments(effectivePath);
    if (hasHiddenSegment(segments)) return "hidden-name";
    if (hasBundleSegment(segments)) return "bundle-internal";

    const name = resolveTargetName(target);
    const lowerName = name.toLowerCase();
    if (LOWERCASE_SYSTEM_METADATA_NAMES.has(lowerName))
      return "system-metadata";
    if (
      SYSTEM_METADATA_FILE_PREFIXES.some((prefix) =>
        lowerName.startsWith(prefix),
      )
    ) {
      return "system-metadata";
    }
    if (hasConfiguredFilePrefix(name)) return "hidden-name";
    if (hasConfiguredFileSuffix(name)) return "temporary-name";

    const extension = resolveTargetExtension(target, name);
    const extensionReason = getSearchExtensionReason(extension);
    if (extensionReason) return extensionReason;

    // The directory rules the index applies at write time also apply at read time. Rows written
    // under an older rule set (222k `~/go/pkg/mod` files on the 2026-09-26 dev profile) stay in
    // the tables until the budgeted cleanup reaches them; without this check they kept appearing
    // in results for hours. Spotlight and Everything rows pass through the same gate, which is
    // the agreed behaviour: one exclusion vocabulary for every file source.
    const containingReason = this.getReadTimeDirectoryExclusionReason(
      path,
      target.isDirectory === true,
      options?.watchRoot,
    );
    if (containingReason) return containingReason;

    return null;
  }

  getSearchItemExclusionReason(
    item: FileSearchItemLike,
  ): FileFilterReason | null {
    const file = item.meta?.file;
    if (!file?.path) return null;
    return this.getSearchExclusionReason({
      path: file.path,
      extension: file.extension,
      isDirectory: file.isDir,
    });
  }

  filterSearchItems<T extends FileSearchItemLike>(items: T[]): T[] {
    let accepted: T[] | null = null;

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (!item || this.getSearchItemExclusionReason(item)) {
        if (!accepted) accepted = items.slice(0, index);
        continue;
      }
      accepted?.push(item);
    }

    return accepted ?? items;
  }

  /**
   * The folder half of file admission. Every file that reaches admission came from a walk that
   * had already classified its folders with their siblings in hand: the fd backend, the legacy
   * walker, the watcher's incremental path. Classifying them again without those siblings could
   * only give the strict answer, and did: `~/Documents/build/notes.txt` was rejected after the
   * walk had admitted its folder, so #1727 never reached the index. The context-dependent names
   * stay with the walk; every other rule still applies here.
   */
  private getContainingPathExclusionReason(
    filePath: string,
    options: FileScanOptions,
  ): FileFilterReason | null {
    const separator = Math.max(
      filePath.lastIndexOf("/"),
      filePath.lastIndexOf("\\"),
    );
    if (separator < 0) return null;

    return this.getTraversalExclusionReason(
      filePath.slice(0, separator),
      options,
      { contextDependentNamesDecided: true },
    );
  }

  /**
   * The directory rules a result row can be judged by without touching the filesystem.
   *
   * A walker decides `build`, `dist`, `out` and the other ordinary English words from the folder's
   * siblings (#1727: a project marker beside them). A result row carries only its path, so those
   * names are left alone here — `~/Documents/build/2026/report.pdf` stays — and only the rules
   * that hold regardless of context are applied: unconditional dev names anywhere on the path
   * (`node_modules`, `.git`, …), home-anchored toolchain caches, and system locations. iCloud
   * Drive lives under `~/Library/Mobile Documents` and is the user's own documents, so the
   * `~/Library` system rule is switched off below it (user decision, 2026-09-26).
   */
  private getReadTimeDirectoryExclusionReason(
    filePath: string,
    isDirectory: boolean,
    watchRoot?: string,
  ): FileFilterReason | null {
    let directoryPath = filePath;
    if (!isDirectory) {
      const separator = Math.max(
        filePath.lastIndexOf("/"),
        filePath.lastIndexOf("\\"),
      );
      if (separator < 0) return null;
      directoryPath = filePath.slice(0, separator);
    }
    if (!directoryPath) return null;

    const effectiveDirectoryPath = rebasePathForExplicitWatchRoot(
      directoryPath,
      watchRoot,
    );
    const segments = pathSegments(effectiveDirectoryPath);
    for (const segment of segments) {
      const lower = segment.toLowerCase();
      if (
        LOWERCASE_DEV_DIRS.has(lower) &&
        !LOWERCASE_CONTEXT_DEPENDENT_DIRS.has(lower)
      ) {
        return "development-path";
      }
    }

    const normalized = normalizePath(effectiveDirectoryPath);
    const options: FileScanOptions = {
      ...DEFAULT_SCAN_OPTIONS,
      enableDevPathFilter: false,
      enableCachePathFilter: false,
      enableSystemPathFilter: isInsideICloudDrive(normalized, segments)
        ? false
        : DEFAULT_SCAN_OPTIONS.enableSystemPathFilter,
    };
    // An empty sibling list marks a caller that cannot see the folder: context-dependent leaf
    // names stay quiet and the unanchored substring patterns are skipped, as for a walker.
    return this.getTraversalExclusionReason(effectiveDirectoryPath, options, {
      siblingNames: [],
    });
  }
}

export const fileFilterService = new FileFilterService();
