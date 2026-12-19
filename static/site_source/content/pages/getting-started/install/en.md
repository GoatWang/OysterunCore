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
  - host-service/linux-boot-autostart.mjs
  - host-service/host-telemetry.mjs
  - host-service/setup-provider-model-defaults.mjs
  - host-service/provider-command-detection.mjs
  - host-service/provider-registry.mjs
  - dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/mail/MailSurface.tsx
  - dev/client/web-chat/src/oysterun/sharedHostMenu.ts
  - dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx
  - host-service/complete-cli-uninstall.mjs
  - skills/oysterun-mail/SKILL.md
screens:
  - { screen: "Terminal", section: "Setup", heading: "host-setup" }
  - { screen: "Sidebar", section: "OYSTERUN", heading: "browser-and-phone" }
  - { screen: "Session Setup", section: "Agent Runtime", heading: "choose-provider" }
  - { screen: "Session Setup", section: "Start Folder", heading: "first-session" }
  - { screen: "Mail", section: "Inbox", heading: "first-mail-report" }
product_version: 1.6.0-beta.61
updated: 2026-12-19
---

Go from a new Oysterun installation to one useful result: a first conversation and a first Mail report.

| Term | Meaning |
|---|---|
| **Host** | The Oysterun service on your own computer or server |
| **Session** | A working conversation in one project folder |
| **Agent** | The AI assistant that reads files, edits files, and runs commands on your computer, in that project folder |
| **Provider** | Codex, Claude Code, Grok, Antigravity, or OpenCode—runs the Agent |
| **Oysterun Mail** | The product inbox where Agents can deliver reports |

You need one Mac or Ubuntu computer, a browser, and an iPhone for the App. Install only one Provider to begin.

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

Oysterun bundles a private, checksum-verified Node.js 22 runtime under `~/.local/share/oysterun/runtime` so installing Oysterun does not require Homebrew, does not edit `~/.npmrc` or your global npm prefix, and does not place `node` or `npm` on your terminal `PATH`.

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

1. **macOS Desktop App:** Download the lightweight macOS `.dmg` from `oysterun.com/download`, drag **Oysterun** to Applications, and open it. First launch adds the Oysterun icon to the menu bar and opens `/app/setup` in your browser.
2. **macOS Terminal, Ubuntu Desktop, or Pure SSH Server:** Open a terminal as the same operating-system user who will run the Host and Provider (do not use `sudo npm install -g oysterun`) and run:

```bash
curl -fsSL https://oysterun.com/install.sh | bash
```

The installer downloads and verifies Oysterun's private Node.js 22 runtime, installs the `oysterun` CLI into `~/.local/share/oysterun/npm` with a launcher in `~/.local/bin/oysterun` (optionally offering `/usr/local/bin/oysterun` with an explicit explanation before `sudo`, and falling back cleanly to `~/.local/bin/oysterun` if skipped), reuses an already-verified matching version without redundant reinstalls, and opens guided Host Setup when configuration is missing.

Success means the package is prepared and guided Setup opens.

<details>
<summary>More details</summary>

The installer identifies the selected release and prepared package before it opens Setup:

```terminal
  ✓ Oysterun release selected: [current version] ([release channel])
  ✓ Package prepared: [current version]; running Host qualification follows onboarding.
```

A **release channel** is the release track; **Beta** is the current test release. **Onboarding** is the guided Setup you complete next. **Host qualification follows onboarding** means Oysterun checks the Host after Setup.

| Problem | What to do |
|---|---|
| Installation fails | Check that the download works, the current user can write to `~/.local/share/oysterun`, and the OS is supported |
| Non-interactive SSH / no TTY | Re-run with `ssh -t` for interactive Setup, or pass `--setup-input-file <path>` (see below) |
| Installation succeeds but Setup does not open | Run `oysterun setup` as the same user |

</details>

## Complete Host Setup {#host-setup}

