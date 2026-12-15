# TuffEx Layer 2 Verticals — First-Time npm Publish & OIDC Trusted Publishing Bootstrap Guide

> **Applies to**: the 5 Layer 2 TuffEx vertical packages (`0.9.15`):
> `@talex-touch/tuffex-fx`, `@talex-touch/tuffex-ai`, `@talex-touch/tuffex-charts`, `@talex-touch/tuffex-editors`, and `@talex-touch/tuffex-terminal`.
>
> **Publish workflow**: `.github/workflows/package-tuffex-publish.yml` (`publish-verticals` matrix job) via `scripts/publish-package.mjs` and `scripts/validate-publish-manifests.mjs`.

---

## 1. Why a One-Time Bootstrap Is Required

`.github/workflows/package-tuffex-publish.yml` publishes all TuffEx packages exclusively with **npm OIDC Trusted Publishing** (`permissions.id-token: write`, with `NPM_TOKEN` deliberately omitted):

1. **Registry existence prerequisite**: npm only lets maintainers configure a Trusted Publisher (`npm trust github ...` or npmjs.com Package Settings → *Trusted Publisher*) for a package that **already exists** on `registry.npmjs.org`. While a new `@talex-touch/tuffex-*` package returns `E404`, neither `npm trust github` nor CI OIDC `npm publish` can succeed.
2. **2-day validation expiry**: Per `.github/workflows/README.md`, a newly added npm Trusted Publisher expires unless a real OIDC publish validates it within **2 days**. Bind Trusted Publishers only when you are ready to run `package-tuffex-publish.yml` immediately.
3. **Downstream coupling**: In `.github/workflows/package-tuffex-publish.yml`, `publish-wc` (`@talex-touch/tuffex-wc`) has `needs: [publish-core, publish, publish-verticals]` and `scripts/package-publish.config.mjs` lists all 5 vertical packages in `waitForPackages` for `@talex-touch/tuffex-wc`. Bootstrapping all 5 vertical packages unblocks automated releases for the entire TuffEx family.

---

## 2. Package Inventory & Upstream Prerequisites

| Package | Directory | Target Version | Upstream `waitForPackages` (must exist on npm first) | Optional Peer Dependencies (lazy `import()`) |
| --- | --- | --- | --- | --- |
| `@talex-touch/tuffex-fx` | `packages/tuffex-fx` | `0.9.15` | `@talex-touch/utils`, `@talex-touch/tuffex-core`, `@talex-touch/tuffex` | `three` (`>=0.149.0`) |
| `@talex-touch/tuffex-ai` | `packages/tuffex-ai` | `0.9.15` | `@talex-touch/utils`, `@talex-touch/tuffex-core`, `@talex-touch/tuffex` | `katex` (`~0.18.10`), `mermaid` (`^12.4.1`), `shiki` (`^4.4.2`), `@shikijs/engine-javascript` (`^4.4.2`) |
| `@talex-touch/tuffex-charts` | `packages/tuffex-charts` | `0.9.15` | `@talex-touch/utils`, `@talex-touch/tuffex-core`, `@talex-touch/tuffex` | `echarts` (`^6.1.0`) |
| `@talex-touch/tuffex-editors` | `packages/tuffex-editors` | `0.9.15` | `@talex-touch/utils`, `@talex-touch/tuffex-core`, `@talex-touch/tuffex` | `katex` (`~0.18.10`), `shiki` (`^4.4.2`), `@shikijs/engine-javascript` (`^4.4.2`) |
| `@talex-touch/tuffex-terminal` | `packages/tuffex-terminal` | `0.9.15` | `@talex-touch/tuffex-core`, `@talex-touch/tuffex` | *(none)* |

> **Critical**: Never run bare `npm publish` directly inside `packages/tuffex-*`. Source manifests use `workspace:^` and `catalog:` specs that only `pnpm pack` (invoked automatically by `scripts/publish-package.mjs`) rewrites to semver ranges.

---

## 3. Pre-Flight Checklist (Read-Only, Run Before Publishing Anything)

Run from a clean checkout of `origin/master` with a maintainer account that has publish permissions on the `@talex-touch` npm scope and 2FA enabled:

