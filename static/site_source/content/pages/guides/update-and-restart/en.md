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

- **Mac app (.dmg)** — Click the **Oysterun Host.app** icon in the menu bar and choose **Update Available** when shown to open **Update**. If the app asks you to reinstall, [download the Mac app](https://oysterun.com/download) for Apple Silicon with macOS 13 or later.
- **Terminal installation (CLI/npm)** — Use **Host Preferences → Update** to update the installed Host package. The terminal equivalent is `oysterun service:update --channel latest` for stable releases or `oysterun service:update --channel beta` for beta releases.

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
