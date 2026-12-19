---
title: Understand Managed Relay Usage (Bootstrap, STUN Direct, and TURN)
description: How do Bootstrap, STUN Direct, and TURN work, and which traffic counts toward monthly Managed Relay Usage?
section: guides
group: remote-access
order: 6
features: [managed-connectivity, managed-relay-usage]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/settings/managedRelayUsageText.ts
screens:
  - { screen: "Host Preferences", section: "Connection", heading: "how-usage-is-counted", order: 12 }
  - { screen: "Usage", section: "Tunnel Traffic", heading: "how-usage-is-counted", order: 21 }
product_version: 1.6.0-beta.61
updated: 2026-12-19
---

Oysterun starts **Local only** by default and activates Managed Relay (Bootstrap, STUN Direct, and TURN) only when you bind your Host to a verified Apple or Google account (no grace period). Unbinding or deleting your account stops Managed Tunnel and TURN/WebRTC immediately while leaving local access intact. Here is how the three remote paths work and which ones count toward your monthly Managed Relay Usage.

![Bootstrap, STUN Direct, and TURN paths between Phone/Browser and Host](media/paths-en.webp "Oysterun automatically upgrades from Bootstrap to encrypted peer-to-peer STUN Direct, falling back to TURN only when strict firewalls block direct traffic.")

## The three connection paths {#three-paths}

1. **Bootstrap (counts toward Relay quota):** The starting doorway when you open your Host's `*.tunnel.oysterun.com` address. It loads the initial web app and helps your browser and Host exchange WebRTC handshake details. As soon as a direct WebRTC channel opens, live traffic upgrades off Bootstrap.
2. **STUN Direct (0 Relay quota):** The preferred path. A tiny STUN lookup helps your phone and computer talk directly peer-to-peer (encrypted with DTLS/WebRTC). Because data travels straight between your devices without passing through Oysterun's relay server, it uses zero Managed Relay quota.
3. **TURN (counts toward Relay quota):** The automatic safety net. Some corporate Wi-Fi networks or strict mobile carriers block direct peer-to-peer connections. When STUN Direct cannot punch through, Oysterun switches to TURN so your encrypted WebRTC traffic rides through Oysterun's relay server instead of disconnecting.

## How Managed Relay Usage is counted {#how-usage-is-counted}

| Connection path | Passes through Oysterun Relay? | Counts toward monthly Relay quota? |
|---|---|---|
| **Local / LAN** (`localhost` or home IP) | No | No |
| **STUN Direct** (WebRTC P2P) | No (encrypted device-to-device) | No |
| **Bootstrap** | Yes (outbound egress from Relay) | Yes |
| **TURN** | Yes (outbound egress from Relay) | Yes |

Managed Relay Usage tracks **Bootstrap and TURN egress** for the current **UTC calendar month** (resetting on the 1st of each month at 00:00 UTC). Your Host's Oysterun App/Chat traffic and your published Websites each have their own separate monthly allowance—check **Usage → Tunnel Traffic** anytime.

## Privacy and security {#privacy-and-security}

- All Managed Tunnel and WebRTC paths are encrypted in transit (HTTPS/TLS for Bootstrap, DTLS for STUN Direct and TURN).
- Oysterun only tracks aggregate byte counters for quota enforcement—never your chat content, files, or prompts.

Want the deep technical dive? Read our engineering blog post: [Under the Hood of Oysterun Managed Tunnel: Bootstrap, STUN, TURN, The Seamless Switch, and How It Differs from ngrok & Tailscale](https://oysterun.com/blog/how-oysterun-connects/en/index.html).
