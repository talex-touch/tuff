# Tuff v2.4.17-beta.10 Release Notes

## Summary Notes

- Tuff Mobile Companion E2EE App (`#2499`): ships `apps/tuff-mobile`, a Capacitor + Vue 3 mobile companion for continuing desktop AI sessions on iOS, Android, and PWA with X25519 + AES-256-GCM end-to-end encryption, encrypted RPC session list/read/steer/approval controls, and stream subscription UI (live production session stream publishing is not yet wired beyond the demo host).
- Desktop Remote Companion Bridge & Pairing UI (`#2499`): adds the `remote-companion` main-process module (`DP8 Cloud`) with encrypted RPC session bridging, vault guard, device revocation, bounded event replay (`eventRing`), and Settings QR pairing powered by a pure SVG QR encoder.
- Blind Relay & Unified Transport Contract (`#2499`): introduces `@talex-touch/utils/remote-companion` shared protocol contracts and Cloudflare Workers blind relay routes in `apps/nexus-api` so ciphertext-only session traffic bridges desktop and mobile without exposing plaintext.
- Mobile TuffEx Polish & Automated Release CI/CD (`#2499`): hardens mobile WebKit glass fallback, coarse-pointer 44px touch targets, Dynamic Island safe-area toast layering, and adds `.github/workflows/mobile-release.yml` for TestFlight, Android APK/AAB, and PWA releases.

## What's Changed

- Tuff Mobile Companion & E2EE Protocol (`#2499`):
  - **Mobile Client (`apps/tuff-mobile`)**: delivers session continuation, encrypted session inspection, mid-turn steering, human approval cards, stream subscription UI (live production event publishing pending wiring from desktop session bus), mobile navigation/drawer/tab bar layout, safe-area Dynamic Island toast spacing, and workspace lint/orphan-test registration.
  - **Shared E2EE Contract (`@talex-touch/utils/remote-companion`)**: unifies transport envelopes, pairing payload schemas, and cross-runtime E2EE interop tests between Node and WebCrypto.
- Desktop Pairing Bridge & Blind Relay (`#2499`):
  - **Desktop Remote Companion Module (`apps/core-app`)**: adds encrypted bridge management, vault guard enforcement, device revocation, bounded WebSocket replay, Settings pairing view with pure SVG QR codes, and DP8 architectural matrix registration.
  - **Blind Relay (`apps/nexus-api`)**: implements pairing handshake and blind relay endpoints that forward encrypted session payloads for cross-network desktop-to-mobile session handoff.
- Mobile TuffEx Hardening & Release Automation (`#2499`):
  - **TuffEx Mobile Ergonomics**: improves WebKit backdrop fallback, touch scroll bounce handling, and 44px coarse-pointer hit targets across drawers, toasts, and stream pills.
  - **Mobile CI & Release Pipeline**: adds `.github/workflows/mobile-ci.yml` and `.github/workflows/mobile-release.yml` covering web/E2EE verification, native iOS/Android preparation, TestFlight distribution, Android APK/AAB packaging, and PWA deployment.