Setup does not require a Provider. Every Host starts **Local only** by default—no Oysterun account or cloud tunnel is required to work locally. Setup is interactive in either `/app/setup` (Desktop) or your terminal (SSH/CLI). If an AI coding agent is helping you, type the answers yourself, especially the hidden password. Terminal Setup uses five concise steps:

1. **Host name** — **Name this Host** defaults to `oysterun-<computer name>`. Press Enter to accept it, or type another recognizable name.
2. **Project folders** — **Default Browse Root** defaults to `~/OysterunAgents`. Press Enter to accept the recommended folder, and keep your project folders inside it.
3. **Host password** — at **Create Host password** type the password used by the browser and App, then type it again at **Confirm Host password**. Both stay hidden while you type.
4. **Help improve Oysterun?** — defaults to **ON** (`Y/n`). Optional daily telemetry sends one anonymous daily usage summary directly to Oysterun Cloud (no third-party analytics) after each completed local day, using a random local ID not linked to your account or email. It sends feature-use counts and environment versions only—never conversations, files, paths, terminal output, project names, or credentials. You can change it anytime in **Host Preferences**; turning it off clears unsent local counts.
5. **Phone app & Start Host** — answer **Enable remote access on your phone now? (y/N)**. Answering `n` (default) starts your Host immediately in **Local only** mode with **zero QR codes** printed in terminal output or logs. Answering `y` walks you through binding a verified Apple or Google account so Managed Remote Access can activate. On Ubuntu, Setup also reports whether the Host will start automatically after the server restarts.

Success means **Oysterun is ready** appears and `http://localhost:8802/app/sessions` opens (over SSH, forward port `8802` with `ssh -L 8802:localhost:8802 <user>@<server>`). Installing the CLI alone is not success.

For unattended or non-TTY SSH setup, create a mode-`600` setup input file and run `oysterun onboard --setup-input-file /path/to/setup.env` (the Host starts in **Local only** mode with no QR printed):

```bash
cat <<'EOF' > /tmp/oysterun-setup.env
display_name=my-ubuntu-host
default_browse_root=/home/<user>/OysterunAgents
dashboard_password=choose-a-strong-password
daily_telemetry_enabled=true
EOF
chmod 600 /tmp/oysterun-setup.env
oysterun onboard --setup-input-file /tmp/oysterun-setup.env
```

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

Values in brackets come from your computer or choices:

```terminal
[1/5] Host name
? Name this Host [oysterun-<computer name>]:

[2/5] Project folders
Default Browse Root [~/OysterunAgents]:

[3/5] Host password
? Create Host password:
? Confirm Host password:

[4/5] Help improve Oysterun?
? Help improve Oysterun? (Y/n)

[5/5] Phone app & Start Host
? Enable remote access on your phone now? (y/N) n
  ✓ Oysterun Host is running at http://localhost:8802/app/sessions

Oysterun is ready.
Mode: Local only
Config: [Host config path]
Open Oysterun: http://localhost:8802/app/sessions
SSH: ssh -L 8802:localhost:8802 [user]@[server]

[On Ubuntu, one of these results follows:]
Start at boot: enabled. The Host starts by itself after this server restarts.

Start at boot: not enabled yet. Run this once, then the Host starts by itself after a restart:
  sudo loginctl enable-linger [your Ubuntu user]

Start at boot: not set up. Run Setup again (or the installer with --reinstall) to set it up.

Start at boot: this system does not support it (no systemd). After a restart, run: oysterun service:start
```

Run `oysterun service:status` anytime to verify the active service status, config path, and running mode.

</details>

## Sign in and pair the phone App {#browser-and-phone}

1. Open `http://localhost:8802/app/sessions` in an ordinary browser on your computer (or over `ssh -L 8802:localhost:8802 <user>@<server>`) and sign in with your Host password.
2. Choose the **Host Preferences** tile under **OYSTERUN**. On a phone, tap the top-left **>|** toggle to open the drawer first.
3. Under **Host Identity And Browse Root**, compare **Host Display Name** with the name entered in Setup.

