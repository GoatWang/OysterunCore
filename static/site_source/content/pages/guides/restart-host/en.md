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
  - { screen: "Host Preferences", section: "Connection", heading: "restart-host", order: 10 }
product_version: 1.6.0-beta.42
updated: 2026-11-17
---

Start the same installed Oysterun version again.

Restarting interrupts active replies, terminal commands, Loops, and Scheduler work; that active work is not replayed.

## Restart the Host {#restart-host}

1. Choose **Host Preferences** under **OYSTERUN**. On a phone, open the top-left **>|** drawer first. Then open **Connection**.
2. Save any pending Host Preferences changes.
3. Wait until active work can be interrupted, then choose **Restart Host**. It begins immediately.
4. Keep the page open during the countdown.

![The Restart Host control and its restore warning.](media/restart-host-control.webp "Restart Host keeps the installed version and restores existing Sessions after the restart.")

Success means the page reconnects and shows the Host as connected. Existing Sessions are then restored; see [Bring back your Sessions after a restart](/guides/reopen-sessions-after-restart/en/index.html).

<details>
<summary>More details</summary>

If it does not reconnect:

1. Wait for the countdown to finish.
2. Reload the **Managed Endpoint**—the Host's own address for reaching it from outside. This is the **Host URL** shown by Setup; find it again under **Host Preferences** → **Connection** → **Oysterun Managed Endpoint**, then choose **Copy**.
3. Use **Download diagnostic summary** if the recovery control appears.

</details>
