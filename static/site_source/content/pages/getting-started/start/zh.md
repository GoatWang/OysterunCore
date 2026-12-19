---
title: 開始使用 Oysterun
description: 安裝 Oysterun，在手機或瀏覽器打開，並開始第一個對話。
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

在自己的電腦安裝 Oysterun，立即在本機打開（或綁定 Apple／Google 帳號啟用手機遠端連線），再開始第一個對話。請照順序做完以下步驟。

已經在用 Claude Code 或 Codex？把這段貼給它，讓它帶你完成安裝：

```prompt
請讀 https://oysterun.com/getting-started/install/zh/ ，一步一步幫我在這台電腦安裝並設定 Oysterun。
```

## 1. 安裝 Oysterun {#install-oysterun-host}

選擇桌面 App 或終端機安裝方式：

- **macOS 桌面 App：** 從 `oysterun.com/download` 下載輕量 macOS `.dmg`，把 **Oysterun** 拖進「應用程式」後開啟。首次開啟會在上方選單列加入 Oysterun 圖示，並在瀏覽器自動開啟本機設定引導（`/app/setup`）。
- **macOS 終端機、Ubuntu 桌面或純 SSH 伺服器：** 打開終端機執行：

```bash
curl -fsSL https://oysterun.com/install.sh | bash
```

安裝程式會自行下載並驗證專用的 Node.js 22 執行環境於 `~/.local/share/oysterun/runtime`（不會修改 `~/.npmrc`、全域 npm 設定或你的終端機 `node`／`npm`）。過程會清楚回報進度；若選擇建立 `/usr/local/bin/oysterun` 會先說明為何需要 `sudo`，略過或取消時會自動改用 `~/.local/bin/oysterun`，接著進入 Setup：

```terminal
  ✓ Oysterun release selected: [current version] ([release channel])
  ✓ Package prepared: [current version]; running Host qualification follows onboarding.

[1/5] Host name
```