Before any Session exists, this screen shows **No sessions yet**. After your first Session, sign-in opens your last conversation instead. Use **Running Sessions** in the desktop sidebar to find the list; on a phone, open the same drawer with the top-left **>|** toggle.

![The screen shown before any Session exists](media/sessions-ready.webp "Before any Session exists, No sessions yet proves the browser reached the new Host. New Session, Mail, and Host Preferences are under OYSTERUN.")

To enable Remote Access and pair the phone App (**mandatory verified Apple or Google account binding, with no grace period**):

1. Install the [Oysterun App](https://apps.apple.com/tw/app/oysterun/id6762069229) (iPhone or Android).
2. On your computer, open **Enable Remote Access…** from the macOS menu bar (or go to **Host Preferences → Connection** / `/app/setup?step=phone`). In Step 2, choosing **Use on this computer (localhost)** enters `/app/sessions` with zero QR; choosing **Connect Phone / Enable Remote** shows a 10-minute single-use **Binding QR** (which carries no Tunnel URL or Host password).
3. In the Oysterun App, tap **Scan QR Code** (the primary launch action), sign in with your verified Apple or Google account, and confirm the Host. Your Host binds and activates Managed Tunnel and WebRTC dynamically **without restarting** and **without asking for a second password**.
4. Once `Remote Ready`, your macOS menu bar expands to **Generate QR Code** and **Copy Remote URL**, and you can open your Host from **My Hosts** (`oysterun.com/login` or the App) or generate a 15-minute **Login QR** in **Host Preferences → Connection → Login QR code → Generate Login QR**.

![A login QR generated in Host Preferences](media/login-qr.webp "A login QR expires after 15 minutes (and a Binding QR expires after 10 minutes). Never share an active QR with anyone.")

![The Oysterun App sign-in screen on an iPhone Simulator](media/app-sign-in.webp "Tap Scan QR Code as the primary entry, sign in with Apple or Google, or use URL & Password for direct connections."){.small}

The browser and phone are two ways to use the same Host and the same Sessions; pairing the phone does not create another Host. If you ever unbind your account or delete it, remote Managed Tunnel, TURN/WebRTC, and remote Websites stop immediately and your Host returns to **Local only** while keeping all local files, Sessions, and your Host password intact (with a 30-day Custom Address hold for the same account, and cross-account Websites staying `owner_only` until explicitly re-shared).

<details>
<summary>More details</summary>

| Problem | What to do |
|---|---|
| A screen shows a different Host name or address | Close it and copy the correct address from `oysterun service:status` or **Host Preferences → Connection** |
| A security warning remains | Do not enter the password; report the warning text and system version directly in [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues) |
| The password is rejected | Return to sign-in and enter the Host password set in Setup |
| Remote access says account binding is required | Open **Enable Remote Access…** (`/app/setup?step=phone`) and bind a verified Apple or Google account; Managed Remote Access requires a bound verified account with no grace period |
| The URL is unreachable | Confirm the Host is running with `oysterun service:status`; for local-only Hosts, open `http://localhost:8802/app/sessions` (or via `ssh -L 8802:localhost:8802 <user>@<server>`) |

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
2. Select the Provider and press **Refresh provider models**.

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
3. Give the Agent and Session recognizable names.
4. Select the exact project folder you want the Agent to use.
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

![The first read-only request ready to send](media/first-prompt.webp "This small first request asks the Agent to read without changing files.")

Wait for the final reply:

| You see | Meaning |
|---|---|
| **Connected** | Only that the browser or App reached the Host |
| **Typing** or **Working** | The Agent is still processing |
| The full reply at the bottom of the conversation, and Typing/Working is gone | The task is complete |

![The first Session while Codex is still typing](media/session-working.webp "Typing or Working is progress, not the completed answer.")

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

![The first report in the Oysterun Mail inbox](media/mail-inbox.webp "The Mail tile opens Inbox, which shows the new report title and one-sentence summary.")

![The opened Getting Started Demo report](media/mail-report.webp "Open the Mail item to read the complete report.")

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

In a terminal, as the operating-system user who runs the Host:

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
