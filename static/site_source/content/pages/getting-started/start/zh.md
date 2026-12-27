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

在自己的電腦安裝 Oysterun，立即在本機打開（或綁定 Apple／Google 帳號啟用手機遠端連線），再開始第一個 **Session**（你和 AI 助手在專案資料夾裡的工作對話）。文中的 **Setup** 是初次設定引導，**Agent** 是會在指定資料夾替你工作的 AI 助手。請照順序做完以下步驟。

已經在用 Claude Code 或 Codex？把這段貼給它，讓它帶你完成安裝：

```prompt
請讀 https://oysterun.com/getting-started/install/zh/ ，一步一步幫我在這台電腦安裝並設定 Oysterun。
```

## 1. 安裝 Oysterun {#install-oysterun-host}

選擇桌面 App 或終端機安裝方式：

- **Mac App**（Apple Silicon，macOS 13 以上）可從[下載頁](/download/zh/)取得磁碟映像檔。開啟後，把 **Oysterun Host.app** 拖進「應用程式」並啟動，瀏覽器就會開啟設定頁。
- **終端機**（macOS 或 Ubuntu 22.04 以上，也可透過 SSH 遠端登入伺服器操作；在 Mac 可由 Spotlight 搜尋「終端機」開啟）請用執行 Oysterun 和 AI 工具的電腦帳號輸入下列指令。

```bash
curl -fsSL https://oysterun.com/install.sh | bash
```

安裝程式會自行下載並驗證專用的 Node.js 22 執行環境於 `~/.local/share/oysterun/runtime`（不會修改 `~/.npmrc`、全域 npm 套件安裝工具設定或你的終端機 `node`／`npm`）。過程會清楚回報進度；若選擇建立 `/usr/local/bin/oysterun` 會先說明為何需要 `sudo`（暫時取得系統管理員權限），略過或取消時會自動改用 `~/.local/bin/oysterun`，接著進入 Setup（初次設定引導）：

```terminal
  ✓ Oysterun release selected: [current version] ([release channel])
  ✓ Package verified: [current version]; continuing to Host setup.

[1/5] Host name
```

