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
  - { screen: "Host Preferences", section: "Remote Access", heading: "configure-in-oysterun", order: 13 }
product_version: 1.6.0-beta.61
updated: 2027-01-01
---

**Recommended for most users:** Use **Oysterun Managed Tunnel** (zero DNS, firewall, reverse-proxy, or TLS setup). Follow this guide only if you already own a domain or private fixed IP and want to expose your Host directly through your own reverse proxy without using Managed Tunnel or an Oysterun account.

## 1. Two Subdomains & Local Host Ports {#proxy-requirements}

Oysterun listens on **two separate local ports** on your Host machine. Assigning each port to its own **distinct hostname** isolates Website JavaScript and browser cookies from your Dashboard sign-in.

| Surface | Example Subdomain | Local Host Target | Purpose |
|---|---|---|---|
| **Oysterun Dashboard** | `oysterun.yourdomain.com` | `http://localhost:8802` (or your configured `port`) | Chat, Sessions, Mail, Scheduler, Terminal WebSockets, Host Preferences, and API |
| **Oysterun Websites** *(optional)* | `sites.yourdomain.com` | `http://localhost:8803` (your configured `site_port`) | Isolated origin for shared `/sites/` pages (`public`, `password`, and `owner_only`) |

Check your Host's exact local ports anytime with `oysterun self-hosted status --json`. If you only want remote Chat and Sessions without external Website sharing, configure the Dashboard URL alone and leave the Websites URL blank.

## 2. Reverse-Proxy Forwarding Requirements {#forwarding-requirements}

Configure your existing reverse proxy with these four Oysterun requirements:

1. **Two separate origins (`websites_origin !== dashboard_origin`):** Forward your Dashboard subdomain to `http://localhost:8802` and (if sharing Websites) a separate Websites subdomain to `http://localhost:8803` (`site_port`). Distinct hostnames isolate browser cookies; origins separated only by port share cookies in browsers, so prefer separate hostnames for published Websites.
2. **Preserve forwarding headers:** Forward the external `Host` header (including any non-default port), `X-Forwarded-Proto` (`https`), and `X-Forwarded-For` so Oysterun enforces exact origin checks and sets `Secure` session cookies properly.
3. **WebSocket upgrades & unbuffered streaming:** Enable WebSocket upgrade headers (`Upgrade` and `Connection: upgrade`) and disable response buffering (`proxy_buffering off`) on the Dashboard route so live chat streams, Terminal, and notifications work cleanly.
4. **Keep local setup private & avoid `/health` redirects:** Do not expose unauthenticated local-only setup paths on a public proxy, and do not redirect (`30x`) `/health` on either origin—Oysterun's built-in connectivity test rejects HTTP `30x` redirects and verifies a single-use cryptographic probe directly against your Host.

## 3. Save & Test in Oysterun {#configure-in-oysterun}

### Option A: Host Preferences {#configure-host-preferences}

1. Open **Host Preferences → Connection → Remote Access**.
2. Expand **Self-Hosted HTTPS Domain / Fixed IP**.
3. Turn on **Enable Self-Hosted Access** and enter your **Dashboard HTTPS URL** (for example `https://oysterun.yourdomain.com`) and optional **Websites HTTPS URL** (for example `https://sites.yourdomain.com`).
4. Click **Save**—your origins take effect immediately with zero Host restart.
5. Click **Test Connection** to verify DNS, HTTPS certificate, reverse-proxy forwarding, Host identity, and isolated Websites routing end to end.
6. Under **Host Preferences → Connection → Pairing QR code**, choose whether to check **Use phone unlock for future sign-ins** and click **Generate Pairing QR** to connect your iPhone or Android app directly to this Host.

### Option B: Command Line (CLI / AI Agent) {#configure-cli}

Configure during installation or anytime afterward from the Host terminal:

During first-time installation:

```bash
curl -fsSL https://oysterun.com/install.sh | bash -s -- \
  --self-hosted-url https://oysterun.yourdomain.com \
  --self-hosted-sites-url https://sites.yourdomain.com \
  --test-self-hosted
```

