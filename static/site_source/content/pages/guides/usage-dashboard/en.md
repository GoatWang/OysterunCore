---
title: "Usage dashboard: AI plan limits, tokens, traffic, and machine stats"
description: Track AI subscription limits, Host token statistics, tunnel relay traffic, and computer load in one view.
section: guides
group: your-host
order: 5
features: [usage-dashboard, plan-limits, token-usage, tunnel-traffic, machine-stats]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/usage/UsageSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/usage/TunnelTraffic.tsx
  - dev/client/web-chat/src/oysterun/surfaces/usage/MachineStats.tsx
screens:
  - { screen: "Usage", section: "Plan Limits", heading: "plan-limits", order: 60 }
  - { screen: "Usage", section: "Token Usage Statistics", heading: "token-stats", order: 61 }
  - { screen: "Usage", section: "Tunnel Traffic", heading: "tunnel-traffic", order: 62 }
  - { screen: "Usage", section: "Machine", heading: "machine-stats", order: 63 }
product_version: 1.6.0-beta.60
updated: 2026-12-19
---

Open **Usage** under **OYSTERUN** in the sidebar (on a phone, tap the top-left **>|** drawer first) to inspect four tabs: AI subscription limits, local token usage, tunnel relay traffic, and machine load.

## AI Plan Limits {#plan-limits}

Check the current usage percentage and reset countdowns (such as 5-hour and 7-day windows) across **Claude**, **Codex**, **Grok**, **Antigravity**, and **OpenCode**.

- **Different scopes:** Plan limits reflect your **entire provider account** (including work done outside Oysterun), while **Token Usage Statistics** only count Oysterun work on this Host—so the two numbers do not always match.
- If a provider uses an API-key login or does not expose plan limits, its card states the reason directly.

## Token Usage Statistics {#token-stats}

Review token usage for Oysterun work on this Host across **Today**, **Week**, **Month**, and **Year** views, broken down by provider and model.

## Tunnel Traffic {#tunnel-traffic}

Check your Managed Tunnel relay traffic and remaining allowance. Direct WebRTC connections do not consume relay quota for ordinary chat and file transfers; see [Managed Relay Usage](/guides/managed-relay-usage/en/index.html) for details.

## Machine Stats {#machine-stats}

Check your Host's CPU, memory, and system load so you can spot resource pressure when running several Sessions at once.

> Looking for the optional anonymous daily telemetry switch? See [Turn usage statistics on or off](/guides/turn-usage-statistics-on-or-off/en/index.html).
