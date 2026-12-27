---
title: Install Oysterun
description: A complete guide to installing Oysterun, setting up your computer, connecting your phone, and completing a first conversation and Mail report.
section: getting-started
group: your-host
order: 2
features:
  - host-install
  - host-setup
  - phone-pairing
  - provider-setup
  - first-session
  - mail-report
sources:
  - static/site_source/downloads/install.sh
  - host-service/setup.mjs
  - host-service/onboard.mjs
  - host-service/cli-account-bind.mjs
  - desktop/macos/OysterunHostApp/main.swift
  - dev/client/web-chat/src/oysterun/surfaces/setup/OysterunSetupSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostAccountSection.tsx
  - dev/client/web-chat/capacitor-bootstrap/index.html
  - host-service/setup-input-file.mjs
  - host-service/host-login-bootstrap-tokens.mjs
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - host-service/linux-boot-autostart.mjs
  - host-service/host-telemetry.mjs
  - host-service/setup-provider-model-defaults.mjs
  - host-service/provider-command-detection.mjs
  - host-service/provider-registry.mjs
  - dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/mail/MailSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/shared/sharedHostMenu.ts
  - dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx
  - host-service/complete-cli-uninstall.mjs
  - skills/oysterun-mail/SKILL.md
screens:
  - { screen: "Terminal", section: "Setup", heading: "host-setup" }
  - { screen: "Host Preferences", section: "Host Identity & Folder", heading: "browser-and-phone" }
  - { screen: "Host Preferences", section: "Account & Remote", heading: "browser-and-phone" }
  - { screen: "Host Preferences", section: "Connection & QR", heading: "browser-and-phone" }
  - { screen: "Sidebar", section: "OYSTERUN", heading: "browser-and-phone" }
  - { screen: "Session Setup", section: "Agent Runtime", heading: "choose-provider" }
  - { screen: "Session Setup", section: "Start Folder", heading: "first-session" }
  - { screen: "Mail", section: "Inbox", heading: "first-mail-report" }
product_version: 1.6.0-beta.61
updated: 2026-12-25
---

Go from a new Oysterun installation to one useful result: a first conversation and a first Mail report.

| Term | Meaning |
|---|---|
| **Host** | The Oysterun service on your own computer or server |
| **Session** | A working conversation in one project folder |
| **Agent** | The AI assistant that reads files, edits files, and runs commands on your computer, in that project folder |
| **Provider** | Codex, Claude Code, Grok, Antigravity, or OpenCode—runs the Agent |
| **Oysterun Mail** | The product inbox where Agents can deliver reports |

Start with a Mac or Ubuntu computer and a browser. A phone is optional. You only need one Provider for your first Session.

## Check the requirements {#requirements}

The computer that runs the Oysterun Host needs:

| Item | Needs | Check with |
|---|---|---|
| System | macOS, or Ubuntu 22.04 or newer | `sw_vers -productVersion` / `lsb_release -ds` |
| Processor | One processor core (vCPU) | `getconf _NPROCESSORS_ONLN` |
| Memory | 2 GB of memory, or 1 GB plus about 2 GB of swap (Linux shows it as 2 GiB) | `free -h` on Ubuntu |
| Disk | 10 GB of disk space, with at least 2 GiB free during an update | `df -h .` |
| Internet | For installation, sign-in, and Managed connectivity | Open `https://oysterun.com` |

Swap is disk space used when memory is full. Managed connectivity is the technology that lets you reach the Host from outside without a fixed IP address.

The Mac app includes its own runtime. The terminal installer downloads and verifies Node.js 22 for Oysterun under `~/.local/share/oysterun/runtime`. Neither installation changes `~/.npmrc` or adds `node` or `npm` to your terminal `PATH`.

<details>
<summary>More details</summary>

Because Oysterun keeps its own Node.js 22 runtime private, your terminal `node` and `npm` stay completely untouched. If you later choose an npm-installed Provider (**Codex** or **Grok**), install your own Node.js and npm in your terminal first (or pick **Claude Code**, **Antigravity**, or **OpenCode**, which do not need npm).

</details>

### Add Linux swap (only if memory is low) {#add-linux-swap}

If a Linux Host has only 1 GB of memory, it needs at least 2 GiB of swap—disk space used temporarily as memory. If you are not comfortable with terminal administration commands, ask the person who manages the computer. Oysterun does not create swap automatically because that requires administrator access.

1. Inspect the current state:

```bash
free -h
swapon --show
```

