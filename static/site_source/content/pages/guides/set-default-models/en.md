---
title: Set the default model for each AI tool
description: How do I choose the model used by new Claude, Codex, Grok, Antigravity, or OpenCode Sessions?
section: guides
group: your-host
order: 3
features: [provider-model-defaults]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Claude Runtime Defaults", heading: "choose-default-model", order: 80 }
  - { screen: "Host Preferences", section: "Claude Runtime Defaults", heading: "refresh-model-list", order: 80 }
  - { screen: "Host Preferences", section: "Codex Runtime Defaults", heading: "choose-default-model", order: 81 }
  - { screen: "Host Preferences", section: "Codex Runtime Defaults", heading: "refresh-model-list", order: 81 }
  - { screen: "Host Preferences", section: "Grok Runtime Defaults", heading: "choose-default-model", order: 82 }
  - { screen: "Host Preferences", section: "Grok Runtime Defaults", heading: "refresh-model-list", order: 82 }
  - { screen: "Host Preferences", section: "Antigravity Runtime Defaults", heading: "choose-default-model", order: 83 }
  - { screen: "Host Preferences", section: "Antigravity Runtime Defaults", heading: "refresh-model-list", order: 83 }
  - { screen: "Host Preferences", section: "OpenCode Runtime Defaults", heading: "choose-default-model", order: 84 }
  - { screen: "Host Preferences", section: "OpenCode Runtime Defaults", heading: "refresh-model-list", order: 84 }
product_version: 1.6.0-beta.42
updated: 2026-11-17
---

Choose which model new Sessions use for each AI tool. A model is the AI version an AI tool uses to answer and work.

This applies to new Sessions only; a Session that is already running keeps its model.

![The Codex Model field and refresh button](media/default-model.webp "Each installed AI tool has a Model field and a ↻ button for refreshing its model list.")

## Choose a default model {#choose-default-model}

1. Choose **Host Preferences** under **OYSTERUN**. On a phone, open the top-left **>|** drawer first.
2. Find the matching runtime defaults: **Claude**, **Codex**, **Grok**, **Antigravity**, or **OpenCode**.
3. In that section's **Model** field, choose the model you want.
4. Choose **Save**.

The saved model is selected when you start a new Session with that AI tool. Repeat these steps for each installed tool you use.

## Refresh a missing model list {#refresh-model-list}

If the list is empty or a newly installed model is missing:

1. Press the **↻** button beside the Model field.
2. Choose the model, then save.

| You see | What to do |
|---|---|
| A time after **Last successful refresh** | Refresh worked; the Model list is selectable |
| **Not installed** | Install and sign in to the tool, then press ↻ again |
| **Update required** | Update the tool, then press ↻ again |

<details>
<summary>More details</summary>

To install or sign in, follow [Install and sign in to one Provider](/getting-started/install/en/index.html#choose-provider).

If refresh still fails, open the sidebar **Report a Bug** icon (or ask an Agent to draft a bug report) to submit the visible error directly to Oysterun Cloud — see [Report a bug from inside Oysterun](/guides/report-a-bug/en/index.html). Never include passwords or login tokens.

</details>
