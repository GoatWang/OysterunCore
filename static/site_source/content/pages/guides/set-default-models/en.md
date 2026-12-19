---
title: Choose your default AI tool and Session model
description: How do I set the default AI runtime in Host Preferences and pick or refresh a model in Session Setup?
section: guides
group: your-host
order: 3
features: [provider-model-defaults]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Default Runtime", heading: "choose-default-model", order: 80 }
  - { screen: "Session Setup", section: "Model", heading: "refresh-model-list", order: 81 }
product_version: 1.6.0-beta.60
updated: 2026-12-19
---

In Oysterun, you choose your **Default Runtime** (default AI tool) in **Host Preferences**, and pick or refresh the **Model** inside **Session Setup** when starting a conversation.

## Choose a default AI tool and model {#choose-default-model}

### 1. Set your default AI tool (Host Preferences) {#default-runtime}

1. Choose **Host Preferences** under **OYSTERUN**. On a phone, open the top-left **>|** drawer first.
2. Under **Default Runtime**, pick the default tool for new Sessions (**Claude**, **Codex**, **Grok**, **Antigravity**, or **OpenCode**).
3. Choose **Save**.

### 2. Choose the model for a new Session (Session Setup) {#session-model}

1. Select **New Session** to open **Session Setup**.
2. Pick your **Agent Runtime**, then choose the **Model** you want from the dropdown (and reasoning effort, if supported by that model).
3. Start the Session. For supported providers, you can also switch models mid-session from Chat.

## Refresh a missing model list {#refresh-model-list}

If the **Model** list in **Session Setup** is empty or a new model is missing:

1. Press the **↻** (refresh) button beside the Model field in **Session Setup**.
2. Wait for the list to reload, then select your model.

| You see | What to do |
|---|---|
| Updated model list | Select the model and start the Session |
| **Not installed** | Install and sign in to the tool on this Host, then press ↻ again |
| **Update required** | Update the tool in **Host Preferences**, then return to Session Setup and press ↻ |

<details>
<summary>More details</summary>

To install or sign in, follow [Install and sign in to one Provider](/getting-started/install/en/index.html#choose-provider).

If refresh still fails, open the sidebar **Report a Bug** icon (or ask an Agent to draft a bug report) to submit the visible error directly to Oysterun Cloud — see [Report a bug from inside Oysterun](/guides/report-a-bug/en/index.html). Never include passwords or login tokens.

</details>
