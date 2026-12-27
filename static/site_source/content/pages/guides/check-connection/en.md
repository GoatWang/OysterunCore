---
title: Check Tunnel connection and custom address
description: How do I check the Host address, connection status, and diagnostics?
section: guides
group: remote-access
order: 5
features: [managed-connectivity, connection-diagnostics]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostAccountSection.tsx
  - dev/client/web-chat/src/oysterun/oysterunTrafficLimit.ts
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Account & Remote", heading: "check-status", order: 10 }
  - { screen: "Host Preferences", section: "Connection & QR", heading: "check-status", order: 10 }
  - { screen: "Host Preferences", section: "Custom address", heading: "custom-address", order: 10 }
  - { screen: "Host Preferences", section: "Connection Diagnostics", heading: "check-diagnostics", order: 11 }
  - { screen: "Usage", section: "Tunnel Traffic", heading: "view-tunnel-traffic", order: 20 }
product_version: 1.6.0-beta.61
updated: 2026-12-25
---

Check whether your Host can be reached, and collect safe details when it cannot.

![Local address and Remote Access switch in Connection & QR](media/connection-section.webp "Check the status beside Remote Access. Choose ⓘ for details when available. The localhost:19650 port shown here is an illustrative example—use the address shown on your own screen."){.small}

## Check the connection status {#check-status}

New Hosts start in **Local only** mode. To enable remote access during setup, link a verified Apple or Google account. Existing Hosts can still use previously enabled remote connections without linking an account.

1. After signing in to Oysterun on your computer, open left sidebar **OYSTERUN → Host Preferences** (on a phone, tap the top-left **>|** drawer first), then open **Connection & QR**. If your phone cannot reach the Host, open the local address on the Host computer first.
2. Check **Remote Access**. Choose **ⓘ** when available to see what the status means.

| Remote Access | What to do |
|---|---|
| **Off (Account not bound)** | In **Account & Remote**, choose **Sign in to Enable Remote** or **Enable Remote Access (Phone QR)**. The switch stays disabled until you link an account. |
| **Off (Local only)** | Your account is still linked. Turn the switch back on without pairing again. |
| **Connecting…** | Wait for the Host to connect, then check again. |
| **On (Ready)** | Choose **Copy** beside **Oysterun Managed Endpoint** and open the address in a browser. |
| **Suspended** | Read the warning for your Host or account. You can still work locally. |

If you see **Unavailable**, check **Managed Tunnel Status** and the message below it.

Turning off **Remote Access** stops remote access and external website sharing while keeping your account linked. **Unbind Account** stops remote access and external website sharing and disconnects just this Host. Deleting the account removes the link for all its Hosts.

Success means Oysterun loads and shows the Host as connected. **Local address (this computer)** works only from the Host computer (or via `ssh -L 8802:localhost:8802 <user>@<server>`).

## Set a Custom address {#custom-address}

When your Host is bound to a verified account and Managed Tunnel is enabled, **OYSTERUN → Host Preferences → Connection & QR** shows the **Custom address** row (hidden in **Local only** mode; ready to save once **Managed Tunnel Status** is **Ready**) so you can choose a shorter Managed Endpoint name:

- **How to set and verify:** Enter a short name (for example `studio-mac`), click **Save**, and wait for confirmation. If the screen reports that the name is already taken or reserved, pick a different name and save again. Once saved, click **Copy** on the **Custom address** row (not the permanent **Oysterun Managed Endpoint** row), confirm the copied URL shows your new custom hostname, and open it in a browser to verify it loads.
- **Naming rules:** 3–32 lowercase letters, digits, or hyphens (`-`), starting with a letter, not starting with `h-`, with no trailing hyphen and no consecutive hyphens (`--`). Reserved and restricted names cannot be used.
- **Permanent address kept:** Your original `h-...` address stays active as a fallback, and **Generate Pairing QR** carries both the permanent address and custom name.
- **Unbind & 30-day hold:** Unbinding your account immediately stops remote access and external website sharing—including Managed Tunnel, TURN/WebRTC relay/peer connections, and remote Websites (returning the Host to **Local only** while keeping local files, Sessions, and Host password intact)—and holds your Custom address for **30 days** for your same account to rebind. If the Host is later bound to a different account, previously public or password-protected Websites stay visible only to the owner until the new owner explicitly publishes them again.
- **Renames and existing links:** Renaming is rate-limited; links you already shared keep their earlier address, and older app builds may need a fresh QR scan.

