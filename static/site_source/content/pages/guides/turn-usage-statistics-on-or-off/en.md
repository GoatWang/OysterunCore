---
title: Turn usage statistics on or off
description: How do I enable or disable Oysterun daily usage statistics?
section: guides
group: your-host
order: 6
features: [daily-telemetry]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - host-service/host-telemetry.mjs
screens:
  - { screen: "Host Preferences", section: "Help improve Oysterun?", heading: "change-daily-report", order: 50 }
product_version: 1.6.0-beta.61
updated: 2026-12-19
---

Turn the optional daily usage report on or off (**Help improve Oysterun?** defaults to **ON** during both Desktop `/app/setup` and terminal Setup, and can be changed anytime in **Host Preferences**). When enabled, your Host sends one anonymous daily summary directly to Oysterun Cloud (no third-party analytics) after each completed local day, with up to 30 completed days of offline catchup and 45-day Cloud retention. It uses a random local ID not linked to your account or email, and turning it off immediately clears unsent local counts.

| Sent | Never sent |
|---|---|
| Random local telemetry ID (not linked to your account, email, or Host identity), Oysterun version, OS, CPU architecture, Node.js major version, daily active flag, and aggregate feature-use counts | Conversation content, prompts, files, file paths, terminal output, project names, credentials, or secrets |

![The Daily report control in Host Preferences](media/daily-report.png "Send daily report is off in this example; changing it requires saving Host Preferences.")

## Change the daily report setting {#change-daily-report}

1. Choose **Host Preferences** under **OYSTERUN**. On a phone, open the top-left **>|** drawer first.
2. Find **Help improve Oysterun?** → **Daily report**.
3. Turn **Send daily report** on or off.
4. Choose **Save**.

<details>
<summary>More details</summary>

If saving fails, leave the switch at its previous state and use the sidebar **Report a Bug** icon (or ask an Agent to draft a bug report) to report the visible error directly to Oysterun Cloud — see [Report a bug from inside Oysterun](/guides/report-a-bug/en/index.html). Never include passwords or login tokens.

</details>
