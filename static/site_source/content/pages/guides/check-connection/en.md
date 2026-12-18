---
title: Check Tunnel connection and custom address
description: How do I check the Host address, connection status, and diagnostics?
section: guides
group: remote-access
order: 5
features: [managed-connectivity, connection-diagnostics]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Connection", heading: "check-status", order: 10 }
  - { screen: "Host Preferences", section: "Custom address", heading: "custom-address", order: 10 }
  - { screen: "Host Preferences", section: "Connection Diagnostics", heading: "check-diagnostics", order: 11 }
  - { screen: "Usage", section: "Tunnel Traffic", heading: "view-tunnel-traffic", order: 20 }
product_version: 1.6.0-beta.55
updated: 2026-12-12
---

Check whether your Host can be reached, and collect safe details when it cannot.

![The Connection section in Host Preferences](media/connection-section.webp "Connection shows the local address, Managed Endpoint, and Custom address controls.")

## Check the connection status {#check-status}

1. Choose **Host Preferences** under **OYSTERUN**. On a phone, open the top-left **>|** drawer first. Then open **Connection**.
2. Check **Managed Tunnel Status**. **Ready** means the managed connection is available.
3. Under **Oysterun Managed Endpoint**, choose **Copy** to copy the Host's own address for reaching it from outside.
4. Open that address in a browser.

Success means Oysterun loads and shows the Host as connected. **Local address (this computer)** works only from the Host computer.

## Set a Custom address {#custom-address}

When Managed Tunnel is enabled and has an endpoint, **Connection** shows the **Custom address** row (ready to save once **Managed Tunnel Status** is **Ready**) so you can choose a shorter Managed Endpoint name:

- **Naming rules:** 3–32 lowercase letters, digits, or hyphens (`-`), starting with a letter and not starting with `h-`.
- **Permanent address kept:** Your original `h-...` address stays active as a fallback, and **Generate Login QR** carries both the permanent address and custom name.
- **Renames and existing links:** Renaming is rate-limited; links you already shared keep their earlier address, and older app builds may need a fresh QR scan.

## Connect with your own fixed IP or domain {#direct-ip-or-domain}

If you use Oysterun's built-in Managed address, your Dashboard and published websites are already separated automatically (Managed websites use `https://<name>--sites.<domain>`), with no extra port setup needed.

If you connect directly with your own fixed IP, LAN address, or domain, keep these two ports separate so visitors opening a shared website cannot touch your Oysterun sign-in:

- **Oysterun Dashboard (chat and agent management):** default port **`8802`**
- **Published websites (`/sites/...`):** default port **`8803`** (for example `http://<your-ip-or-domain>:8803/sites/...`; if `8803` is busy during setup or first start, Oysterun picks a free port once and saves it in Host config as `site_port` without shifting it on later restarts)

**About HTTPS:** Without an HTTPS domain (connecting over plain `http://`), only the **web browser** is limited on these two features (the Oysterun App is not restricted):

1. Browser push notifications
2. Browser microphone voice input

## Check connection diagnostics {#check-diagnostics}

1. Open **Connection Diagnostics**, then choose **Refresh**. The rows show the current route and connection state.
2. When you can open Oysterun, use the sidebar **Report a Bug** icon (or ask an Agent to draft a report) to send sanitized diagnostics directly to Oysterun Cloud — see [Report a bug from inside Oysterun](/guides/report-a-bug/en/index.html). For offline situations where the app cannot reach Cloud, choose **Copy Debug Info**, inspect the text, and remove anything private before sharing it.

Never share passwords, tokens, or a login QR payload.

| Managed Tunnel Status | Meaning |
|---|---|
| **Ready** | The managed connection is available |
| **Pending** | Wait and refresh |
| **Denied** or **Disabled** | The Managed Endpoint is not ready; include the visible status and your Oysterun version when reporting the problem |

## View tunnel traffic {#view-tunnel-traffic}

Choose **Usage** under **OYSTERUN**, then open **Tunnel Traffic**.

- This page tracks **Oysterun traffic** and **Site traffic** separately per UTC quota month (10 GB each) along with the last 30 days, shows a notice at 80%, and provides a link if you need more traffic.
- Direct traffic is shown for visibility and does **not** count against your Managed quota.
- Hosts that do not use Managed Connectivity display **This Host does not use Oysterun Managed Connectivity**.