## Connect with your own fixed IP or domain {#direct-ip-or-domain}

If you use Oysterun's built-in Managed address, your Dashboard and published websites are already separated automatically (Managed websites use `https://<name>--sites.<domain>`), with no extra port setup needed.

If you already have network forwarding or your own HTTPS reverse proxy and want to connect directly on a **trusted LAN** (local network) with your own fixed IP, or over the internet with your own **HTTPS** domain, keep these two ports separate so visitors opening a shared website cannot touch your Oysterun sign-in:

- **Oysterun Dashboard (chat and agent management):** default port **`8802`**
- **Published websites (`/sites/...`):** default port **`8803`** (for example `http://<your-lan-ip>:8803/sites/...` on a trusted LAN, or `https://<your-domain>/sites/...` behind your HTTPS reverse proxy; if `8803` is busy during setup or first start, Oysterun picks a free port once and saves it without shifting it on later restarts—check **OYSTERUN → Web** or `oysterun service:status` to see the saved website port)

For complete step-by-step setup—including reverse-proxy forwarding headers, **Host Preferences → Connection & QR → Self-Hosted HTTPS Domain / Fixed IP**, CLI flags (`--self-hosted-url`, `--self-hosted-sites-url`), account-free phone push notifications, and the full `https://` vs plain `http://` capability matrix—see [Use Your Own HTTPS Domain or Fixed IP (Self-Hosted Access)](/guides/self-hosted-https-domain/en/index.html).

**About HTTPS:** Use plain `http://` only on a trusted LAN—never expose plain `http://` to the public internet, because traffic, passwords, and session tokens would not be encrypted in transit. Always put external access behind HTTPS (`https://`). In addition, on plain `http://` in a **web browser**, these two features are unavailable (the Oysterun App is not restricted by browser secure-context rules):

1. Browser push notifications
2. Browser microphone voice input

## Check connection diagnostics {#check-diagnostics}

1. Sign in to Oysterun, open left sidebar **OYSTERUN → Host Preferences** (on a phone, tap top-left **>|** first) → **Connection & QR**, expand **Connection Diagnostics**, and click **Refresh** to load the current route and connection state. (When the Host is in **Local only** mode, the **Connection Diagnostics** row is hidden—check **Local address (this computer)** and **Remote Access** status first.)
2. When you can open Oysterun, use the sidebar **Report a Bug** icon (or ask an Agent to draft a report) to send sanitized diagnostics directly to Oysterun Cloud — see [Report a bug from inside Oysterun](/guides/report-a-bug/en/index.html). For offline situations where the app cannot reach Cloud, wait until **Refresh** loads diagnostic data inside **Connection Diagnostics**, click **Copy Debug Info**, inspect the text, and remove anything private before sharing it.

Never share passwords, tokens, or a login QR payload.

| Managed Tunnel Status | Meaning |
|---|---|
| **Ready** | The managed connection is available |
| **Pending** | Wait and refresh |
| **Denied** or **Disabled** | The Managed Endpoint is not ready; include the visible status and your Oysterun version when reporting the problem |

## View tunnel traffic {#view-tunnel-traffic}

Choose **Usage** under **OYSTERUN**, then open **Tunnel Traffic**.

- This page tracks **Oysterun traffic** and **Site traffic** separately per UTC quota month (default 10 GB each; check the page for your Host's current allowance) along with the last 30 days, shows a notice at 80%, and provides a link if you need more traffic.
- Direct traffic is shown for visibility and does **not** count against your Managed quota.
- Hosts that do not use Managed Connectivity display **This Host does not use Oysterun Managed Connectivity**.

If you see **Oysterun traffic limit reached** (HTTP 429), the Host has used its monthly Oysterun allowance. Use the local address on the Host or its Direct URL on the same network. Retry the managed address after the quota resets at 00:00 UTC on the first day of the next month. Sites have a separate allowance.
