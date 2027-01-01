---
title: iPhone / Android sign-in (QR code)
description: Pair a phone for the first time or reconnect to your Host from the app or a mobile browser.
section: guides
group: remote-access
order: 4
features: [phone-pairing, login-qr, running-sessions]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/setup/OysterunSetupSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostAccountSection.tsx
  - dev/client/web-chat/capacitor-bootstrap/index.html
  - host-service/cli-account-bind.mjs
  - host-service/host-login-bootstrap-tokens.mjs
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Remote Access", heading: "generate-login-qr", order: 10 }
  - { screen: "Host Preferences", section: "Pairing QR code", heading: "generate-login-qr", order: 10 }
  - { screen: "Sidebar", section: "Running Sessions", heading: "steps", order: 11 }
product_version: 1.6.0-beta.61
updated: 2027-01-01
---

Keep Oysterun running and your computer awake to continue the same Session on your phone.

Want your AI agent to guide you? Paste this prompt into Codex or Claude Code:

```prompt
Open https://oysterun.com/guides/connect-phone-again/en/index.html and help me sign in on my phone and resume my home Session, one step at a time. Ask which project or Session I want. Have me enter private credentials in their own app. If you cannot operate Oysterun, tell me which control to choose and wait for my result. Finish by checking the result described there.
```

## Pair or reconnect your phone {#generate-login-qr}

