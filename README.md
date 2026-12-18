# OysterunCore

**Oysterun** lets you run a local Host on your Mac or Linux machine and chat
with your coding agents (Claude Code, Codex, Grok, Antigravity, OpenCode) from
any browser or mobile app.

`OysterunCore` is the open-source primary repository for the user-facing
Oysterun product:

- `bin/oysterun.mjs` & `host-service/` — local Oysterun Host CLI and service
- `dev/client/` — Web client, shared connectivity layer, and iOS/Android Capacitor App source
- `skills/` — single-source Oysterun product Skills packaged with the Host
- `static/site_source/` — source files for `oysterun.com` documentation & guides (built to `static/site/` in CI & deploy)
- `tool_scripts/` — Host lifecycle/update scripts, Capacitor sync helpers, static-site build/test tools, npm packaging, and boundary guards

> **Open-Source Scope:** [`GoatWang/OysterunCore`](https://github.com/GoatWang/OysterunCore)
> contains the open-source user-facing Oysterun product (Host CLI/service, Web
> UI, iOS/Android Capacitor App source, product Skills, and `oysterun.com`
> documentation source). Oysterun Cloud (`api.oysterun.com`) and Oysterun
> Managed Tunnel are closed-source operated services and are not part of this
> repository. See [`LICENSE.md`](./LICENSE.md).

## Install

```bash
npm install -g oysterun@latest --prefer-online
oysterun --version
oysterun setup
oysterun
```

To install the latest beta channel release:

```bash
npm install -g oysterun@beta --prefer-online
```

## Update

```bash
oysterun service:update --channel latest
# or for beta:
oysterun service:update --channel beta
oysterun service:status
```

## Build From Source

Requires Node.js >= 20 (Node 22 recommended).

```bash
npm ci
npm --prefix host-service ci
npm --prefix dev/client/web-chat ci

# Build the web-chat bundle
npm --prefix dev/client/web-chat run build

# Build the static website (outputs to gitignored static/site/)
npm run site:build

# Run setup and start the Host locally
node host-service/setup.mjs
node host-service/server.mjs
```

## Local iOS & Android Signing Overrides

The public repository ships placeholder app identifiers (`com.example.oysteruncore.*`)
and placeholder signing team IDs (`TEAMID1234`). Never commit real signing keys,
provisioning profiles, or production bundle IDs.

- **iOS:** Copy `dev/client/web-chat/ios/oysterun.local.xcconfig.example` to
  `dev/client/web-chat/ios/oysterun.local.xcconfig` (gitignored) and set your
  own `OYSTERUN_DEVELOPMENT_TEAM`. Running `tool_scripts/sync_routec_capacitor_ios.sh`
  writes synced `OYSTERUN_CAPACITOR_APP_ID` / `OYSTERUN_CAPACITOR_APP_NAME` to
  `dev/client/web-chat/ios/oysterun.sync.xcconfig` (gitignored) without
  overwriting `oysterun.local.xcconfig`. All four iOS xcconfig files (`debug`,
  `beta`, `beta-testflight`, `release`) include both local files via `#include?`.
- **Android:** Copy `dev/client/web-chat/android/oysterun.local.properties.example`
  to `dev/client/web-chat/android/oysterun.local.properties` (gitignored) and
  set `OYSTERUN_CAPACITOR_APP_ID` and `OYSTERUN_CAPACITOR_APP_NAME` before
  running `tool_scripts/sync_routec_capacitor_android.sh`. For signed release
  builds, pass `OYSTERUN_ANDROID_UPLOAD_SIGNING=/path/to/local-upload.properties`.

Official Oysterun Cloud push notifications and pairing require the official
Oysterun app identity and are not expected to work from forked app builds.

## Checks & Testing

```bash
# Public-repo boundary guard (blocks private/secret leaks)
npm run check:boundary
npm run test:boundary

# Single-source product Skill validation
npm run check:skills

# Test manifest completeness check
npm run test:manifest

# Build and test the static website
npm run site:build
npm run site:test
```

## How to Contribute

The most helpful way to contribute to Oysterun is **not code** — it is clear,
actionable feedback in [GitHub Issues](https://github.com/GoatWang/OysterunCore/issues):

- **Screenshots or short screen recordings** showing the exact UI state or problem
- **Detailed feature descriptions or bug reports** (what you are trying to do,
  what happened vs. what you expected, reproduction steps, and your OS / browser
  / device)

### Branches & Pull Requests

- **`beta`** (default branch): Active development and integration branch. Small,
  focused bug-fix or documentation pull requests targeting **`beta`** are
  welcome. For larger changes or new features, please open a
  [GitHub Issue](https://github.com/GoatWang/OysterunCore/issues) to discuss the
  use case and design before writing code.
- **`main`**: Stable release line matching the latest published `oysterun@latest`
  release on npm.

Pull requests targeting `beta` automatically run GitHub Actions CI (boundary
guard, skill validation, web-chat build, static-site build & tests, and public
automated tests).

## License

- `dev/client/web-chat/` (Cinny-derived UI): **AGPL-3.0**
- Remaining Oysterun-authored core code: **MIT**
- Oysterun Cloud & Managed Tunnel: closed-source operated services (excluded)

See [`LICENSE.md`](./LICENSE.md) for full details.
