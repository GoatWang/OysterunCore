---
title: Use Your Own HTTPS Domain or Fixed IP (Self-Hosted Access)
description: Configure Oysterun Host behind your own HTTPS reverse proxy or fixed IP without requiring an Oysterun account or Managed Tunnel.
section: guides
group: remote-access
order: 7
features: [self-hosted-access, remote-access]
sources:
  - host-service/self-hosted.mjs
  - host-service/cli-self-hosted.mjs
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Connection & QR", heading: "configure-in-oysterun", order: 13 }
product_version: 1.6.0-beta.61
updated: 2026-12-27
---

Self-Hosted Access lets you connect browsers, iPhone, and Android directly to your Oysterun Host using your own HTTPS domain (via your existing reverse proxy) or a fixed IP address—without an Oysterun account or Managed Tunnel.

## What Oysterun expects from your reverse proxy {#proxy-requirements}

Oysterun listens on two separate local ports on your Host machine:

| Surface | Local Host Target | Required Origin | Purpose |
|---|---|---|---|
| **Oysterun Dashboard** | `http://localhost:8802` (or your configured `port`) | Your primary HTTPS origin (for example `https://oysterun.example.com`) | Chat, Sessions, Mail, Scheduler, Host Preferences, API, and WebSockets |
| **Oysterun Websites** *(optional)* | `http://localhost:8803` (or your configured `site_port`) | A **different** HTTPS origin (for example `https://sites.example.com`) | Shared `/sites/` pages (`owner_only`, `password`, and `public`) |

Your reverse proxy must:

1. **Terminate valid HTTPS/TLS** in front of Oysterun (recommended for all public networks; required for Passkeys and microphone recording).
2. **Keep Websites on a separate origin** from the Dashboard (`websites_origin !== dashboard_origin`). Oysterun rejects same-origin Dashboard and Websites URLs so published websites never share Dashboard sign-in cookies.
3. **Forward WebSocket upgrades** (`Upgrade` and `Connection: upgrade` headers) on the Dashboard origin for live chat, terminal streaming, and notifications.
4. **Preserve forwarding headers** (`Host`, `X-Forwarded-Proto: https`, and `X-Forwarded-For`) so Oysterun enforces exact origin checks and sets `Secure` session cookies properly.
5. **Avoid redirecting `/health`** on the Dashboard or Websites origins—Oysterun's built-in connectivity test rejects HTTP `30x` redirects and verifies a single-use cryptographic probe directly against your Host.

> If you only need a fixed IP on a private network (for example a LAN or Tailscale IP such as `http://<your-ip>:8802`), enter the `http://` URL directly. Oysterun will ask you to confirm unencrypted HTTP before generating a phone Pairing QR or signing in with your Host password.

## Configure in Oysterun {#configure-in-oysterun}

### Option A: Host Preferences {#configure-host-preferences}

1. Open **Host Preferences → Connection & QR**.
2. Expand **Self-Hosted HTTPS Domain / Fixed IP**.
3. Turn on **Enable Self-Hosted Access** and enter your **Dashboard HTTPS URL** (and optional **Websites HTTPS URL**).
4. Click **Save**—your domain takes effect immediately with zero Host restart.
5. Click **Test Connection** to verify DNS, TLS, reverse-proxy forwarding, and Host identity end to end.
6. Click **Generate Pairing QR** to pair your iPhone or Android app directly to this Host.

### Option B: Command Line (CLI) {#configure-cli}

Configure or verify from the Host terminal at any time:

```bash
oysterun self-hosted set --url https://oysterun.example.com --sites-url https://sites.example.com
oysterun self-hosted test
oysterun show-qr
```

You can also pass `--self-hosted-url`, `--self-hosted-sites-url`, and `--test-self-hosted` during `oysterun setup`.

## Running alongside Managed Tunnel {#dual-mode}

Self-Hosted Access and Managed Tunnel work independently:

- Turning off **Self-Hosted Access** or clicking **Clear** immediately rejects new and active requests on that self-hosted origin while leaving local access and Managed Tunnel untouched.
- When both **Managed Tunnel** and **Self-Hosted Access** are enabled, **Connection & QR** reveals **Default URL for Agent links** and **Pairing QR target** so you choose which origin Agents and QR codes advertise.
- Shared websites reached through your **Websites HTTPS URL** do not count toward monthly Managed Relay site traffic.

## Troubleshooting Test Connection {#troubleshooting}

| Diagnostic | What it means |
|---|---|
| **TLS / certificate error** | Your reverse proxy certificate is untrusted, expired, or does not match the hostname. |
| **Redirect refused (`30x`)** | Your proxy redirected `/health` instead of forwarding it directly to Oysterun. |
| **Wrong Host or surface** | The URL reached another service or forwarded the Websites port to the Dashboard URL (or vice versa). Check that Dashboard targets port `8802` and Websites targets port `8803`. |
| **Timed out / unreachable** | DNS, firewall rules, or your reverse proxy upstream cannot reach the Host. |