```bash
# 1. Confirm upstream Layer 0 / Layer 1 dependencies are already published on npm
npm view @talex-touch/utils version
npm view @talex-touch/tuffex-core version
npm view @talex-touch/tuffex version

# 2. Confirm current publish status of the 5 vertical packages (expect E404 before bootstrap)
for pkg in tuffex-fx tuffex-ai tuffex-charts tuffex-editors tuffex-terminal; do
  echo "=== @talex-touch/${pkg} ==="
  npm view "@talex-touch/${pkg}" version || true
done

# 3. Verify TuffEx 3-layer DAG invariants
pnpm -C packages/tuffex run audit:dag
pnpm -C packages/tuffex run audit:dag:self-test

# 4. Build, test, lint, and type-check all 5 vertical packages
pnpm -C packages/tuffex-core run build
pnpm -C packages/tuffex run build
for pkg in tuffex-fx tuffex-ai tuffex-charts tuffex-editors tuffex-terminal; do
  pnpm -C "packages/${pkg}" test
  pnpm -C "packages/${pkg}" lint
  pnpm -C "packages/${pkg}" typecheck
  pnpm -C "packages/${pkg}" run build
done

# 5. Validate source + packed manifests (verifies zero workspace:/catalog:/file:/link: leaks)
node scripts/validate-publish-manifests.mjs \
  --filter "@talex-touch/tuffex-fx,@talex-touch/tuffex-ai,@talex-touch/tuffex-charts,@talex-touch/tuffex-editors,@talex-touch/tuffex-terminal" \
  --pack

# 6. Dry-run the exact publish script for each package
for pkg in tuffex-fx tuffex-ai tuffex-charts tuffex-editors tuffex-terminal; do
  node scripts/publish-package.mjs \
    --filter "@talex-touch/${pkg}" \
    --skip-build \
    --skip-tests \
    --dry-run
done
```

---

## 4. One-Time Bootstrap Procedure

Choose **Path A** (recommended) so `0.9.15` itself is published by GitHub Actions with full OIDC provenance (`_npmUser: GitHub Actions`) and immediately validates the Trusted Publisher bindings. Use **Path B** only if you prefer zero placeholder versions in npm history and are fine waiting until `0.9.16` to bind and validate OIDC.

### Path A (Recommended): Bootstrap Stub → Bind OIDC → Publish `0.9.15` via GitHub Actions

#### Step A1 — Interactive npm login (2FA required)

```bash
npm login --registry=https://registry.npmjs.org
npm whoami
```

> Do **not** use a 2FA-bypass token; `npm trust` requires an interactive 2FA-authenticated session (and npm `>= 11.15.0` for the `npm trust` CLI). If your local npm version is `< 11.15.0`, run Step A3 in the npmjs.com web UI instead or upgrade npm first (`npm install -g npm@latest`).

#### Step A2 — Create the 5 empty package records on npm (`0.0.0-bootstrap.0`)

Publish a minimal public placeholder from a temporary directory outside the repository so the 5 package names exist on npmjs.com without touching workspace manifests:

```bash
BOOTSTRAP_ROOT="$(mktemp -d)"
trap 'rm -rf "$BOOTSTRAP_ROOT"' EXIT

for pkg in tuffex-fx tuffex-ai tuffex-charts tuffex-editors tuffex-terminal; do
  dir="${BOOTSTRAP_ROOT}/${pkg}"
  mkdir -p "${dir}"
  cat > "${dir}/package.json" <<EOF
{
  "name": "@talex-touch/${pkg}",
  "version": "0.0.0-bootstrap.0",
  "description": "Bootstrap placeholder for @talex-touch/${pkg} OIDC Trusted Publishing setup.",
  "license": "(MIT AND Apache-2.0 AND ISC)",
  "repository": {
    "type": "git",
    "url": "git+https://github.com/talex-touch/tuff.git",
    "directory": "packages/${pkg}"
  },
  "publishConfig": {
    "access": "public"
  }
}
EOF
  (cd "${dir}" && npm publish --access public --tag bootstrap)
done
```

#### Step A3 — Bind npm OIDC Trusted Publishers (all 5 packages)

Each package must trust **exact** GitHub repository `talex-touch/tuff` and workflow filename `package-tuffex-publish.yml` (with **no** GitHub Environment, matching `.github/workflows/package-tuffex-publish.yml`):

- **CLI (requires `npm >= 11.15.0`)**:

```bash
for pkg in tuffex-fx tuffex-ai tuffex-charts tuffex-editors tuffex-terminal; do
  npm trust github "@talex-touch/${pkg}" \
    --repo talex-touch/tuff \
    --file package-tuffex-publish.yml \
    --allow-publish \
    --yes
done

# Confirm all 5 bindings
for pkg in tuffex-fx tuffex-ai tuffex-charts tuffex-editors tuffex-terminal; do
  echo "=== trust list: @talex-touch/${pkg} ==="
  npm trust list "@talex-touch/${pkg}"
done
```

- **npmjs.com Web UI alternative (if local npm is `< 11.15.0`)**:
  For each package `https://www.npmjs.com/package/@talex-touch/tuffex-<name>/access` → **Trusted Publisher** → **GitHub Actions**:
  - **Organization or user**: `talex-touch`
  - **Repository**: `tuff`
  - **Workflow filename**: `package-tuffex-publish.yml`
  - **Environment name**: *(leave blank)*

#### Step A4 — Publish `0.9.15` via GitHub Actions OIDC (within 2 days of Step A3)