2. Check the swap file. `/swapfile` is the file that provides swap; `/etc/fstab` records disks and swap that start at boot. If `/swapfile` already exists but is not listed by `swapon --show`, stop and inspect both instead of overwriting it.
3. If it does not exist, an administrator can create it with:

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
grep -qF '/swapfile none swap sw 0 0' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
free -h
swapon --show
```

Success means `swapon --show` lists `/swapfile` at about 2G and the `free -h` **Swap** row shows about 2.0Gi.

If a command fails or the result differs, stop: do not repeat the commands or overwrite an existing swap file. Ask the computer administrator or Ubuntu support to inspect `/swapfile` and `/etc/fstab`.

## Install Oysterun {#install-oysterun-host}

- **Mac app** (Apple Silicon, macOS 13 or later) — [Download the disk image](/download/), open it, drag **Oysterun Host.app** to Applications, and launch it. Setup opens in your browser.
- **Terminal** (macOS or Ubuntu, including SSH) — Run this as the user who will run Oysterun and your AI tools.

```bash
curl -fsSL https://oysterun.com/install.sh | bash
```

The terminal installer puts the `oysterun` command in `~/.local/bin`. You can skip the optional system launcher in `/usr/local/bin`. On Apple Silicon Macs (macOS 13 or later), both **Oysterun Host.app** and the macOS terminal installer share the same per-account Host Core at `~/Library/Application Support/Oysterun/Core/`, so menu bar actions and `oysterun` CLI commands work on the same Host.

In the Mac menu bar, **Quit Oysterun App (`⌘Q`)** closes only the menu bar UI while your Host keeps running, whereas **Stop Oysterun Host** stops the Host cleanly. On macOS, **Host Preferences → Host Management → Connection & QR → Start Oysterun Host when I log in to this Mac** controls whether the Host starts automatically when you sign in to macOS (on by default for fresh installs; existing setups keep their prior setting).

Success means the package is prepared and guided Setup opens.

<details>
<summary>More details</summary>

The installer identifies the selected release and prepared package before it opens Setup:

```terminal
  ✓ Oysterun release selected: [current version] ([release channel])
  ✓ Package verified: [current version]; continuing to Host setup.
```

The release channel identifies the version track. **Package verified** means the download passed verification. Finish Setup to start the Host.

| Problem | What to do |
|---|---|
| **Mac app** does not open Setup or shows an error | Check the Oysterun icon in the Mac menu bar for status, choose **Open Local Web** (or reopen `http://localhost:8802/app/sessions`), or report the message and macOS version in [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues) |
| **Terminal** installation fails | Check that the download works, the current user can write to `~/.local/share/oysterun`, and the OS is macOS or Ubuntu 22.04+ |
| **Terminal** non-interactive SSH / no TTY | Re-run with `ssh -t` for interactive Setup, or pass `--setup-input-file <path>` (see below) |
| **Terminal** installation succeeds but Setup does not open | Run `oysterun setup` as the same user |

</details>

## Complete Host Setup {#host-setup}

New Hosts start in **Local only**. You can work locally without an Oysterun account. To enable remote access in the new setup flow, link a verified Apple or Google account. Existing unbound Hosts can still use previously enabled remote access.

Setup does not require a Provider. You can install your AI tools later. In the browser, enter the Host name, **Default project browse root**, and password, then confirm the password. Review **Help improve Oysterun?** and click **Save & Start Oysterun**. For local use, choose **Use on this computer (localhost)**.

**In Terminal**, answer these prompts.

1. At **Name this Host**, give this computer a name you’ll recognize on your phone.
2. **Default project folder** — Accept `~/OysterunAgents` or choose another folder. Setup prints your choice as **Default Browse Root**. Put project folders directly inside this **Project Root** whenever possible: **Oysterun Website** and **Scheduler** require a first-level project folder directly under **Default Browse Root** (**Scheduler** also requires a `.oysterun` folder inside that project). For **Oysterun Skills**, **Update all** checks both first-level folders and active or historical Session folders under that root (including nested Session folders), and updates only installed, recognized, unmodified, outdated copies.
3. **Host password** — Enter it twice yourself. Use it for local and direct password sign-in. Apple or Google sign-in is separate.
4. **Help improve Oysterun?** — Daily usage statistics are on by default. At **Enable daily telemetry?**, type `n` to opt out. You can also turn them off in **Host Preferences**. Reports exclude conversations, files, and passwords.