On your home computer, make sure you have [installed Oysterun](/getting-started/install/en/index.html), [installed and signed in to a provider](/getting-started/install/en/index.html#choose-provider), and [started your first Session](/getting-started/install/en/index.html#first-session).

New Hosts start in **Local only** mode. To enable remote access during setup, link a verified Apple or Google account. Existing Hosts can still use previously enabled remote connections without linking an account.

**Use a browser on iPhone or Android**

The Android app is currently in Google Play internal testing only—use your mobile browser on Android. On iPhone, you can also view [Oysterun on the App Store](https://apps.apple.com/tw/app/oysterun/id6762069229). Older App builds already show a **Scan QR code** button, but that older scanner only accepts a Host URL and login token—not account-binding QR pairing. If your App does not support the pairing screen below, use your phone browser:

1. For a new Host, sign in on your computer, open left sidebar **OYSTERUN → Host Preferences** (on a phone, tap top-left **>|** first), then open **Connection → Remote Access** and choose **Setup Remote Access** (or turn on **Remote Access** if already linked).
2. Under **Connection → Remote Access**, wait until **Remote Access** shows **On (Ready)** (and **Managed Tunnel Status** shows **Ready**). If your phone cannot reach the Host, check that status on the computer's local page first. Then open [My Hosts](/login/) (`https://oysterun.com/login/`) in your phone browser, sign in with the linked Apple or Google account, and select your Host. Or choose **Copy** beside **Oysterun Managed Endpoint**, open that address privately on your phone, and sign in with the Host password.

**Two-step QR pairing (with the Oysterun mobile App)**

1. Open the Oysterun mobile app to **Find a Host** (or **Saved Hosts** if you already added a Host) and confirm **Scan QR Code** is shown. If an older App build cannot scan the pairing QR, use the computer setup + phone browser path above or sign in with your **Host password**.
2. In Setup, choose **Use on Phone App (Remote Access)**. After setup, sign in on your computer and open left sidebar **OYSTERUN → Host Preferences → Connection → Remote Access → Setup Remote Access**, or choose **Enable Remote Access…** in the Mac menu bar.
3. Scan the first QR (download link only) with your phone camera if needed to open the [download page](/download/). On the computer, choose **I have the Oysterun App →** to open Step 2B, review **Use phone unlock for future sign-ins**, and display the single-use pairing QR code (valid 10 minutes).
4. In the app, tap **Scan QR Code** and scan that pairing QR within 10 minutes. Sign in with Apple or Google if prompted, check the Host name under **Pair this Host?** (first-time pairing) or **Reconnect this Host?** (reconnecting a Host already linked to the same account), and tap **Bind & Connect**. Wait for **Remote Ready** on the computer. If an explicit error appears (such as sign-in expired, QR code expired, or network failure), follow that prompt to sign in again, choose **Generate New QR Code**, or check your connection.

![Computer Setup Step 2A: Download Oysterun App QR code and I have the Oysterun App button](media/setup-step2a-download-qr.png "Step 2A on your computer: the first QR code opens https://oysterun.com/download only. Click I have the Oysterun App → to reveal the pairing QR.")

![Computer Setup Step 2B: Link your account and sign in screen with Use phone unlock for future sign-ins checkbox and single-use 10-minute pairing QR code (QR masked as a non-scannable example)](media/setup-step2b-pairing-qr.png "Step 2B on your computer: choose whether to keep Use phone unlock for future sign-ins checked and scan the single-use 10-minute pairing QR inside the Oysterun app (QR masked here as a non-scannable example).")

![Oysterun mobile app Find a Host screen with Scan QR Code, Apple and Google sign-in, and manual Host URL entry](media/app-connect.webp "On your phone: open Find a Host (or Saved Hosts) and tap Scan QR Code, sign in to find bound Hosts, or enter a Host URL manually."){.small}

If an older scanner asks for a Host URL or bootstrap token, or rejects a one-time QR code, do not rescan repeatedly—update the app, sign in with your **Host password**, or enable remote access from **Host Preferences → Connection → Remote Access** and open [My Hosts](/login/) in your phone browser.

Over SSH, run `oysterun bind` on the Host and follow the QR (with a supported App build) or open the private sign-in link in any browser without forwarding a port. Run it again if the request expires or is cancelled.

**Pair another phone or sign in to a ready Host (Pairing QR & Zero-Trust Browser Sign-In)**

When you open your Host directly in a browser (or select it from [My Hosts](/login/)), your Host authenticates you directly with your **Host password** or **Approve with Phone App** (available when a compatible Oysterun App build is enrolled with your Host)—without relying on Cloud signing keys.

To pair or sign in another phone directly with an already-ready Host (separate from initial account binding), sign in on your computer and open left sidebar **OYSTERUN → Host Preferences → Connection → Pairing QR code**. Check **Use phone unlock for future sign-ins** to save a device key on that phone (or leave it unchecked for a one-time sign-in), click **Generate Pairing QR**, and scan it in the Oysterun App before it expires. You can view and revoke paired phones and existing authorized devices anytime under **Host Preferences → Connection → Authorized Devices**.

![Pairing QR code section in Connection showing Use phone unlock for future sign-ins checkbox and Generate Pairing QR button](media/login-qr-button.webp "In Connection → Pairing QR code, choose whether to allow future phone unlock sign-ins, then generate a Pairing QR when your phone is ready to scan."){.small}

## Continue your conversation on your phone {#steps}

1. Open the phone’s top-left **>|** drawer and look under **Running Sessions**.
2. Tap the same Session running on your computer. The latest messages appear automatically.
3. Send a message (for example, “What were we working on?”) and confirm the reply appears on both your phone and computer.

| Keep in mind | |
|---|---|
| Pairing QR codes are single-use and time-limited | Generate another one if it expires |
| Revoke lost phones or authorized devices | Open **Host Preferences → Connection → Authorized Devices** to revoke access immediately |
| Never share a live QR | It contains temporary pairing or sign-in approval information |

<details>
<summary>More details</summary>

If **Generate Pairing QR** is unavailable, check your remote connection setup: for **Managed Remote Access**, open **Host Preferences → Connection → Remote Access**, enable **Remote Access**, and wait until **Managed Tunnel Status** shows **Ready**; for a **Self-Hosted HTTPS Domain / Fixed IP** setup (which does not require Managed Tunnel), save a valid phone-reachable HTTPS or LAN URL in **Host Preferences → Connection → Remote Access**, then try again. If your Session list looks empty, confirm you signed in to the same Host.

For the full first-time browser and phone sign-in walkthrough, see [Sign in and pair the phone App](/getting-started/install/en/index.html#browser-and-phone).

</details>