Or anytime after installation:

```bash
oysterun self-hosted set \
  --url https://oysterun.yourdomain.com \
  --sites-url https://sites.yourdomain.com --json
oysterun self-hosted test --json
oysterun show-qr
```

You can also pass `--self-hosted-url`, `--self-hosted-sites-url`, and `--test-self-hosted` during `oysterun setup` or `oysterun onboard`.

## 4. Self-Hosted HTTPS vs Plain Fixed-IP `http://` {#https-vs-http}

On private networks (such as a LAN or Tailscale IP), you can also enter a fixed-IP `http://` URL (for example `http://<your-ip>:8802`) paired with its separate `site_port`. Oysterun asks you to confirm unencrypted HTTP before generating a phone Pairing QR or signing in with your Host password. Browsers and iOS enforce secure-context limits on plain `http://`:

| Capability | Self-Hosted `https://` | Plain Fixed-IP `http://` |
|---|---|---|
| **Dashboard login, Chat, Terminal, Explorer** | Encrypted (`https://` / `wss://`) | Available (unencrypted `http://` / `ws://`; private networks only) |
| **Voice Input (microphone)** | Supported | Blocked by browser secure-context policy |
| **Browser Notifications & Service Worker** | Supported | Unavailable (includes Service Worker authenticated media path) |
| **One-click Clipboard Copy buttons** | Supported | Restricted in most pages (browser Clipboard API requires HTTPS) |
| **iPhone App file downloads (Share Sheet)** | Supported | Blocked by iOS App secure-page check |

## 5. Cloud-Only Scope & Coexistence with Managed Tunnel {#dual-mode}

- **Phone push notifications without an account:** Signing in on the Oysterun mobile App with your Host password or device key, or scanning a Pairing QR with **Use phone unlock for future sign-ins** checked, registers that phone for Oysterun Cloud push delivery—no Managed Tunnel or Oysterun account required. A one-time sign-in QR (with that option left unchecked) leaves the Host's push device list unchanged. Choose which phones receive alerts under **Host Preferences → Notification → Push Devices** (and select **Save**); a phone turned off in **Push Devices** stays off even after signing in again, and phone notification permissions still apply. Check platform status under **Phone Notifications** inside the self-hosted block, and manage paired phones anytime under **Host Preferences → Connection → Authorized Devices**.
- **Cloud / Account-only features:** Cross-device Cloud **My Hosts** sync, Managed **Custom Address** (`*.tunnel.oysterun.com`), and Managed Relay traffic/quota tracking require an Oysterun account and Managed Tunnel.
- **Running alongside Managed Tunnel:** Self-Hosted Access and Managed Tunnel work independently:
  - Turning off **Self-Hosted Access** or clicking **Clear** immediately rejects new and active requests on that self-hosted origin while leaving local access and Managed Tunnel untouched.
  - When both **Managed Tunnel** and **Self-Hosted Access** are enabled, **Remote Access** reveals **Default URL for Agent links** and **Pairing QR code** reveals **Pairing QR target** so you choose which origin Agents and QR codes advertise.
  - Shared Websites reached through your self-hosted **Websites HTTPS URL** do not count toward monthly Managed Relay site traffic.

## Troubleshooting Test Connection {#troubleshooting}

| Diagnostic | What it means |
|---|---|
| **TLS / certificate error** | Your reverse proxy certificate is untrusted, expired, or does not match the hostname. |
| **Redirect refused (`30x`)** | Your proxy redirected `/health` instead of forwarding it directly to Oysterun. |
| **Wrong Host or surface** | The URL reached another service or forwarded the Websites port to the Dashboard URL (or vice versa). Check that Dashboard targets port `8802` and Websites targets port `8803`. |
| **Timed out / unreachable** | DNS, firewall rules, or your reverse proxy upstream cannot reach the Host within the 12-second per-origin deadline. |
