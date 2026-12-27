---
title: Get started with Oysterun
description: Install Oysterun, open it on your phone or browser, and start your first conversation.
section: getting-started
group: your-host
order: 1
features:
  - host-install
  - host-setup
  - phone-pairing
  - provider-setup
  - first-session
sources:
  - static/site_source/downloads/install.sh
  - host-service/setup.mjs
  - host-service/onboard.mjs
  - host-service/cli-account-bind.mjs
  - desktop/macos/OysterunHostApp/main.swift
  - dev/client/web-chat/src/oysterun/surfaces/setup/OysterunSetupSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostAccountSection.tsx
  - dev/client/web-chat/capacitor-bootstrap/index.html
  - host-service/linux-boot-autostart.mjs
  - host-service/provider-registry.mjs
  - host-service/provider-command-detection.mjs
  - dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx
  - dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx
product_version: 1.6.0-beta.61
updated: 2026-12-25
---

Install Oysterun on your computer, open it locally right away (or pair your phone with an Apple or Google account for remote access), and start one conversation. Follow these steps in order.

Already using Claude Code or Codex? Paste this to it and let it walk you through the install:

```prompt
Read https://oysterun.com/getting-started/install/en/ and help me install and set up Oysterun on this computer, step by step.
```

## 1. Install Oysterun {#install-oysterun-host}

Choose your desktop or terminal path:

- **Mac app** (Apple Silicon, macOS 13 or later) — [Download the disk image](/download/), open it, drag **Oysterun Host.app** to Applications, and launch it. Setup opens in your browser.
- **Terminal** (macOS or Ubuntu, including SSH) — Run this as the user who will run Oysterun and your AI tools.

```bash
curl -fsSL https://oysterun.com/install.sh | bash
```

The installer downloads a private, checksum-verified Node.js 22 runtime inside `~/.local/share/oysterun/runtime` (it never modifies `~/.npmrc`, global npm settings, or your system `node`/`npm`). It prints clear progress steps, explains before asking for `sudo` if you choose to add `/usr/local/bin/oysterun` (falling back safely to `~/.local/bin/oysterun` if skipped), and starts Setup:

```terminal
  ✓ Oysterun release selected: [current version] ([release channel])
  ✓ Package verified: [current version]; continuing to Host setup.

[1/5] Host name
```

