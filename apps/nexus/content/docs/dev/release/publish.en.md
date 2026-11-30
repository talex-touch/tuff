# Publish Flow

## Prep
1. Bump `manifest.json` `version` and update the changelog.
2. Run `tuff validate --strict` to check `sdkapi`, `category`, permissions, and permission reasons.
3. Run nearest-path tests, file-level ESLint, and `git diff --check` for repository changes.
4. Review screenshots, icon, keywords, platform declarations, and permission requests against the actual feature set.

## Build
:::TuffCodeBlock{lang="bash"}
---
code: |
  tuff build
---
:::
- Outputs `dist/build/` with `manifest.json`, `index.js`, assets, and integrity metadata.
- The `.tpex` plugin package is written under `dist/` or `dist/build/`; `tuff publish` scans both locations.
- Official plugins in this repository should also run the nearest CoreApp smoke path; desktop loading does not replace manifest validation.

## Publish Preflight
:::TuffCodeBlock{lang="bash"}
---
code: |
  tuff login
  tuff publish --dry-run
---
:::
- `--dry-run` previews the local package and publish parameters without uploading.
- Browser login stores the CLI session; run `tuff login` again if Nexus rejects the current token.
- API keys need at least the `plugin:publish` scope; publisher preflight validates publisher access and covers plugin reads needed before upload.

## Submit to Store
1. Publish with CLI or upload the `.tpex` package in the developer console.
   :::TuffCodeBlock{lang="bash"}
   ---
   code: |
     tuff publish --tag 1.2.0 --channel BETA
   ---
   :::
2. Provide release notes and workspace compatibility.
3. Automated checks validate permissions, performance, and crash metrics.

## After Approval
- Updates roll out to followers automatically.
- Choose between “force update” or “optional update”.

## Private Distribution
- Enterprises can upload signed internal builds visible only to the org.
- Private packages keep versioning and rollback controls.

## Content Package Boundary
- `.tpex` is the plugin code package for Manifest, Prelude, Surface, and assets.
- CloudShare content packages are installable plugin data, such as `touch-snippets` `tuff.snippet-pack+json`; they do not replace plugin package publishing.
- CloudSync is private encrypted user sync. Business payloads must use `payload_enc` or `payload_ref`; do not sync or share plain business JSON.

## Technical Implementation
### GitHub Actions -> Nexus
- Use GitHub OIDC with `aud` set to `tuff.tagzxia.com`.
- Nexus validates `iss/aud/sub/repo/ref/workflow` before allowing publish APIs.

### Release Sync
- Create or update release: `POST /api/releases`.
- Link GitHub assets: `POST /api/releases/:tag/link-github`.
- Assets require `platform / arch / filename / downloadUrl / size / sha256 / contentType`.
- Notes use `{ zh, en }` with optional `notesHtml`; CMS keeps revision snapshots.

### Official Build Verification
- CI signs `signature.json` with RSA private key.
- App and Nexus verify with public key to mark official builds.

## Troubleshooting
- Review failures in `logs/review/<id>.txt`.
- `tuff validate --strict` and `tuff publish --dry-run` catch missing fields, permission declarations, and publisher auth issues before submission.