1. Ensure the PR containing optional-peer externalization and publish readiness fixes is merged into `master`.
2. Trigger **Tuffex Package Publish** (`.github/workflows/package-tuffex-publish.yml`) via GitHub Actions **`workflow_dispatch`** on `master` (or let the merge push trigger it automatically).
   - `scripts/check-package-publish-bump.mjs` sees `0.9.15` is missing from npm for all 5 packages (`should_publish=true`), builds, tests, lints, typechecks, packs via `pnpm pack`, validates packed manifests, publishes `0.9.15` under `latest` using OIDC, and runs `verifyRegistryManifest`.
3. Optionally deprecate the temporary bootstrap placeholder after `0.9.15` is live:

```bash
for pkg in tuffex-fx tuffex-ai tuffex-charts tuffex-editors tuffex-terminal; do
  npm deprecate "@talex-touch/${pkg}@0.0.0-bootstrap.0" "Bootstrap placeholder; use >=0.9.15"
done
```

---

### Path B (Alternative): Publish `0.9.15` Interactively Now, Bind OIDC on Next Release

If you do not want a `0.0.0-bootstrap.0` entry in npm version history:

1. Authenticate interactively (`npm login` with 2FA) on a clean `origin/master` checkout after running Section 3 pre-flight checks.
2. Publish each package using `scripts/publish-package.mjs` (never bare `npm publish`!):

```bash
for pkg in tuffex-fx tuffex-ai tuffex-charts tuffex-editors tuffex-terminal; do
  node scripts/publish-package.mjs \
    --filter "@talex-touch/${pkg}" \
    --skip-build \
    --skip-tests
done
```

3. Right before the **next** TuffEx version bump (`0.9.16+`) lands on `master`, run Step A3 (`npm trust github ... --repo talex-touch/tuff --file package-tuffex-publish.yml --allow-publish --yes`) so the Trusted Publisher is validated by the `0.9.16` CI run within the 2-day expiry window.

> **Trade-off**: Path B publishes `0.9.15` under the maintainer's npm username without GitHub Actions OIDC provenance; Path A gives `0.9.15` itself OIDC provenance and validates the CI pipeline immediately.

---

## 5. Post-Publish Verification Checklist

Run after `0.9.15` is published:

```bash
# 1. Verify published version, dist-tags, publisher identity, and rewritten dependency specs
for pkg in tuffex-fx tuffex-ai tuffex-charts tuffex-editors tuffex-terminal; do
  echo "=== @talex-touch/${pkg}@0.9.15 ==="
  npm view "@talex-touch/${pkg}@0.9.15" version _npmUser dist-tags dependencies peerDependencies peerDependenciesMeta --json
done
```

Confirm for every package:

- `version` is `0.9.15` and `dist-tags.latest` is `0.9.15`.
- `_npmUser` shows `GitHub Actions` (when published via Path A / OIDC).
- `dependencies`, `peerDependencies`, and `optionalDependencies` contain **zero** `workspace:`, `catalog:`, `file:`, or `link:` specs.
- `peerDependenciesMeta` preserves `"optional": true` for `three`, `katex`, `mermaid`, `shiki`, `@shikijs/engine-javascript`, and `echarts` on the owning packages.
- `publish-wc` in `.github/workflows/package-tuffex-publish.yml` succeeds once all 5 verticals are visible on npm.

Optional consumer smoke check without optional peers (in a disposable temp directory):

```bash
SMOKE_DIR="$(mktemp -d)"
trap 'rm -rf "$SMOKE_DIR"' EXIT
cd "$SMOKE_DIR"
npm init -y >/dev/null
npm install vue @talex-touch/tuffex-fx@0.9.15 @talex-touch/tuffex-ai@0.9.15
node --input-type=module -e "
  const fx = await import('@talex-touch/tuffex-fx');
  const ai = await import('@talex-touch/tuffex-ai');
  console.log('fx exports:', Object.keys(fx).length, 'ai exports:', Object.keys(ai).length);
"
```

---

## 6. Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| `E404 ... PUT` during CI `Publish to npm` | Package does not exist on npm yet, Trusted Publisher was not bound, Trusted Publisher expired after 2 days without a publish, or workflow filename/environment does not match `package-tuffex-publish.yml` | Verify package exists on npm, re-run Step A3 (`npm trust github ...`), check `npm trust list`, then re-run the failed workflow job |
| `verifyRegistryManifest` fails after `npm publish` succeeded | npm CDN propagation lag (can take 10–15+ minutes for newly accepted versions) | Do **not** bump the version; wait until `npm view @talex-touch/<pkg>@0.9.15 version` responds, then re-run the job (`publish-package.mjs` skips republish and re-runs only manifest verification) |
| `npm trust` command not recognized | Local npm CLI is older than `11.15.0` | Upgrade npm (`npm install -g npm@latest`) or bind the Trusted Publisher in npmjs.com Package Settings → *Trusted Publisher* |
| Forbidden protocol error in `validate-publish-manifests.mjs --pack` | Source manifest contains `file:`/`link:` or tarball was packed with `npm pack` instead of `pnpm pack` | Always pack/publish via `scripts/publish-package.mjs` (which uses `pnpm pack`) and re-run `node scripts/validate-publish-manifests.mjs --pack` |