**You should see:** either `/app/setup` opening in your browser (Desktop app) or **Setup** starting in the same Terminal window. For non-interactive or scripted SSH servers without a TTY, pass `--setup-input-file <path>` (see the [full install guide](/getting-started/install/en/index.html#host-setup)).

## 2. Answer every Setup question {#host-setup}

New Hosts start in **Local only**. You can work locally without an Oysterun account. To enable remote access in the new setup flow, link a verified Apple or Google account. Existing unbound Hosts can still use previously enabled remote access.

Setup does not require a Provider. You can install your AI tools later. In the browser, enter the Host name, **Default project browse root**, and password, then confirm the password. Review **Help improve Oysterun?** and click **Save & Start Oysterun**. For local use, choose **Use on this computer (localhost)**.

**In Terminal**, answer these prompts.

1. At **Name this Host**, give this computer a name you’ll recognize on your phone.
2. **Default project folder** — Accept `~/OysterunAgents` or choose another folder. Setup prints your choice as **Default Browse Root**. Put project folders directly inside this **Project Root** whenever possible: **Oysterun Website** and **Scheduler** require a first-level project folder directly under **Default Browse Root** (**Scheduler** also requires a `.oysterun` folder inside that project). For **Oysterun Skills**, **Update all** checks both first-level folders and active or historical Session folders under that root (including nested Session folders), and updates only installed, recognized, unmodified, outdated copies.
3. **Host password** — Enter it twice yourself. Use it for local and direct password sign-in. Apple or Google sign-in is separate.
4. **Help improve Oysterun?** — Daily usage statistics are on by default. At **Enable daily telemetry?**, type `n` to opt out. You can also turn them off in **Host Preferences**. Reports exclude conversations, files, and passwords.

When **Local access is ready** appears, open the address under **Open Oysterun** (usually `http://localhost:8802/app/sessions`). Over SSH, first run the forwarding command on **your own computer**, replacing the user and server in `ssh -L 8802:localhost:8802 user@server`. Keep that connection open.

At **Enable remote access on your phone now?**, press Enter to skip pairing without printing a QR code. Type `y` to pair now, or run `oysterun bind` later. The binding link opens in a browser without SSH forwarding. When the installer finishes, look for **Oysterun is ready.**

On Ubuntu, Setup also shows a **Start at boot** result—see [Start at boot in the full install guide](/getting-started/install/en/index.html#host-setup) if it is not **enabled**.

### Add Linux swap (only if memory is low) {#add-linux-swap}

Does your Linux computer have only 1 GB of memory? Follow [Add Linux swap in the full setup guide](/getting-started/install/en/index.html#add-linux-swap), then return here.

## 3. Open Oysterun {#open-oysterun}

For local or remote browser sign-in, your Host authenticates you directly using **Sign in with Passkey**, **Approve with Phone App** (available once a compatible Oysterun App build is enrolled with your Host), or your **Host password**—you can manage or revoke authorized phones and Passkeys anytime in **Host Preferences → Authorized Devices**. To use your phone, follow the steps below.

![The Oysterun browser sign-in screen](media/browser-sign-in.webp "Sign in directly with your Host via Passkey, Approve with Phone App, or Host password."){.small}

**Connect from your phone browser (works on iPhone and Android)**

1. After signing in to Oysterun on your computer, open **OYSTERUN → Host Preferences** in the left sidebar (on a phone, tap the top-left **>|** drawer first), then open **Account & Remote** and choose **Sign in to Enable Remote** (if this Host is already bound, open **Connection & QR** and turn on **Remote Access**).
2. In **Connection & QR**, wait until **Remote Access** shows **On (Ready)** (and **Managed Tunnel Status** shows **Ready**). If your phone cannot reach the Host, check that status on the computer's local page first.
3. On your phone, open [My Hosts](/login/) (`https://oysterun.com/login/`) in your browser, sign in with that same Apple or Google account, and select your Host.

The Android app is in Google Play internal testing only—use your mobile browser on Android. On iPhone, you can also view [Oysterun on the App Store](https://apps.apple.com/tw/app/oysterun/id6762069229). Older App builds already show a **Scan QR code** button, but that older scanner only accepts a Host URL and login token—not account-binding QR pairing.

**Two-step QR pairing (only if your App welcome screen says "pair and enable Remote Access")**

1. Only use two-step QR pairing if the App welcome screen explicitly says *"Scan the QR code on your computer to pair and enable Remote Access"*. Otherwise, use the computer sign-in + phone browser path above.
2. In desktop Setup, choose **Use on Phone App (Remote Access)** (or later choose **Enable Remote Access…** in the Mac menu bar, or open **OYSTERUN → Host Preferences → Account & Remote → Enable Remote Access (Phone QR)**).
3. **Download Oysterun App** shows the first QR code (download page only). Scan it with your phone camera if needed, then click **I have the Oysterun App →** on the computer to show the second, single-use pairing QR code (valid 10 minutes).
4. In the app, tap **Scan QR Code** and scan that second pairing code. Sign in with Apple or Google, check the Host name under **Pair this Host?** (first-time pairing) or **Reconnect this Host?** (reconnecting a Host already linked to the same account), and tap **Bind & Connect**. If an explicit error appears (such as sign-in expired, QR code expired, or network failure), follow that prompt to sign in again, click **Generate New QR Code**, or check your connection.

If an older scanner asks for a Host URL or bootstrap token, or you still cannot confirm pairing, stop rescanning and use **Sign in on this computer instead** (or **OYSTERUN → Host Preferences → Account & Remote → Sign in to Enable Remote**) and open [My Hosts](/login/) in your phone browser.

![Computer Setup Step 2A: Download Oysterun App QR code and I have the Oysterun App button](media/setup-step2a-download-qr.png "Step 2A on your computer: the first QR opens https://oysterun.com/download only. Click I have the Oysterun App → to reveal the pairing QR.")

![Computer Setup Step 2B: Single-use 10-minute pairing QR code screen (QR masked as a non-scannable example)](media/setup-step2b-pairing-qr.png "Step 2B on your computer: scan this single-use 10-minute pairing QR inside the Oysterun app (QR masked here as a non-scannable example).")

![Oysterun welcome screen supporting QR pairing and account sign-in](media/app-connect.webp "Supported app builds explicitly show 'pair and enable Remote Access' above Scan QR Code."){.small}

**You should see:** **Connected** near the top. On a computer, the left sidebar shows the **OYSTERUN** tiles and **Running Sessions**. On a phone, tap the top-left **>|** toggle to open the same drawer.

Before any Session exists, the screen shows **No sessions yet**, **Start from an existing project folder.**, **New Session**, and **Open Explorer**. If you have not installed and signed in to an AI tool yet, complete step 4 first; once your Agent is ready, pressing **New Session** in the middle or under **OYSTERUN** starts step 5.

![The screen shown before any Session exists](media/sessions-ready.webp "Before any Session exists, No sessions yet appears with the New Session button."){.small}

After your first Session, sign-in opens your last conversation instead. Find all Sessions in the sidebar under **Running Sessions**; on a phone, open that sidebar with the top-left **>|** toggle.

## 4. Install one Agent {#choose-provider}

Choose one Agent—an AI assistant that reads files, edits files, and runs commands on your computer—and pick its tab. Run its install command in Terminal, complete its sign-in flow, then use the login check. A version number checks installation only; it does not prove that you are signed in.

> **Using Codex or Grok (`npm install -g`)?** Oysterun keeps its own private Node.js 22 runtime and never puts `node` or `npm` on your terminal `PATH` or edits `~/.npmrc`. If your terminal says `npm: command not found`, install your own Node.js and npm first (for example via `nodejs.org`, `nvm`, or Homebrew), or choose **Claude Code**, **Antigravity**, or **OpenCode** which do not require npm.

<!-- tabs -->

### [Codex](https://developers.openai.com/codex/cli/) {#install-codex}

1. Install:

```bash
npm install -g @openai/codex
```

2. Sign in. Your browser opens; choose **Sign in with ChatGPT** or the sign-in method you normally use, finish the browser flow, then return to Terminal:

```bash
codex login
```

3. Confirm the active sign-in method:

```bash
codex login status
```

### [Claude Code](https://code.claude.com/docs/en/setup) {#install-claude-code}

1. Install:

```bash
curl -fsSL https://claude.ai/install.sh | bash
```

2. Sign in. Your browser opens; use your Claude account. When Terminal shows **Login successful**, press Enter:

```bash
claude auth login
```

3. Confirm that the status says you are logged in:

```bash
claude auth status --text
```

### [Grok](https://x.ai/cli) {#install-grok}

1. Install:

```bash
npm install -g @xai-official/grok
```

2. Sign in. Your browser opens; complete the Grok sign-in, then return to Terminal:

```bash
grok login
```

3. Confirm by opening Grok. You are signed in when its interactive screen opens without asking you to authenticate; exit it, then return to Oysterun:

```bash
grok
```

### [Antigravity](https://antigravity.google/docs/getting-started?tab=cli) {#install-antigravity}

1. Install:

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

2. Sign in. Your browser opens. Follow the [Google sign-in flow](https://antigravity.google/docs/install?tab=cli): choose Google OAuth for a personal Google Account, or the Google Cloud option your organization uses, finish the browser flow, then return to Terminal:

```bash
agy
```

You are signed in when Antigravity opens its main interface and shows your account email in the header instead of asking you to sign in.

### [OpenCode](https://opencode.ai/docs/) {#install-opencode}

1. Install:

```bash
curl -fsSL https://opencode.ai/v2/install | bash
```

2. After installing, run `exec $SHELL` (or open a new terminal window), then sign in.
3. Sign in using the [OpenCode sign-in guide](https://opencode.ai/docs/cli/providers). Choose the model service (for example OpenAI or Anthropic) and the sign-in method; for OAuth, finish the browser or authorization-code flow, then return to Terminal:

```bash
opencode auth login
```

4. Confirm that the service you signed in to appears in the list:

```bash
opencode auth list
```

<!-- /tabs -->

Run only the commands for the tool you installed. If your first Oysterun conversation shows **Login required**, return to this step and sign in to that tool again. For more help, see [Agent troubleshooting in the full setup guide](/getting-started/install/en/index.html#choose-provider).

## 5. Start your first conversation {#first-session}

1. On a computer, use the left sidebar and choose the **New Session** tile under **OYSTERUN**. On a phone, tap the top-left **>|** toggle to open the drawer, then choose **New Session**. You can also press **⌘⇧P** on macOS to open the command palette and choose **Open New Session**.
2. Under **Start Folder**, choose a project folder inside the **Default Browse Root** you selected earlier (default `~/OysterunAgents`). If it is empty, open **Start Folder**, press the folder-plus control named **Add folder here**, enter `my-first-project` in **Folder Name**, press **Create Folder**, open `my-first-project`, and click the triangle **Use this folder** button beside the path to confirm it.

![Creating my-first-project in the folder picker](media/session-folder-neutral.webp "Create and enter my-first-project inside the folder shown in the picker, then click the triangle Use this folder button beside the path."){.small}

Folder paths in these screenshots may differ from the paths on your computer.

3. Check **Session Name** (required and unique)—confirm the filled name, type your own, or click **Generate name** after picking the folder.
4. Under **Agent Runtime**, choose the Agent you installed and signed in to in step 4: **Codex**, **Claude**, **Grok**, **Antigravity**, or **OpenCode**, then confirm a **Model**. If no model appears, press the **↻** button under **Model** (**Refresh provider models**).

![Codex selected in Session Setup with the provider-model refresh control](media/session-provider-neutral.webp "Your screen shows your own install location; paths and the text in brackets may differ slightly from this screenshot. Use the same field names."){.small}

5. Press **Start Session**. If **Start Session** is disabled (greyed out), check that **Start Folder** is confirmed with **Use this folder**, **Session Name** is filled and unique, and an installed, signed-in **Agent Runtime** with an available **Model** is selected.
6. Send this request:

```prompt
Tell me what is in this folder.
```

![The first request while the reply is arriving](media/session-reply-arriving-en.webp "Typing or Working means the reply is being prepared; this example shows Codex."){.small}

**You should see:** a new conversation opens, followed by a reply at the bottom. **Typing** or **Working** means it is still answering.

Stuck? See the [full setup guide →](/getting-started/install/en/index.html)

## What to read next {#what-to-read-next}

The [full setup guide](/getting-started/install/en/index.html) explains every choice, troubleshooting, uninstalling, and how to receive your first Mail report.

Your Agent can also schedule work, send Mail reports and publish websites: see [what your Agent can do in Oysterun](/en/index.html#agent-skills).