**你會看到**：桌面 App 會在瀏覽器打開 `/app/setup`，終端機安裝則會在同一個視窗開始 **Setup**。以下伺服器／Ubuntu 與非互動 SSH（遠端登入）設定段落，一般單機 Mac 使用者可直接略過；若在沒有互動終端機（TTY）的純 SSH 自動化腳本中安裝，請使用 `--setup-input-file <path>`（詳見[完整安裝指南](/getting-started/install/zh/index.html#host-setup)）。

## 2. 回答每一個 Setup 問題 {#host-setup}

新 Host（在你電腦或伺服器上執行的 Oysterun 服務）預設為 **Local only**，在本機使用不需要 Oysterun 帳號。透過新版設定流程啟用遠端連線時，請綁定已驗證的 Apple 或 Google 帳號。既有 Host 即使尚未綁定，仍可沿用原本已啟用的遠端連線。

設定時不必先安裝 AI 工具。在瀏覽器輸入 Host 名稱、**Default project browse root**（專案根目錄）和密碼，再確認密碼。確認 **Help improve Oysterun?** 的選項後按 **Save & Start Oysterun**。若只在本機使用，選 **Use on this computer (localhost)**。

**使用終端機時**，依序回答以下問題。

1. 看到 **Name this Host** 時，選一個在手機上容易認出的名稱。
2. **Default project folder**（預設專案資料夾）可沿用 `~/OysterunAgents` 或自行指定。設定完成時，**Default Browse Root** 會顯示你選的路徑。請優先把專案資料夾放在這個 **Project Root**（專案根目錄）的第一層：**Oysterun Website**（網站）與 **Scheduler**（排程工作）須使用 **Default Browse Root** 下第一層的專案資料夾（**Scheduler** 另外要求該資料夾內已有 `.oysterun` 目錄）；**Oysterun Skills** 的 **Update all** 則會掃描該根目錄下第一層資料夾以及其下的執行中與歷史 Session 資料夾（包含較深層的 Session 目錄），但只會更新已安裝、可辨識、未自行修改且過期的 Oysterun Skill 副本。
3. **Host password**（Host 密碼）請親自輸入兩次，供本機或直接連線時使用。這與 Apple 或 Google 帳號登入分開。
4. **Help improve Oysterun?**（協助改善 Oysterun）預設開啟每日使用統計。看到 **Enable daily telemetry?** 時可輸入 `n` 關閉，日後也可在 **Host Preferences**（Host 設定頁）更改。統計不含對話、檔案或密碼。

看到 **Local access is ready** 後，開啟 **Open Oysterun** 下方的網址（通常是 `http://localhost:8802/app/sessions`）。若透過 SSH 連到伺服器，先在**你的本機電腦**執行畫面上的轉發指令，例如 `ssh -L 8802:localhost:8802 user@server`。請換成實際帳號和伺服器位址，並保持連線。

接著看到 **Enable remote access on your phone now?** 時，按 Enter 略過配對，終端機就不會印出 QR code。輸入 `y` 可立即配對，也可日後執行 `oysterun bind`。用瀏覽器開啟綁定連結時，無須設定 SSH 轉發。安裝完成時會看到 **Oysterun is ready.**

Ubuntu 上 Setup 還會顯示 **Start at boot**（電腦重開後自動啟動）的結果；如果不是 **enabled**，請看[完整安裝指南的 Start at boot 說明](/getting-started/install/zh/index.html#host-setup)。

### 新增 Linux 交換空間（記憶體不足時才需要） {#add-linux-swap}

如果 Linux 電腦只有 1 GB 記憶體，先照[完整設定指南的「新增 Linux 交換空間」](/getting-started/install/zh/index.html#add-linux-swap)處理，再回到這裡。

## 3. 打開 Oysterun {#open-oysterun}

在本機或遠端瀏覽器開啟時，你的 Host 會直接驗證你的身分——可使用 **Sign in with Passkey**（通行金鑰）、**Approve with Phone App**（已於支援的 Oysterun App 版本完成註冊配對時可使用）或 **Host 密碼**登入，日後隨時可在 **Host Preferences → Authorized Devices** 管理或撤銷已授權的手機與 Passkey。若要用手機，請依下列步驟操作。

![Oysterun 瀏覽器登入畫面](media/browser-sign-in.webp "直接向 Host 進行 Passkey、Approve with Phone App（手機核准）或 Host 密碼登入。"){.small}

**用手機瀏覽器連線（iPhone 與 Android 皆適用）**

1. 在電腦登入 Oysterun 後，點左側 **OYSTERUN → Host Preferences**（主機設定；手機版先按左上角 **>|** 打開側邊選單），打開 **Account & Remote** 並選 **Sign in to Enable Remote** 完成帳號登入（若這台 Host 已綁定，改到 **Connection & QR** 開啟 **Remote Access**）。
2. 在 **Connection & QR** 等 **Remote Access** 顯示 **On (Ready)**（且 **Managed Tunnel Status** 顯示 **Ready**）。若手機連不上，請先回到電腦本機頁檢查這項狀態。
3. 在手機瀏覽器開啟 [My Hosts](/login/)（`https://oysterun.com/login/`），用同一個 Apple 或 Google 帳號登入並點選這台 Host。

Android App 目前僅供 Google Play 內部測試，請使用手機瀏覽器。iPhone 也可到 [App Store 查看 Oysterun](https://apps.apple.com/tw/app/oysterun/id6762069229)。請注意：舊版 App 雖已有 **Scan QR code** 按鈕，但該舊掃碼器僅支援 Host URL（主機網址）與 bootstrap token（一次性登入憑證），不支援新版帳號綁定配對碼。

**兩階段 QR 配對（僅限 App 歡迎頁明示「pair and enable Remote Access」的版本）**

1. 只有 App 歡迎頁明示 *「Scan the QR code on your computer to pair and enable Remote Access」* 的版本，才走以下兩階段掃碼；否則請直接使用上方「電腦登入＋手機瀏覽器」方式。
2. 在桌面設定頁選 **Use on Phone App (Remote Access)**（日後也可從 Mac 選單列選 **Enable Remote Access…**，或在電腦登入後點左側 **OYSTERUN → Host Preferences → Account & Remote → Enable Remote Access (Phone QR)**）。
3. **Download Oysterun App** 顯示的是第一張下載碼（只開啟下載頁），需要時可用手機相機掃描；回到電腦按 **I have the Oysterun App →**，才會顯示第二張一次性配對碼（10 分鐘內有效）。
4. 在 App 點 **Scan QR Code** 掃描第二張配對碼，用 Apple 或 Google 登入，在 **Pair this Host?**（首次配對）或 **Reconnect this Host?**（同帳號重新連線）核對 Host 名稱後按 **Bind & Connect**。若畫面顯示明確錯誤（例如登入過期、配對碼過期或網路失敗），請依提示重新登入、按 **Generate New QR Code** 換碼或檢查網路。

若舊掃碼器要求輸入 Host URL（主機網址）或 bootstrap token（一次性登入憑證），或仍無法確認配對，請勿反覆重掃，改按電腦上的 **Sign in on this computer instead**（或左側 **OYSTERUN → Host Preferences → Account & Remote → Sign in to Enable Remote**），再用手機瀏覽器登入 [My Hosts](/login/)。

![電腦端 Step 2A：Download Oysterun App 下載碼與 I have the Oysterun App 按鈕](media/setup-step2a-download-qr.png "電腦端 Step 2A：第一張碼只開啟 https://oysterun.com/download 下載頁；按下 I have the Oysterun App → 才會顯示第二張配對碼。")

![電腦端 Step 2B：10 分鐘一次性配對碼畫面（圖中 QR 碼已安全遮蔽為不可掃描範例）](media/setup-step2b-pairing-qr.png "電腦端 Step 2B：在 Oysterun App 內掃描這張 10 分鐘一次性配對碼（範例圖已遮蔽為不可掃描）。")

![支援 QR 配對與帳號登入的 Oysterun 歡迎頁](media/app-connect.webp "支援新流程的 App 版本會在 Scan QR Code 上方明示「pair and enable Remote Access」。"){.small}

**你會看到**：上方顯示 **Connected**。電腦版左邊欄有 **OYSTERUN** 功能磚和 **Running Sessions**（正在執行的對話）；手機版按左上角 **>|** 開關即可打開同一個側邊選單。

還沒有任何 Session（你和 AI 在某個專案資料夾裡的工作對話）時，畫面會顯示 **No sessions yet**（還沒有工作對話）、**Start from an existing project folder.**（從現有專案資料夾開始）、**New Session** 和 **Open Explorer**。如果還沒安裝並登入 AI 工具，請先完成第 4 步；工具就緒後，按畫面中間或左側 **OYSTERUN** 裡的 **New Session** 即可開始第 5 步。

![還沒有任何 Session 時顯示的畫面](media/sessions-ready.webp "還沒有任何 Session 時，畫面會顯示 No sessions yet 和 New Session 按鈕。"){.small}

建立第一個 Session 後，登入會直接打開上次的對話。所有 Session 都在側邊欄的 **Running Sessions**；手機版先按左上角 **>|** 打開側邊選單。

## 4. 安裝一個 Agent {#choose-provider}

選一個 Agent（會在你電腦上讀檔、改檔、執行指令的 AI（人工智慧）助手），點它的分頁。在終端機執行安裝指令，完成登入流程，再確認登入。版本號碼只能確認安裝，不能證明已登入。

> **安裝 Codex 或 Grok（`npm install -g`）前注意：** `npm` 是 Node.js 的套件安裝工具。Oysterun 使用獨立的私有 Node.js 22 執行環境，絕不會把 `node` 或 `npm` 放進你的終端機 `PATH`（終端機尋找指令的位置）或修改 `~/.npmrc`。如果終端機顯示 `npm: command not found`，請先自行安裝 Node.js 與 npm（例如透過 `nodejs.org`、`nvm` 或 Homebrew），或改選不需要 npm 的 **Claude Code**、**Antigravity** 或 **OpenCode**。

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

2. 登入。瀏覽器會打開。依照 [Google 登入指南](https://antigravity.google/docs/install?tab=cli)，個人 Google 帳號選 Google OAuth（由瀏覽器授權的 Google 登入），組織帳號則選組織使用的 Google Cloud 方式。完成瀏覽器流程後回到終端機：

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
2. 在 **Start Folder** 選擇先前設定的 **Default Browse Root**（預設為 `~/OysterunAgents`）裡的一個專案資料夾。如果裡面是空的，打開 **Start Folder**，按名稱為 **Add folder here** 的資料夾加號按鈕，在 **Folder Name** 輸入 `my-first-project`，按 **Create Folder**，點進剛建立的 `my-first-project` 資料夾，再按上方路徑旁的三角形 **Use this folder** 按鈕確認選用。

![在資料夾選擇器建立 my-first-project](media/session-folder-neutral.webp "在資料夾選擇器裡建立並進入 my-first-project，再按路徑旁的三角形 Use this folder 確認選為 Start Folder。"){.small}

截圖裡的資料夾路徑可能和你電腦上的路徑不同。

3. 檢查必填且不可重複的 **Session Name**——確認已帶入的名稱、自行修改，或選完資料夾後按 **Generate name** 自動產生。
4. 在 **Agent Runtime** 選擇第 4 步已安裝並登入的 Agent：**Codex**、**Claude**、**Grok**、**Antigravity** 或 **OpenCode**，並確認已選好 **Model**（模型）。如果沒有出現模型，按 **Model** 下方的 **↻** 按鈕（**Refresh provider models**）。

![在 Session Setup 選擇 Codex，並看到重新整理模型的控制](media/session-provider-neutral.webp "你的畫面會顯示你自己電腦上的安裝位置；截圖裡的路徑和括號中的文字可能和你看到的略有不同，照同樣的欄位名稱操作即可。"){.small}

5. 按 **Start Session**。如果 **Start Session** 呈現灰色無法點擊，請先檢查這三欄：**Start Folder** 已按三角形 **Use this folder** 確認、**Session Name** 已填寫且不重複、已選取有可用 **Model** 的已安裝且已登入 **Agent Runtime**。
6. 送出這個要求：

```prompt
請告訴我這個資料夾裡有什麼。
```

![第一個要求送出後，回覆正在抵達](media/session-reply-arriving.webp "看到 Typing 或 Working，表示回覆正在處理中；截圖使用 Codex 示範。"){.small}

**你會看到**：新對話打開，底部出現回覆。**Typing** 或 **Working** 表示還在回答。

卡住了？請看[完整設定指南 →](/getting-started/install/zh/index.html)

## 接下來看什麼 {#what-to-read-next}

[完整設定指南](/getting-started/install/zh/index.html)會說明每個選項、疑難排解、移除方式，以及如何收到第一份 Mail 報告。

Agent 也能排程工作、寄 Mail 報告、發布網站：請看[Agent 在 Oysterun 能做什麼](/zh/index.html#agent-skills)。
