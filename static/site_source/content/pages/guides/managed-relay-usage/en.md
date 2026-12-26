---
title: Understand Managed Relay Usage (Bootstrap, STUN Direct, and TURN)
description: How do Bootstrap, STUN Direct, and TURN work, and which traffic counts toward monthly Managed Relay Usage?
section: guides
group: remote-access
order: 6
features: [managed-connectivity, managed-relay-usage]
sources:
  - dev/client/web-chat/src/oysterun/oysterunTrafficLimit.ts
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/settings/managedRelayUsageText.ts
screens:
  - { screen: "Host Preferences", section: "Connection & QR", heading: "how-usage-is-counted", order: 12 }
  - { screen: "Usage", section: "Tunnel Traffic", heading: "how-usage-is-counted", order: 21 }
product_version: 1.6.0-beta.61
updated: 2026-12-25
---

New Hosts start in **Local only** mode. To enable remote access during setup, link a verified Apple or Google account. Existing Hosts can still use previously enabled remote connections without linking an account.

In **Host Preferences → Connection & QR**, turning off **Remote Access** keeps your account linked. Check the [connection status](/guides/check-connection/en/index.html#check-status) before troubleshooting traffic.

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

In **Host Preferences → Connection & QR**, check **Managed Relay Usage**. **Oysterun traffic** covers the dashboard and chat. **Site traffic** covers published websites. You can also see both in **Usage → Tunnel Traffic**.

When you connect directly to your own computer over Tailscale, that connection does not use your Oysterun Managed Relay quota. When others open a public website you share, traffic that passes through the Oysterun Managed Relay still counts toward site traffic.

Each allowance resets on the first day of the month at 00:00 UTC. If only **Site traffic** runs out, shared sites pause through the relay while the dashboard remains available.

If you see **Oysterun traffic limit reached** (HTTP 429), the Host has used its monthly Oysterun allowance. Use the local address on the Host or its Direct URL on the same network. Retry the managed address after the next reset.

## Privacy and security {#privacy-and-security}

- All Managed Tunnel and WebRTC paths are encrypted in transit (HTTPS/TLS for Bootstrap, DTLS for STUN Direct and TURN).
- Oysterun only tracks aggregate byte counters for quota enforcement—never your chat content, files, or prompts.

Want the deep technical dive? Read our engineering blog post: [Under the Hood of Oysterun Managed Tunnel: Bootstrap, STUN, TURN, The Seamless Switch, and How It Differs from ngrok & Tailscale](https://oysterun.com/blog/how-oysterun-connects/en/index.html).