When **Local access is ready** appears, open the address under **Open Oysterun** (usually `http://localhost:8802/app/sessions`). Over SSH, first run the forwarding command on **your own computer**, replacing the user and server in `ssh -L 8802:localhost:8802 user@server`. Keep that connection open.

At **Enable remote access on your phone now?**, press Enter to skip pairing without printing a QR code. Type `y` to pair now, or run `oysterun bind` later. The binding link opens in a browser without SSH forwarding. When the installer finishes, look for **Oysterun is ready.**

For unattended Setup, prepare a private file as the Host user using a real absolute path without symlinks and permissions `600`. Unlike interactive Setup, unattended Setup does not create a missing `default_browse_root` automatically—the folder must already exist as a real directory (for security, we recommend using a directory owned by the Host user). This Bash example creates `$HOME/OysterunAgents` first (stopping immediately under `set -eu` if directory creation fails), prompts once for the password on a trusted terminal without putting it on the command line, and removes the temporary file on exit. You can also set `browse_root` to another existing absolute directory. For automation, supply the same four fields from your secret manager.

```bash
(
  set -eu
  set +x
  umask 077
  browse_root="$HOME/OysterunAgents"
  mkdir -p "$browse_root"
  file=$(mktemp "$HOME/.oysterun-setup.XXXXXXXX")
  trap 'rm -f "$file"' EXIT
  unset password
  IFS= read -rs -p 'Host password: ' password </dev/tty
  printf '\n'
  printf '%s\n' 'display_name=my-host' \
    "default_browse_root=$browse_root" \
    "dashboard_password=$password" \
    'daily_telemetry_enabled=true' > "$file"
  unset password
  oysterun onboard --setup-input-file "$file"
)
```

Set `daily_telemetry_enabled=false` to opt out. For a fresh terminal installation, replace the `oysterun onboard` line with `curl -fsSL https://oysterun.com/install.sh | bash -s -- --setup-input-file "$file"`.

Keep the Host URL and the Host password private. A QR code can carry temporary sign-in or binding information, so never publish or save a live QR.

On Ubuntu, Setup prints one **Start at boot** result (macOS does not print it):

| Start at boot | What to do |
|---|---|
| **enabled** | Nothing |
| **not enabled yet** | Paste the printed `sudo loginctl enable-linger [your Ubuntu user]` command and press Enter. If asked, type the password you use to log in to this Ubuntu computer; it stays invisible while you type. Then run `loginctl show-user [your Ubuntu user] -p Linger`; success shows `Linger=yes`. |
| **not set up** | Run `oysterun setup` again, or run the installer with `--reinstall`, then follow the new result |
| **this system does not support it** | Run `oysterun service:start` after each server restart |

If startup fails, use the last terminal error to correct that step, then run `oysterun setup` again.

<details>
<summary>More details: what Setup shows</summary>

Key lines from a first interactive SSH setup using the default port, with other output omitted.

```terminal
[1/5] Host name
[2/5] Default project folder
[3/5] Host password
[4/5] Help improve Oysterun?
? Enable daily telemetry? (Y/n)
  ✓ Oysterun Host is running
  ✓ Local access is ready
  Open Oysterun
  http://localhost:8802/app/sessions
  Accessing over SSH? Run this on your local computer:
  ssh -L 8802:localhost:8802 user@<this-server-host>
  Optional — Enable remote access on your phone
? Enable remote access on your phone now? (y/N)
```

Run `oysterun service:status` anytime to verify the active service status, config path, and running mode.

</details>

## Sign in and pair the phone App {#browser-and-phone}

1. Open the local address from Setup on your computer. If prompted, enter the Host password. For SSH, keep the forwarding connection open.
2. Confirm you land on the **Sessions** screen: before any Session exists, it shows **No sessions yet** (after your first Session, sign-in opens your last conversation instead, and **Running Sessions** in the left sidebar lists your Sessions; on a phone, tap the top-left **>|** toggle).

![The screen shown before any Session exists](media/sessions-ready.webp "Before any Session exists, No sessions yet proves the browser reached the new Host. New Session, Mail, and Host Preferences are under OYSTERUN (current builds label the usage tile Usage; older screenshots show Token Usage).")

3. To verify your Host name, choose **OYSTERUN → Host Preferences** in the left sidebar (on a phone, tap **>|** first) and compare **Host Display Name** under **Host Identity & Folder** with the name you entered in Setup.

**Connect from your phone browser (works on iPhone and Android)**

