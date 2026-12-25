---
title: Change your Host name and default folder
description: How do I rename my Host or change the folder Oysterun can browse?
section: guides
group: your-host
order: 2
features: [host-display-name, default-browse-root]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Host Identity & Folder", heading: "change-host-name", order: 60 }
  - { screen: "Host Preferences", section: "Host Identity & Folder", heading: "change-default-folder", order: 60 }
product_version: 1.6.0-beta.42
updated: 2026-12-25
---

Rename this Host, or change the top-level folder Oysterun can browse.

Both settings are in **Host Preferences** → **Host Identity & Folder**. On a computer, choose **Host Preferences** under **OYSTERUN**. On a phone, open the top-left **>|** drawer first.

![Host Identity & Folder with Host Display Name and Default Browse Root](media/host-name-and-default-folder.webp "Choose ⓘ to see how the project folder affects your options."){.small}

## Change the Host name {#change-host-name}

1. In **Host Display Name**, enter a name that helps you recognize this computer.
2. Choose **Save**.

The new name appears after the save succeeds. It does not change the Host URL or your Sessions.

## Change the default folder {#change-default-folder}

**Default Browse Root** is the top-level folder Oysterun can browse. Your project folders go inside it.

Only folders directly inside **Project Root** (**Default Browse Root**) support Oysterun Website, Scheduler and one-click Skill updates. For example, if the root is `Projects`, choose `Projects/Sales`. A deeper folder such as `Projects/Sales/Reports` lacks these features.

1. In **Default Browse Root**, enter an existing folder, or choose the folder button and select one.
2. Choose **Save**.

| After saving | What changes |
|---|---|
| New folder choices | Start from the saved path |
| Existing Sessions | Keep their own Start Folder |

<details>
<summary>More details</summary>

If Oysterun says the folder is required or unavailable, select an existing folder and save again.

</details>
