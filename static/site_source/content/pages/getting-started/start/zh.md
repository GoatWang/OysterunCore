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
product_version: 1.6.0-beta.42
updated: 2026-12-17
---

在自己的電腦安裝 Oysterun，打開它，再開始第一個對話。請照順序做完以下步驟。

已經在用 Claude Code 或 Codex？把這段貼給它，讓它帶你完成安裝：

```prompt
請讀 https://oysterun.com/getting-started/install/zh/ ，一步一步幫我在這台電腦安裝並設定 Oysterun。
```

## 1. 安裝 Oysterun {#install-oysterun-host}

1. 在 Mac 或 Ubuntu（一種 Linux 系統）電腦打開終端機。
2. 貼上這個指令，再按 Enter：

```bash
curl -fsSL https://oysterun.com/install.sh | bash
```

安裝程式也會確認這台電腦有 Node.js 22（Oysterun 執行時需要的程式工具）。以下英文狀態訊息都會自動出現，不需要操作；等到看到 **Oysterun is ready** 即可。

```terminal
  ✓ Oysterun release selected: [current version] ([release channel])
  ✓ Package prepared: [current version]; running Host qualification follows onboarding.

[1/7] Host name
```

**你會看到**：安裝完成，**Setup**（接下來的設定問答）在同一個終端機視窗開始。

## 2. 回答每一個 Setup 問題 {#host-setup}

**Setup**（接下來的設定問答）會顯示七個編號步驟。每個箭頭後面會用中文說明這一行，並告訴你要做什麼；輸入密碼時畫面不會顯示。

```terminal
[1/7] Host name
? Name this Host [oysterun-<電腦名稱>]:  ← 這是這台電腦顯示的名稱。按 Enter 使用建議名稱。

[2/7] Project folders
Default Browse Root [~/OysterunAgents]:  ← 這是 Oysterun 可以打開的主要資料夾。按 Enter，再把工作資料夾放在裡面。

[3/7] Host password
? Create Host password:  ← 選一個打開 Oysterun 時使用的密碼，並在這裡輸入（畫面不顯示）。
? Confirm Host password:  ← 再輸入一次（畫面不顯示）。

[4/7] Managed connectivity
  Registering with backend at https://api.oysterun.com...  ← 這讓你不用固定 IP，也能從外面連到這台電腦。等待即可，不用輸入。
  ✓ Cloud registration complete

[5/7] Help improve Oysterun?
? Enable daily telemetry? (Y/n)  Y  ← 輸入 Y 直接傳送選用的每日使用摘要至 Oysterun Cloud（不使用第三方分析服務、本機隨機碼不關聯帳號），或輸入 n 略過。絕不傳送對話、檔案或密碼；之後隨時可在 Host Preferences 更改。

[6/7] Phone app
? Show phone app download link and QR code? (y/N)  y  ← 現在要用 iPhone 就輸入 y；要跳過就輸入 n。
? Press Enter after installing the phone app to continue to login QR...  ← 安裝 App 後按 Enter。

[7/7] Start Host
  Installing LaunchAgent and starting Oysterun Host ([Host name])...  ← macOS 會顯示這一行；等待 Oysterun 在電腦上啟動。
  Preparing pid-file Host service and starting Oysterun Host ([Host name])...  ← Ubuntu 會顯示這一行；等待 Oysterun 在電腦上啟動。
  ✓ Oysterun Host is running at [本機網址]

Oysterun is ready.
Host URL: [你的 Oysterun 網址]
[選擇 y 時，登入 QR code 會顯示在這裡]
```

**你會看到**：**Oysterun is ready**、**Host URL**（打開 Oysterun 的網址）後面的網址，以及—如果第 6 步輸入 `y`—一個 QR code。不要分享網址、密碼或 QR code。

Ubuntu 上 Setup 還會顯示 **Start at boot**（電腦重開後自動啟動）的結果；如果不是 **enabled**，請看[完整安裝指南的 Start at boot 說明](/getting-started/install/zh/index.html#host-setup)。

### 新增 Linux 交換空間（記憶體不足時才需要） {#add-linux-swap}

如果 Linux 電腦只有 1 GB 記憶體，先照[完整設定指南的「新增 Linux 交換空間」](/getting-started/install/zh/index.html#add-linux-swap)處理，再回到這裡。

## 3. 打開 Oysterun {#open-oysterun}

選一條路徑：

| 瀏覽器 | Oysterun App |
|---|---|
| 1. 打開 **Host URL** 後面的網址（或到 `oysterun.com/login` 登入帳號從 **My Hosts** 開啟已綁定的電腦）。 | 1. 安裝 [Oysterun App](https://apps.apple.com/tw/app/oysterun/id6762069229)。 |
| 2. 若用 **Host URL** 開啟，在 **Password** 輸入剛才設定的密碼，按 **Open Oysterun**。 | 2. **已綁定帳號：** 直接用同一個 Apple 或 Google 帳號登入，從 **My Hosts** 選擇電腦。<br>**未綁定帳號（首次直接連線）：** 點 **Use URL & Password instead**，輸入 **Host URL or IP:port** 與 **Host password** 按 **Connect**，或按 **Scan QR code** 掃描 Setup 顯示的 QR code。 |

![Oysterun 瀏覽器登入畫面](media/browser-sign-in.webp "輸入密碼，再按 Open Oysterun。"){.small}

![Oysterun App 的連線控制](media/app-connect.webp "輸入網址和密碼後按 Connect，或按 Scan QR code。"){.small}

**你會看到**：上方顯示 **Connected**。電腦版左邊欄有 **OYSTERUN** 功能磚和 **Running Sessions**（正在執行的對話）；手機版按左上角 **>|** 開關即可打開同一個側邊選單。

還沒有任何 Session（你和 AI 在某個專案資料夾裡的工作對話）時，畫面會顯示 **No sessions yet**（還沒有工作對話）、**Start from an existing project folder.**（從現有專案資料夾開始）、**New Session** 和 **Open Explorer**。按畫面中間的 **New Session**，或 **OYSTERUN** 裡的 **New Session** 功能磚；兩者都會開始第 5 步。

![還沒有任何 Session 時顯示的畫面](media/sessions-ready.webp "還沒有任何 Session 時，畫面會顯示 No sessions yet 和 New Session 按鈕。"){.small}

建立第一個 Session 後，登入會直接打開上次的對話。所有 Session 都在側邊欄的 **Running Sessions**；手機版先按左上角 **>|** 打開側邊選單。

## 4. 安裝一個 Agent {#choose-provider}

選一個 Agent（會在你電腦上讀檔、改檔、執行指令的 AI（人工智慧）助手），點它的分頁。在終端機執行安裝指令，完成登入流程，再確認登入。版本號碼只能確認安裝，不能證明已登入。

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
