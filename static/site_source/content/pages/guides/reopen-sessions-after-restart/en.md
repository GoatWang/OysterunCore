---
title: Auto-restore Sessions after restart
description: How do I restore previous Sessions and recover from Restoring or Restore failed states?
section: guides
group: your-host
order: 9
features: [session-restore]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/sessions/SessionsSurface.tsx
  - host-service/server.mjs
screens:
  - { screen: "Host Preferences", section: "Session Workspace Restore", heading: "automatic-restore", order: 40 }
  - { screen: "Host Preferences", section: "Session Workspace Restore", heading: "manual-restore", order: 40 }
  - { screen: "Sidebar", section: "Stopped", heading: "restore-failed" }
product_version: 1.6.0-beta.42
updated: 2026-12-25
---

Bring back the **Sessions**—working conversations in project folders—that were open when the **Host** stopped. Oysterun reopens their provider conversations without replaying prompts or commands.

## Turn automatic restore on or off {#automatic-restore}

1. Choose **Host Preferences** under **OYSTERUN**; on a phone, open the top-left **>|** drawer first.
2. Open **Session Workspace Restore**.
3. Turn **Restore previous Sessions after restart** (the automatic-restore switch) on or off.
4. Save Host Preferences.

![Narrated walkthrough: turn on automatic restore](media/restore-toggle-en-narrated.mp4 "Narrated walkthrough showing the Automatic restore switch (the screenshot in Manual restore below shows the current manual restore controls).")

When it is on, Oysterun starts restoring after the Host returns. You can still use the sidebar and open conversations while this happens. A row marked **Restoring…** is still starting; wait instead of starting a duplicate Session.

## Restore manually {#manual-restore}

1. In the same section, expand **Previous Sessions**.
2. Choose **Restore** on a single Session, or choose **Restore all** to restore every eligible Session at once.
3. Check the status row for each Session's result.

![Session Workspace Restore with Automatic restore switch, expanded Previous Sessions (2), Restore all (2), and per-row Restore buttons](media/restore-controls.webp "Turn on Automatic restore, or expand Previous Sessions (2) to choose Restore on a single row or Restore all (2) for every eligible Session."){.small}

Success means the Session returns to **Running Sessions** with its conversation history. Work interrupted by the restart is not replayed; read the last completed reply before continuing.

## If Restore failed appears {#restore-failed}

**Restore failed** means Oysterun could not reopen that Session.

1. Open the failed row: in the computer sidebar, expand **Stopped** and open the row; on a phone, open the top-left **>|** drawer first.
2. Correct the reported problem (see the table).
3. Open the failed row's **⋯** menu and choose **Resume Chat**.

Success means the Session appears under **Running Sessions**.

| Problem | Fix |
|---|---|
| Its project folder is missing | **To keep the same conversation history:** restore the folder to its original path, then open the failed row's **⋯** menu and choose **Resume Chat**. **If the original folder cannot be brought back:** choose **New Session** under **OYSTERUN** to start a new Session in a different **Start Folder** (this starts a separate conversation history; see [first-Session steps](/getting-started/install/en/index.html#first-session)). |
| Its AI tool is missing or signed out | Follow [Install and sign in to one Provider](/getting-started/install/en/index.html#choose-provider), then choose **Resume Chat** on the failed row |

Do not create a replacement Session until you have checked the failed row, or you may split the conversation history.
