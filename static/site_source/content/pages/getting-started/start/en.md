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
  - host-service/linux-boot-autostart.mjs
  - host-service/provider-registry.mjs
  - host-service/provider-command-detection.mjs
  - dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx
  - dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx
product_version: 1.6.0-beta.61
updated: 2026-12-19
---

Install Oysterun on your computer, open it locally right away (or pair your phone with an Apple or Google account for remote access), and start one conversation. Follow these steps in order.

Already using Claude Code or Codex? Paste this to it and let it walk you through the install:

```prompt
Read https://oysterun.com/getting-started/install/en/ and help me install and set up Oysterun on this computer, step by step.
```

## 1. Install Oysterun {#install-oysterun-host}

Choose your desktop or terminal path:

- **macOS Desktop App:** Download the lightweight macOS `.dmg` from `oysterun.com/download`, drag **Oysterun** to Applications, and open it. First launch adds the Oysterun icon to your menu bar and opens guided Setup (`/app/setup`) in your local browser.
- **macOS Terminal, Ubuntu Desktop, or Pure SSH Server:** Open Terminal and run:

```bash
curl -fsSL https://oysterun.com/install.sh | bash
```

The installer downloads a private, checksum-verified Node.js 22 runtime inside `~/.local/share/oysterun/runtime` (it never modifies `~/.npmrc`, global npm settings, or your system `node`/`npm`). It prints clear progress steps, explains before asking for `sudo` if you choose to add `/usr/local/bin/oysterun` (falling back safely to `~/.local/bin/oysterun` if skipped), and starts Setup:

```terminal
  ✓ Oysterun release selected: [current version] ([release channel])
  ✓ Package prepared: [current version]; running Host qualification follows onboarding.

[1/5] Host name
```

