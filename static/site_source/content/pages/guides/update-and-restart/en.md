---
title: Update and restart Oysterun to the latest version
description: How do I check for an Oysterun update, install it, and recover if it fails?
section: guides
group: your-host
order: 7
features: [host-update, update-recovery]
sources:
  - desktop/macos/OysterunHostApp/main.swift
  - bin/oysterun.mjs
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - dev/client/web-chat/src/oysterun/OysterunLifecycleOverlay.tsx
  - host-service/update-memory-preflight.mjs
  - host-service/host-lifecycle-recovery.mjs
screens:
  - { screen: "Host Preferences", section: "Update", heading: "before-update", order: 30 }
  - { screen: "Host Preferences", section: "Update", heading: "update-restart", order: 30 }
product_version: 1.6.0-beta.42
updated: 2026-12-25
---

Choose the update method for your installation.

- **Mac app (.dmg) and macOS installer (Shared Standalone Core)** — Both the Mac app and official macOS installer share the per-account Host Core at `~/Library/Application Support/Oysterun/Core/`. Use **Host Preferences → Update** (or click **Update Available** in the **Oysterun Host.app** menu bar) to update the shared Core without touching the signed app bundle.
- **Terminal installation (Linux / CLI/npm)** — Use **Host Preferences → Update** to update the installed Host package. The terminal equivalent is `oysterun service:update --channel latest` for stable releases or `oysterun service:update --channel beta` for beta releases.

## Replacing Oysterun Host.app in Finder (When Required) {#macos-finder-replace}

Only when an update explicitly requires replacing `Oysterun Host.app` in Applications and macOS administrator authorization is needed:

1. Confirm the active Core runs independently at `~/Library/Application Support/Oysterun/Core/`, no other macOS user account is using the app, and no update or recovery is in progress. (If your Host still runs from inside an older app bundle, follow the [Agent Migration Guide](#macos-legacy-migration) below instead.)
2. Choose **Quit Oysterun App (`⌘Q`)** from the menu bar so only the menu bar UI closes while your independent Core keeps running.
3. Open the verified downloaded `.dmg`, drag **Oysterun Host.app** into the original Applications folder, confirm **Replace**, and complete macOS administrator authorization in the system prompt.
4. Eject the disk image, reopen **Oysterun Host.app** from Applications, verify the updated app version and signature, and confirm it reattaches to the same running Core and Host identity.

## Migrating a Legacy macOS Installation (Agent Migration Guide) {#macos-legacy-migration}

If an older macOS Host still runs from inside `Oysterun Host.app` or a legacy npm prefix, keep the existing Host data root (`~/.oysterun` or your custom config directory), Host identity, and login auto-start preference intact:

1. **Inventory first (read-only):** From an independent terminal or Agent outside the Host being migrated, record the macOS user account, config root, `local_host_id`, running LaunchAgents (`launchctl print`), listening port, active Sessions, Scheduler schedules, and existing login auto-start setting (never infer login preference from whether the Host is currently running, and never replace a missing legacy field with the fresh-install default).
2. **Stop safely and back up consistently:** Stop the legacy service cleanly, verify zero remaining database holders (`lsof`), and take a consistent SQLite backup covering Matrix, tool events, `oysterun.sqlite` (Scheduler), search index, attachments, external media, config, and service definitions (never copy live active WAL files blindly).
3. **Switch once to Shared Standalone Core:** Install the verified macOS release for the same account and data root without resetting or re-registering the Host. Verify that App, CLI, and login service all resolve the same Core version and `local_host_id` with `status=ok` and `host_local_ready=true`, then verify existing Sessions, history, attachments, Scheduler runs, and remote access. If an unsafe downgrade is detected after newer writes, keep the current data and diagnostics instead of overwriting with an older snapshot.

## Before an update {#before-update}

1. Choose **Host Preferences** under **OYSTERUN**. On a phone, open the top-left **>|** drawer first.
2. Open **Update**, then choose **Check for updates**.

The page shows **Current Version**, **Newest Version**, and whether an update is available.

| A Mac or Ubuntu Host needs | |
|---|---|
| Free disk space during the update | At least 2 GiB (GiB is another unit for storage size, close to GB) |
| Processor | At least one processor core (one CPU core; most computers have several) |
| Memory | 2 GB, or 1 GB plus about 2 GB of Linux swap |

Swap is disk space that Linux temporarily uses like memory. If the memory check fails, use the [Linux swap steps](/getting-started/install/en/index.html#add-linux-swap).

## Update & Restart {#update-restart}

1. When an update is available, choose **Update & Restart**.
2. Review the versions, then choose **Confirm Update & Restart**.
3. Keep the page open. The progress window shows the package check, installation, restart countdown, reconnection, and final result.
4. After the page reconnects, confirm that Oysterun shows the Host as connected.

| After the restart | |
|---|---|
| Sessions that were open before | Restored |
| Work active at that moment: a reply, terminal command, Loop turn, or Scheduler run | Interrupted and not replayed |

To start the same version again without installing an update, see [Restart your Host](/guides/restart-host/en/index.html).

<details>
<summary>More details</summary>

If the new Host cannot become ready, Oysterun attempts to return to the previous working package automatically. If recovery needs your action, use the button shown, such as **Restore and restart**.

Choose **Download diagnostic summary** when you need to send a safe summary to Oysterun support; check it before sharing and never include passwords or tokens.

</details>
