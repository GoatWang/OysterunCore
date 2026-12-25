---
title: Restart your Host
description: How do I restart the Host without installing an Oysterun update?
section: guides
group: your-host
order: 8
features: [host-restart]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - dev/client/web-chat/src/oysterun/OysterunLifecycleOverlay.tsx
screens:
  - { screen: "Host Preferences", section: "Connection & QR", heading: "restart-host", order: 10 }
product_version: 1.6.0-beta.42
updated: 2026-12-25
---

Start the same installed Oysterun version again.

Restarting interrupts active replies, terminal commands, Loops, and Scheduler work; that active work is not replayed.

## Restart the Host {#restart-host}

1. Choose **Host Preferences** under **OYSTERUN**. On a phone, open the top-left **>|** drawer first. Then open **Connection & QR**.
2. Save any pending Host Preferences changes.
3. Wait until active work can be interrupted, then choose **Restart Host**. It begins immediately.
4. Keep the page open during the countdown.

![Restart Host button in Connection & QR](media/restart-host-control.webp "Restart Host restarts Oysterun and uses a restart snapshot to restore previously running Sessions without replaying interrupted prompts. Choose ⓘ beside Connection & QR for details."){.small}

Success means the page reconnects and shows the Host as connected.

- **After manually choosing Restart Host:** Oysterun saves a restart snapshot and attempts to restore previously running Sessions first (interrupted work is not replayed, so check the last completed reply before asking again). Once reconnected, check **Running Sessions** first; if any individual Session did not return, recover it from **Previous Sessions** or **Stopped** instead of creating a duplicate.
- **After an ordinary computer reboot (or a start without a valid restart snapshot):** Automatic recovery follows the **Automatic restore** switch. If it is off, restore Sessions manually in **Previous Sessions**—see [Auto-restore Sessions after restart](/guides/reopen-sessions-after-restart/en/index.html#manual-restore).

<details>
<summary>More details</summary>

If it does not reconnect:

1. Wait for the countdown to finish.
2. On the Host computer, reopen **Local address (this computer)**, usually `http://localhost:8802/app/sessions`. For remote access, reload **Oysterun Managed Endpoint** once **Managed Tunnel Status** is **Ready**. Both addresses are in **Host Preferences → Connection & QR** when remote access is on.
3. Use **Download diagnostic summary** if the recovery control appears.

</details>
