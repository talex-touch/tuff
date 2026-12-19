# Tuff App Prior Catalog

This directory is a turnkey data repository for `talex-touch/tuff-app-catalog`.

## Layout

- `shards/*.json` contains reviewed catalog entries grouped by domain.
- `schema/app-prior-catalog.v1.schema.json` is the authoring contract.
- `scripts/validate-catalog.mjs` validates every shard and collision rules.
- `scripts/build-and-sign.mjs` creates deterministic packs and signed manifests.
- `dist/v1/` is the publishable CDN tree.

## Pull requests

Add or update a shard, run `node scripts/validate-catalog.mjs`, then open a pull request. The PR workflow rejects duplicate IDs, malformed identifiers, invalid weights, and negative-control collisions. Maintainers review identifiers and aliases before merging.

## Publishing and mirrors

The publish workflow runs validation, then requires `TUFF_CATALOG_SIGNING_PRIVATE_KEY` to sign `dist/v1/latest.json` with RSA-SHA256. Configure the Cloudflare/Tuff static CDN to serve `dist/v1/` at `https://cdn.tuff.tagzxia.com/catalog/app-prior/v1`. jsDelivr and GitHub Raw provide the ordered fallbacks.

The private key is stored only as a GitHub Actions secret. The corresponding public key must match Tuff's pinned `release-signing-public.pem`. Never commit a private key or a generated secret into this repository.

## Monthly review

The monthly reminder opens an issue when catalog shards need review. Update `lastReviewedAt`, `revision`, and `nextReviewDueAt` through the normal pull request flow.