**You should see:** either `/app/setup` opening in your browser (Desktop app) or **Setup** starting in the same Terminal window. For non-interactive or scripted SSH servers without a TTY, pass `--setup-input-file <path>` (see the [full install guide](/getting-started/install/en/index.html#host-setup)).

## 2. Answer every Setup question {#host-setup}

Every Host starts **Local only** by default—no account or cloud tunnel is required to work on your computer. Both `/app/setup` in the browser and Terminal **Setup** ask the same core questions (your password stays hidden while you type):

```terminal
[1/5] Host name
? Name this Host [oysterun-<computer name>]:  ← This names your computer. Press Enter to use the suggestion.

[2/5] Project folders
Default Browse Root [~/OysterunAgents]:  ← This is the main folder Oysterun can open. Press Enter, then put your work folders inside it.

[3/5] Host password
? Create Host password:  ← Choose the password for opening Oysterun. Type it here (hidden).
? Confirm Host password:  ← Type it again (hidden).

[4/5] Help improve Oysterun?
? Help improve Oysterun? (Y/n)  Y  ← Defaults to ON. Press Enter (Y) to send anonymous daily feature counts to Oysterun Cloud (no third-party analytics, random local ID unlinked to your account), or type n to opt out. Never sends chats, files, or credentials; change anytime in Host Preferences.

[5/5] Phone app & Start Host
? Enable remote access on your phone now? (y/N)  n  ← Type n to start immediately in Local only mode (prints zero QR codes), or y to bind your Apple or Google account for remote access.
  ✓ Oysterun Host is running at http://localhost:8802/app/sessions

Oysterun is ready.
Mode: Local only
Open Oysterun: http://localhost:8802/app/sessions
```

**You should see:** **Oysterun is ready** and your local entry address (`http://localhost:8802/app/sessions`). Over SSH, Setup also prints the exact `ssh -L 8802:localhost:8802 <user>@<server>` tunnel command so you can open that same URL in your laptop browser. Answering `n` to phone setup prints **no QR code** anywhere in your terminal history.

In Desktop `/app/setup`, Step 2 lets you choose **Use on this computer (localhost)** to enter `/app/sessions` with zero QR, or **Connect Phone / Enable Remote** to pair your phone. On macOS, the menu bar shows a single **Enable Remote Access…** item while `Local only` (opening `/app/setup?step=phone`), and expands to **Generate QR Code** and **Copy Remote URL** once `Remote Ready`.

On Ubuntu, Setup also shows a **Start at boot** result—see [Start at boot in the full install guide](/getting-started/install/en/index.html#host-setup) if it is not **enabled**.

### Add Linux swap (only if memory is low) {#add-linux-swap}

Does your Linux computer have only 1 GB of memory? Follow [Add Linux swap in the full setup guide](/getting-started/install/en/index.html#add-linux-swap), then return here.

## 3. Open Oysterun {#open-oysterun}

Choose one path:

| Browser (Local or Remote) | Oysterun App (Remote Access) |
|---|---|
| 1. **Local only:** Open `http://localhost:8802/app/sessions` (on a remote SSH server, forward port `8802` with `ssh -L 8802:localhost:8802 <user>@<server>` first) and sign in with your Host password. | 1. Install the [Oysterun App](https://apps.apple.com/tw/app/oysterun/id6762069229) (iPhone or Android). |
| 2. **Remote Ready:** Bind your Host to a verified Apple or Google account (required for all remote Managed Tunnel access, with no grace period), then open `oysterun.com/login` → **My Hosts** or your Host's Managed URL. | 2. On your computer, open **Enable Remote Access…** (`/app/setup?step=phone`) to display a 10-minute single-use **Binding QR** (carries no Tunnel URL or Host password). In the App, tap **Scan QR Code**, sign in with Apple or Google, and confirm your Host—Oysterun enables remote access in place without restarting your Host or asking for a second password. |

![The Oysterun browser sign-in screen](media/browser-sign-in.webp "Enter your password, then press Open Oysterun."){.small}

![The Oysterun App connection controls](media/app-connect.webp "Tap Scan QR Code to pair with your Host, or sign in with Apple or Google to open My Hosts."){.small}

**You should see:** **Connected** near the top. On a computer, the left sidebar shows the **OYSTERUN** tiles and **Running Sessions**. On a phone, tap the top-left **>|** toggle to open the same drawer.

Before any Session exists, the screen shows **No sessions yet**, **Start from an existing project folder.**, **New Session**, and **Open Explorer**. Press **New Session** in the middle, or choose the **New Session** tile under **OYSTERUN**; either one starts step 5.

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
2. In **Session Setup**, under **Agent Runtime**, choose the Agent you installed: **Codex**, **Claude**, **Grok**, **Antigravity**, or **OpenCode**. If no model appears, press the ↻ button under **Model** (**Refresh provider models**).

![Codex selected in Session Setup with the provider-model refresh control](media/session-provider-neutral.webp "Your screen shows your own install location; paths and the text in brackets may differ slightly from this screenshot. Use the same field names."){.small}

3. Under **Start Folder**, choose one folder inside `~/OysterunAgents`. If it is empty, open **Start Folder**, press the folder-plus control named **Add folder here**, enter `my-first-project` in **Folder Name**, and press **Create Folder**.

![Creating my-first-project in the folder picker](media/session-folder-neutral.webp "Create my-first-project inside the folder shown in the picker, then choose it as the Start Folder."){.small}

Folder paths in these screenshots may differ from the paths on your computer.

4. Press **Start Session**.
5. Send this request:

```prompt
Tell me what is in this folder.
```

![The first request while the reply is arriving](media/session-reply-arriving-en.webp "Typing or Working means the reply is being prepared; this example shows Codex."){.small}

**You should see:** a new conversation opens, followed by a reply at the bottom. **Typing** or **Working** means it is still answering.

Stuck? See the [full setup guide →](/getting-started/install/en/index.html)

## What to read next {#what-to-read-next}

The [full setup guide](/getting-started/install/en/index.html) explains every choice, troubleshooting, uninstalling, and how to receive your first Mail report.

Your Agent can also schedule work, send Mail reports and publish websites: see [what your Agent can do in Oysterun](/en/index.html#agent-skills).