1. After signing in on your computer, open left sidebar **OYSTERUN → Host Preferences → Account & Remote** and choose **Sign in to Enable Remote** (if this Host is already bound, open **Connection & QR** and turn on **Remote Access**).
2. In **Connection & QR**, wait until **Remote Access** shows **On (Ready)** (and **Managed Tunnel Status** shows **Ready**).
3. On your phone, open [My Hosts](/login/) (`https://oysterun.com/login/`) in your mobile browser, sign in with that same Apple or Google account, and select your Host.

The Android app is currently in Google Play internal testing only—use your mobile browser on Android. On iPhone, you can view [Oysterun on the App Store](https://apps.apple.com/tw/app/oysterun/id6762069229). Older App builds already show a **Scan QR code** button, but that older scanner only accepts a Host URL and login token—not the new account-binding QR code.

**Two-step QR pairing (only when your App welcome screen says "pair and enable Remote Access")**

1. Check the welcome screen of your Oysterun mobile app first. Only use two-step QR pairing if it explicitly says *"Scan the QR code on your computer to pair and enable Remote Access"*. Otherwise, use the computer sign-in + phone browser path above.
2. In desktop Setup, choose **Use on Phone App (Remote Access)** (or later choose **Enable Remote Access…** in the Mac menu bar, or open **OYSTERUN → Host Preferences → Account & Remote → Enable Remote Access (Phone QR)**).
3. **Download Oysterun App** shows the first QR code (download link only). Scan it with your phone camera if needed, then click **I have the Oysterun App →** on the computer to show the second, single-use pairing QR code (valid 10 minutes).
4. In the app, tap **Scan QR Code** and scan that second pairing code. Sign in with Apple or Google, check the Host name under **Pair this Host?** (first-time pairing) or **Reconnect this Host?** (reconnecting a Host already linked to the same account), and tap **Bind & Connect**. If an explicit error appears (such as sign-in expired, QR code expired, or network failure), follow the prompt to sign in again, click **Generate New QR Code**, or check your connection.

If an older scanner asks for a Host URL or bootstrap token, or you still cannot confirm pairing, do not rescan repeatedly—use **Sign in on this computer instead** (or **OYSTERUN → Host Preferences → Account & Remote → Sign in to Enable Remote**) and open [My Hosts](/login/) in your phone browser.

In Terminal, `oysterun bind` asks whether you have the app. Answering no shows the download QR code first. Use the single-use pairing code with a supported App build, or open the private sign-in link in any browser. If pairing expires or you cancel, run `oysterun bind` again.

Once your Host is **On (Ready)**, the Mac menu bar offers **Copy Remote URL** and **Generate QR Code**. When opening your Host in a browser, authenticate directly with your Host via **Sign in with Passkey**, **Approve with Phone App** (available once a compatible Oysterun App build is enrolled with your Host), or your **Host password**—without relying on Cloud signing keys. To pair another phone directly to an already-ready Host (separate from initial account binding), open **Host Preferences → Connection & QR → Pairing QR code → Generate Pairing QR** (see [Connect your phone](/guides/connect-phone-again/en/index.html#generate-login-qr)), and manage or revoke paired devices and Passkeys anytime under **Host Preferences → Authorized Devices**.

![Computer Setup Step 2A: Download Oysterun App QR code and I have the Oysterun App button](media/setup-step2a-download-qr.png "Step 2A on your computer: the first QR opens https://oysterun.com/download only. Click I have the Oysterun App → to reveal the pairing QR.")

![Computer Setup Step 2B: Single-use 10-minute pairing QR code screen (QR masked as a non-scannable example)](media/setup-step2b-pairing-qr.png "Step 2B on your computer: scan this single-use 10-minute pairing QR inside the Oysterun app (QR masked here as a non-scannable example). See Quick start or iPhone / Android sign-in for the mobile welcome screen.")

Turning off **Remote Access** keeps your account linked. **Unbind Account** disconnects this Host. **Delete account** disconnects all your Hosts and releases any 30-day Custom Address reservations. Your local files, Sessions and Host password stay on your computer.

<details>
<summary>More details</summary>

| Problem | What to do |
|---|---|
| A screen shows a different Host name or address | Close it and copy the correct address from `oysterun service:status` or **Host Preferences → Connection & QR** |
| A security warning remains | Do not enter the password; report the warning text and system version directly in [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues) |
| The password is rejected | Return to sign-in and enter the Host password set in Setup |
| Binding is required | Under **Account & Remote**, choose **Sign in to Enable Remote** or **Bind this Host**, whichever appears |
| The URL is unreachable | **Mac app:** check the Oysterun icon in the Mac menu bar and reopen the local page (`http://localhost:8802/app/sessions`). **Terminal install:** confirm the Host is running with `oysterun service:status`; for local-only Hosts, open `http://localhost:8802/app/sessions` (or via `ssh -L 8802:localhost:8802 <user>@<server>`) |

Find the macOS version in **Apple menu → About This Mac**, the Ubuntu version with `lsb_release -a`, or the iOS version in **Settings → General → About**. Never include a password, QR code, or token.

</details>

## Install and sign in to one Provider {#choose-provider}

A Provider runs the Agent inside each Session. Oysterun supports five equal alternatives. Install only one to continue, using the account you use to sign in to this Mac or Ubuntu computer—not an Oysterun account.

> **Prerequisite for npm-based Providers (Codex, Grok):** Oysterun keeps its own Node.js 22 runtime private and does not add `node` or `npm` to your terminal `PATH` or edit `~/.npmrc`. If `npm` is not installed in your terminal, install Node.js and npm yourself first (`nodejs.org`, `nvm`, or Homebrew), or choose **Claude Code**, **Antigravity**, or **OpenCode** which do not require npm.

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

You are signed in when Antigravity opens its main interface and shows your account email in the header instead of asking you to sign in. Oysterun does not require a specific minimum Antigravity version.

### [OpenCode](https://opencode.ai/docs/) {#install-opencode}

1. Install with OpenCode's official installer:

```bash
curl -fsSL https://opencode.ai/v2/install | bash
```

2. After installing, run `exec $SHELL` (or open a new terminal window), then sign in.
3. Sign in from Terminal, following the [official sign-in guide](https://opencode.ai/docs/cli/providers). Choose the model service (for example OpenAI or Anthropic) and the sign-in method; for OAuth, finish the browser or authorization-code flow, then return to Terminal:

```bash
opencode auth login
```

4. Confirm that the service you signed in to appears in the list:

```bash
opencode auth list
```

Oysterun does not require a specific minimum OpenCode version.

If your first Oysterun conversation shows **Login required**, return to this section and sign in to that tool again.

**Check that Oysterun found the Provider:**

1. From the desktop sidebar, choose the **New Session** tile under **OYSTERUN** to open **Session Setup**. On a phone, first open the drawer with the top-left **>|** toggle. You can also press **⌘⇧P** on macOS to open the command palette and choose **Open New Session**.
2. Select the Provider and press the **↻** button under **Model** (**Refresh provider models**).

A model is the AI version the Provider uses to answer and work. A running Host uses that button to find a newly installed Provider and build its model list; without it, discovery happens at the next Host start.

| You see | Meaning |
|---|---|
| **Installed: version … (found automatically)** | Ready |
| **Not installed** | Install and sign in, then refresh |
| **Update required: …** | Update from that Provider's official link above, then refresh again |

## Start your first Session {#first-session}

From the desktop sidebar, choose **New Session** under **OYSTERUN**. On a phone, open the drawer with **>|** first. This opens **Session Setup**:

1. Choose the Provider you just signed in to.
2. Choose an available model and reasoning effort—how much time and computation the Agent spends thinking.
3. Select the exact project folder in **Start Folder** (if your **Default Browse Root** is empty, click **Add folder here** to create a subfolder, open it, and click the triangle **Use this folder** button beside the path—see [Quick Start step 5](/getting-started/en/index.html#first-session)).
4. Confirm or edit **Session Name** (or click **Generate name**); there is no separate Agent name field.
5. Keep **Install/Overwrite Oysterun Skills** selected. It installs or updates only Oysterun instruction files for the Agent; it never overwrites project files.
6. Choose **Start Session**.

Success opens the new chat and lists it under **Running Sessions** in the sidebar.

![The Oysterun Skills control selected in Session Setup](media/session-skills.webp "Keep Install/Overwrite Oysterun Skills selected for the first Session.")

<details>
<summary>More details: if it does not start</summary>

| You see | What to do |
|---|---|
| **Not installed** | Install and sign in |
| **Update required** | Update |
| No model is available | Press **Refresh provider models** |
| A folder error | Select a project inside the Default Browse Root |
| Another error | Report the text and system version directly in [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues) |

Find the macOS version in **Apple menu → About This Mac**, the Ubuntu version with `lsb_release -a`, or the iOS version in **Settings → General → About**. Never include passwords or tokens.

If an existing Session is missing the product Skills, open that Session and press **⌘⇧P** on macOS or **Ctrl+Shift+P** on Windows and Linux, then choose **Open Session Profile**. In **Oysterun Skills**, choose **Install/Update Oysterun Skills** before asking it to use Mail.

</details>

Send a small, read-only first request:

```prompt
Read this project without changing files. Tell me the project folder name and summarize what it contains in three bullets.
```

![The first read-only request ready to send](media/first-prompt.webp "This small first request asks the Agent to read without changing files. The screenshots below show separate illustrative examples.")

Wait for the final reply:

| You see | Meaning |
|---|---|
| **Connected** | Only that the browser or App reached the Host |
| **Typing** or **Working** | The Agent is still processing |
| The full reply at the bottom of the conversation, and Typing/Working is gone | The task is complete |

![The first Session while Codex is still typing](media/session-working.webp "Typing or Working is progress, not the completed answer (illustrative example showing Codex; current builds label the sidebar tile Usage).")

To come back to it later:

1. In the desktop sidebar, open **Running Sessions** and choose the same Session. On a phone, first open the drawer with the top-left **>|** toggle.
2. If the Session has stopped, expand **Stopped**, open that row's **•••** menu, and choose **Resume Chat**.

Its name, Agent, project folder, and earlier reply should still match. Reopen that Session instead of creating a duplicate when you want to continue the same work.

## Receive your first Mail report {#first-mail-report}

1. In that Session, send:

```prompt
/oysterun_mail_skill Create a short webpage-style report (HTML) from your project summary. Give it a clear title and one-sentence summary, include no private data, and send it to my Oysterun Mail.
```

The /oysterun_… at the start tells the Agent which Oysterun skill to use.

2. Wait for the Agent to confirm that the report was sent.
3. See the result in **Mail** under **OYSTERUN** (on a phone, tap the top-left **>|** toggle to open the drawer first; on a desktop, it is in the left sidebar): the new report is at the top of **Inbox**.

![Narrated walkthrough: receive your first Mail report](media/mail-report-en-narrated.mp4 "Narrated walkthrough: receive your first Mail report")

Oysterun Mail is not an external email message.

![The first report in the Oysterun Mail inbox](media/mail-inbox.webp "The Mail tile opens Inbox, which shows the new report title and one-sentence summary (illustrative Inbox example; current builds label the usage tile Usage).")

![The opened Getting Started Demo report](media/mail-report.webp "Open the Mail item to read the complete report (illustrative report example).")

<details>
<summary>More details</summary>

| Problem | What to do |
|---|---|
| The Agent has not confirmed sending | Wait for it to finish |
| It confirmed but no item appears | Choose the **Mail** tile again |
| The Agent reports missing Skills | Open the command palette with **⌘⇧P** on macOS or **Ctrl+Shift+P** on Windows and Linux, choose **Open Session Profile**, install or update Oysterun Skills, and send the request again |

</details>

## What to read next {#what-to-read-next}

Continue with the [Guides](/guides/en/index.html) for task-focused instructions and explanations.

## Uninstall Oysterun {#uninstall-oysterun}

Run these commands as the user who installed Oysterun to cleanly remove the Host service, configuration, and CLI (on macOS Shared Standalone Core installs, unreferenced Core versions and the shared launcher are pruned only after the last Host using them is removed, while sibling Hosts remain untouched; delete **Oysterun Host.app** from Applications separately if you no longer want the menu bar app).

1. Preview the exact removal plan first:

```bash
oysterun uninstall --dry-run --confirm DELETE
```

2. Read the preview. It must name the Host service, configuration, and Oysterun terminal command installed for this user; stop if any item is unexpected.
3. Remove the selected Host service, its configuration, and the Oysterun terminal command installed for this user:

```bash
oysterun uninstall --confirm DELETE
```

The default browse root, Agent folders, projects, Node.js, npm, and unrelated global packages are preserved. To remove the service while retaining Oysterun configuration and its terminal command, use `oysterun uninstall --keep-config` instead; do not combine it with `--confirm DELETE`.

| Result | Meaning |
|---|---|
| **Complete uninstall succeeded: service removed, configuration removed, CLI removed; user data preserved.** | Success |
| A check-before-removal error | Oysterun could not confirm the files or permissions it would remove |
| **Complete uninstall failed at …** | Removal stopped at the named step; keep the complete output and correct that step |

<details>
<summary>More details</summary>

If the cause is unclear, report it directly in [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues). Find the macOS version in **Apple menu → About This Mac**, the Ubuntu version with `lsb_release -a`, or the iOS version in **Settings → General → About**. Never include passwords or tokens.

</details>
