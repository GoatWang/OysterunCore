---
title: iPhone / Android sign-in (QR code)
description: Pair the Oysterun phone app with a login QR code or open your Host in a mobile browser to pick up your Sessions anywhere.
section: guides
group: remote-access
order: 4
features: [phone-pairing, login-qr, running-sessions]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Connection", heading: "generate-login-qr", order: 10 }
  - { screen: "Sidebar", section: "Running Sessions", heading: "steps", order: 11 }
product_version: 1.6.0-beta.42
updated: 2026-12-13
---

Sign in on iPhone or Android with a fresh login QR code—or open your Host address in a mobile browser—and pick up the exact same Sessions running on your home computer.

Want your AI agent to guide you? Paste this prompt into Codex or Claude Code:

```prompt
Open https://oysterun.com/guides/connect-phone-again/en/index.html and help me sign in on my phone and resume my home Session, one step at a time. Ask which project or Session I want. Have me enter private credentials in their own app. If you cannot operate Oysterun, tell me which control to choose and wait for my result. Finish by checking the result described there.
```

![The Generate Login QR button in Host Preferences](media/login-qr-button.webp "Generate the QR only when your phone is ready to scan it.")

## Generate a login QR code {#generate-login-qr}

On your home computer, make sure you have [installed Oysterun](/getting-started/install/en/index.html), [installed and signed in to a provider](/getting-started/install/en/index.html#choose-provider), and [started your first Session](/getting-started/install/en/index.html#first-session).

1. Leave your home computer awake with Oysterun running.
2. Open **OYSTERUN → Host Preferences → Connection**.
3. Wait until **Managed Tunnel Status** shows **Ready**.
4. Under **Login QR code**, choose **Generate Login QR**.
5. In the Oysterun phone app (iPhone or Android), tap **Scan QR code** and scan the code within 15 minutes.

You can also connect from any mobile browser without the app: choose **Oysterun Managed Endpoint → Copy**, send the address privately to your phone, open it in the browser, and sign in with your Host password.

## Continue your conversation on your phone {#steps}

1. Open the phone’s top-left **>|** drawer and look under **Running Sessions**.
2. Tap the same Session running on your computer. The latest messages appear automatically.
3. Send a message (for example, “What were we working on?”) and confirm the reply appears on both your phone and computer.

| Keep in mind | |
|---|---|
| The QR expires after 15 minutes | Generate another one if it expires |
| Never share the QR | It contains temporary sign-in information |

<details>
<summary>More details</summary>

If **Generate Login QR** is unavailable, wait until **Managed Tunnel Status** shows **Ready**, then try again. If your Session list looks empty, confirm you signed in to the same Host.

For the full first-time browser and phone sign-in walkthrough, see [Sign in and pair the phone App](/getting-started/install/en/index.html#browser-and-phone).

</details>