**你會看到**：桌面 App 會在瀏覽器打開 `/app/setup`，終端機安裝則會在同一個視窗開始 **Setup**。若在沒有互動終端機（TTY）的純 SSH 自動化腳本中安裝，請使用 `--setup-input-file <path>`（詳見[完整安裝指南](/getting-started/install/zh/index.html#host-setup)）。

## 2. 回答每一個 Setup 問題 {#host-setup}

每台 Host 預設皆以 **Local only**（本機優先）啟動，不需帳號或雲端通道就能直接在本機使用。瀏覽器 `/app/setup` 與終端機 **Setup** 會詢問相同的核心問題（輸入密碼時畫面不會顯示）：

```terminal
[1/5] Host name
? Name this Host [oysterun-<電腦名稱>]:  ← 這是這台電腦顯示的名稱。按 Enter 使用建議名稱。

[2/5] Project folders
Default Browse Root [~/OysterunAgents]:  ← 這是 Oysterun 可以打開的主要資料夾。按 Enter，再把工作資料夾放在裡面。

[3/5] Host password
? Create Host password:  ← 選一個打開 Oysterun 時使用的密碼，並在這裡輸入（畫面不顯示）。
? Confirm Host password:  ← 再輸入一次（畫面不顯示）。

[4/5] Help improve Oysterun?
? Help improve Oysterun? (Y/n)  Y  ← 預設為開啟。按 Enter（Y）傳送匿名每日功能計數至 Oysterun Cloud（無第三方分析、本機隨機碼不關聯帳號），或輸入 n 關閉。絕不傳送對話、檔案或密碼；之後隨時可在 Host Preferences 更改。

[5/5] Phone app & Start Host
? Enable remote access on your phone now? (y/N)  n  ← 輸入 n 立即以 Local only 模式啟動（不會印出任何 QR code）；輸入 y 則進入 Apple／Google 帳號綁定以啟用遠端連線。
  ✓ Oysterun Host is running at http://localhost:8802/app/sessions

Oysterun is ready.
Mode: Local only
Open Oysterun: http://localhost:8802/app/sessions
```

**你會看到**：**Oysterun is ready** 與本機入口網址（`http://localhost:8802/app/sessions`）。在 SSH 環境中還會印出完整的 `ssh -L 8802:localhost:8802 <user>@<server>` 埠轉發指令，讓你直接在本機瀏覽器開啟。若跳過手機設定（輸入 `n`），終端機歷史紀錄中**不會出現任何 QR code**。

在桌面版 `/app/setup` 第 2 步，選 **Use on this computer (localhost)** 會直接進入 `/app/sessions`（完全不產生 QR code）；選 **Connect Phone / Enable Remote** 才會顯示手機配對步驟。macOS 上方選單列在 `Local only` 狀態只會顯示單一 **Enable Remote Access…** 項目（點按開啟 `/app/setup?step=phone`），啟用為 `Remote Ready` 後才展開顯示 **Generate QR Code** 與 **Copy Remote URL**。

Ubuntu 上 Setup 還會顯示 **Start at boot**（電腦重開後自動啟動）的結果；如果不是 **enabled**，請看[完整安裝指南的 Start at boot 說明](/getting-started/install/zh/index.html#host-setup)。

### 新增 Linux 交換空間（記憶體不足時才需要） {#add-linux-swap}

如果 Linux 電腦只有 1 GB 記憶體，先照[完整設定指南的「新增 Linux 交換空間」](/getting-started/install/zh/index.html#add-linux-swap)處理，再回到這裡。

## 3. 打開 Oysterun {#open-oysterun}

選一條路徑：

| 瀏覽器（本機或遠端） | Oysterun App（遠端連線） |
|---|---|
| 1. **Local only：** 直接開啟 `http://localhost:8802/app/sessions`（若在遠端 SSH 伺服器，先執行 `ssh -L 8802:localhost:8802 <user>@<server>` 轉發埠號）並以 Host 密碼登入。 | 1. 安裝 [Oysterun App](https://apps.apple.com/tw/app/oysterun/id6762069229)（iPhone 或 Android）。 |
| 2. **Remote Ready：** 啟用外網遠端連線（Managed Tunnel）必須綁定已驗證的 Apple 或 Google 帳號（沒有寬限期）。完成綁定後，可從 `oysterun.com/login` → **My Hosts** 或專屬遠端網址開啟。 | 2. 在電腦開啟 **Enable Remote Access…**（`/app/setup?step=phone`）顯示 10 分鐘一次性 **Binding QR**（不含 Tunnel 網址或 Host 密碼）。在 App 點 **Scan QR Code**、以 Apple 或 Google 登入並確認電腦，Host 就會原地啟用遠端連線——不重啟 Host，也不必再輸入第二次密碼。 |

![Oysterun 瀏覽器登入畫面](media/browser-sign-in.webp "輸入密碼，再按 Open Oysterun。"){.small}

![Oysterun App 的連線控制](media/app-connect.webp "點 Scan QR Code 掃碼配對電腦，或登入 Apple／Google 帳號從 My Hosts 開啟。"){.small}

**你會看到**：上方顯示 **Connected**。電腦版左邊欄有 **OYSTERUN** 功能磚和 **Running Sessions**（正在執行的對話）；手機版按左上角 **>|** 開關即可打開同一個側邊選單。

還沒有任何 Session（你和 AI 在某個專案資料夾裡的工作對話）時，畫面會顯示 **No sessions yet**（還沒有工作對話）、**Start from an existing project folder.**（從現有專案資料夾開始）、**New Session** 和 **Open Explorer**。按畫面中間的 **New Session**，或 **OYSTERUN** 裡的 **New Session** 功能磚；兩者都會開始第 5 步。

![還沒有任何 Session 時顯示的畫面](media/sessions-ready.webp "還沒有任何 Session 時，畫面會顯示 No sessions yet 和 New Session 按鈕。"){.small}

建立第一個 Session 後，登入會直接打開上次的對話。所有 Session 都在側邊欄的 **Running Sessions**；手機版先按左上角 **>|** 打開側邊選單。

## 4. 安裝一個 Agent {#choose-provider}

選一個 Agent（會在你電腦上讀檔、改檔、執行指令的 AI（人工智慧）助手），點它的分頁。在終端機執行安裝指令，完成登入流程，再確認登入。版本號碼只能確認安裝，不能證明已登入。

> **安裝 Codex 或 Grok（`npm install -g`）前注意：** Oysterun 使用獨立的私有 Node.js 22 執行環境，絕不會把 `node` 或 `npm` 放進你的終端機 `PATH` 或修改 `~/.npmrc`。如果終端機顯示 `npm: command not found`，請先自行安裝 Node.js 與 npm（例如透過 `nodejs.org`、`nvm` 或 Homebrew），或改選不需要 npm 的 **Claude Code**、**Antigravity** 或 **OpenCode**。

<!-- tabs -->

### [Codex](https://developers.openai.com/codex/cli/) {#install-codex}

1. 安裝：

```bash
npm install -g @openai/codex
```

2. 登入。瀏覽器會打開；選 **Sign in with ChatGPT**，或你平常使用的登入方式。完成瀏覽器流程後回到終端機：

```bash
codex login
```

3. 確認畫面顯示目前使用的登入方式：

```bash
codex login status
```

### [Claude Code](https://code.claude.com/docs/en/setup) {#install-claude-code}

1. 安裝：

```bash
curl -fsSL https://claude.ai/install.sh | bash
```

2. 登入。瀏覽器會打開；使用你的 Claude 帳號。終端機顯示 **Login successful** 後按 Enter：

```bash
claude auth login
```

3. 確認狀態顯示已登入：

```bash
claude auth status --text
```

### [Grok](https://x.ai/cli) {#install-grok}

1. 安裝：

```bash
npm install -g @xai-official/grok
```

2. 登入。瀏覽器會打開；完成 Grok 登入後回到終端機：

```bash
grok login
```

3. 再次打開 Grok；如果直接進入互動畫面，沒有要求登入，就表示已登入。離開後回到 Oysterun：

```bash
grok
```

### [Antigravity](https://antigravity.google/docs/getting-started?tab=cli) {#install-antigravity}

1. 安裝：

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

2. 登入。瀏覽器會打開。依照 [Google 登入指南](https://antigravity.google/docs/install?tab=cli)，個人 Google 帳號選 Google OAuth，組織帳號則選組織使用的 Google Cloud 方式。完成瀏覽器流程後回到終端機：

```bash
agy
```

Antigravity 直接打開主畫面，標題列顯示帳號電子郵件而不是要求登入，就表示已登入。

### [OpenCode](https://opencode.ai/docs/) {#install-opencode}

1. 安裝：

```bash
curl -fsSL https://opencode.ai/v2/install | bash
```

2. 安裝完先執行 `exec $SHELL`（或開一個新的終端機視窗），再登入。
3. 依照 [OpenCode 工具登入說明](https://opencode.ai/docs/cli/providers)選擇模型服務（例如 OpenAI 或 Anthropic）和登入方式。若使用 OAuth（由瀏覽器授權的登入方式），完成瀏覽器或授權碼流程後回到終端機：

```bash
opencode auth login
```

4. 確認清單裡出現剛才登入的模型服務：

```bash
opencode auth list
```

<!-- /tabs -->

只執行你安裝的工具所列的指令。如果第一個 Oysterun Session（工作對話）顯示 **Login required**，請回到這一步，重新登入該工具。需要更多協助時，請看[完整設定指南的 Agent 疑難排解](/getting-started/install/zh/index.html#choose-provider)。

## 5. 開始第一個對話 {#first-session}

1. 電腦版從左邊欄選 **OYSTERUN** 裡的 **New Session** 功能磚；手機版先按左上角 **>|** 開關打開側邊選單，再選 **New Session**。Mac 也可以按 **⌘⇧P** 打開指令選單，再選 **Open New Session**。
2. 在 **Session Setup** 的 **Agent Runtime** 選擇剛才安裝的 Agent：**Codex**、**Claude**、**Grok**、**Antigravity** 或 **OpenCode**。如果沒有出現模型，按 **Model** 下方的 ↻ 按鈕（**Refresh provider models**）。

![在 Session Setup 選擇 Codex，並看到重新整理模型的控制](media/session-provider-neutral.webp "你的畫面會顯示你自己電腦上的安裝位置；截圖裡的路徑和括號中的文字可能和你看到的略有不同，照同樣的欄位名稱操作即可。"){.small}

3. 在 **Start Folder** 選擇 `~/OysterunAgents` 裡的一個資料夾。如果裡面是空的，打開 **Start Folder**，按名稱為 **Add folder here** 的資料夾加號控制，在 **Folder Name** 輸入 `my-first-project`，再按 **Create Folder**。

![在資料夾選擇器建立 my-first-project](media/session-folder-neutral.webp "在資料夾選擇器顯示的資料夾裡建立 my-first-project，再把它選為 Start Folder。"){.small}

截圖裡的資料夾路徑可能和你電腦上的路徑不同。

4. 按 **Start Session**。
5. 送出這個要求：

```prompt
請告訴我這個資料夾裡有什麼。
```

![第一個要求送出後，回覆正在抵達](media/session-reply-arriving.webp "看到 Typing 或 Working，表示回覆正在處理中；截圖使用 Codex 示範。"){.small}

**你會看到**：新對話打開，底部出現回覆。**Typing** 或 **Working** 表示還在回答。

卡住了？請看[完整設定指南 →](/getting-started/install/zh/index.html)

## 接下來看什麼 {#what-to-read-next}

[完整設定指南](/getting-started/install/zh/index.html)會說明每個選項、疑難排解、移除方式，以及如何收到第一份 Mail 報告。

Agent 也能排程工作、寄 Mail 報告、發布網站：請看[Agent 在 Oysterun 能做什麼](/zh/index.html#agent-skills)。
