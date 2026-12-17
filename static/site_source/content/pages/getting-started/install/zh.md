---
title: 安裝 Oysterun
description: 完整說明如何安裝 Oysterun、設定電腦、連接手機，並完成第一個工作對話與 Mail 報告。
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
product_version: 1.6.0-beta.42
updated: 2026-12-17
---

這份指南帶你從新安裝的 Oysterun 走到第一個實用結果：第一段對話和第一份 Mail 報告。

| 名詞 | 意思 |
|---|---|
| **Host** | 你自己電腦或伺服器上執行的 Oysterun 服務 |
| **Session** | Agent 在某個專案資料夾裡工作的對話 |
| **Agent** | 會在你電腦上讀檔、改檔、執行指令的 AI（人工智慧）助手，在某個專案資料夾裡替你工作 |
| **Provider** | 執行 Agent 的工具，例如 Codex、Claude Code、Grok、Antigravity 或 OpenCode |
| **Oysterun Mail** | 接收 Agent 報告的產品內信箱 |

你需要一台 Mac 或 Ubuntu（一種 Linux 系統）電腦、一個瀏覽器和一台安裝 Oysterun App（手機應用程式）的 iPhone。開始時只要安裝一個 Provider。

## 確認系統需求 {#requirements}

執行 Oysterun Host 的電腦需要：

| 項目 | 需要 | 檢查方式 |
|---|---|---|
| 系統 | macOS，或 Ubuntu 22.04 以上版本 | `sw_vers -productVersion` / `lsb_release -ds` |
| 處理器 | 1 個處理器核心（畫面或規格可能寫作 vCPU） | `getconf _NPROCESSORS_ONLN` |
| 記憶體 | 2 GB 記憶體，或 1 GB 記憶體加上至少 2 GiB 交換空間（swap，也就是硬碟上暫時當記憶體用的空間） | Ubuntu 用 `free -h` |
| 磁碟 | 10 GB 磁碟空間，更新時至少保留 2 GiB 可用空間 | `df -h .` |
| 網路 | 安裝、登入和使用 Managed connectivity（不用固定 IP，也能從外面連到你的 Host 的連線技術）時要能連網 | 開啟 `https://oysterun.com` |

GB 和 GiB 都是容量單位。Node.js 是 Oysterun 執行時需要的工具，npm 是用來安裝 Oysterun 的工具；用 `node -v && npm -v` 檢查。安裝程式會處理 Node.js 22。

<details>
<summary>更多說明</summary>

Homebrew 是 Mac 上安裝軟體的工具；用 `brew --version` 檢查。如果 Node.js 22 和 Homebrew 都沒有，安裝程式會引導你安裝 Node.js。

</details>

### 新增 Linux 交換空間（swap，記憶體不足時才需要） {#add-linux-swap}

如果 Linux Host 只有 1 GB 記憶體，就需要至少 2 GiB 交換空間（swap）。它是硬碟上暫時當記憶體用的空間。若你不熟悉終端機管理指令，請交給管理這台電腦的人。建立交換空間需要管理員權限，因此 Oysterun 不會自動建立。

1. 先檢查目前狀態：

```bash
free -h
swapon --show
```

2. 檢查交換空間檔案。`/swapfile` 是提供交換空間的檔案；`/etc/fstab` 是記錄開機時要啟用哪些磁碟和交換空間的設定檔。如果 `/swapfile` 已存在，但沒有列在 `swapon --show`，請停止並檢查這兩處，不要覆寫它。
3. 如果檔案不存在，管理員可以執行：

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
grep -qF '/swapfile none swap sw 0 0' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
free -h
swapon --show
```

成功時，`swapon --show` 會列出約 2G 的 `/swapfile`，而 `free -h` 的 **Swap** 列約為 2.0Gi。

若指令失敗或結果不同，請停止，不要重跑或覆寫既有交換空間檔案；請電腦管理員或 Ubuntu 支援人員檢查 `/swapfile` 和 `/etc/fstab`。

## 安裝 Oysterun {#install-oysterun-host}

1. 用你登入這台 Mac 或 Ubuntu 電腦時使用的帳號（不是 Oysterun 帳號）打開終端機；之後也用這個帳號執行 Host 和 Provider。不要使用 `sudo npm install -g oysterun`。
2. 執行安裝程式：

```bash
curl -fsSL https://oysterun.com/install.sh | bash
```

安裝程式會選擇目前的 Oysterun 版本，將 Oysterun 終端機指令安裝在 npm 為這個帳號準備的安裝資料夾；如果還沒有設定，它會開啟 Host Setup 引導流程。

成功時套件會完成準備並開啟 Setup（設定引導流程）。

<details>
<summary>更多說明</summary>

安裝程式會先顯示選定的版本與已準備好的套件，接著開始 Setup：

```terminal
  ✓ Oysterun release selected: [current version] ([release channel])
  ✓ Package prepared: [current version]; running Host qualification follows onboarding.
```

- **Oysterun release selected: … (release channel)**：已選好要安裝的版本和發布管道。
- **Package prepared … running Host qualification follows onboarding**：套件已準備完成；接下來會在設定流程中檢查 Host。

| 問題 | 怎麼做 |
|---|---|
| 安裝失敗 | 檢查能否下載、目前使用者是否可寫入畫面顯示的 npm 安裝資料夾，以及作業系統是否受支援 |
| 安裝成功但 Setup 沒有開啟 | 用同一個使用者執行 `oysterun setup` |

</details>

## 完成 Host Setup {#host-setup}

Setup 不需要先安裝 Provider。Setup 會在終端機逐題詢問，請在終端機回答。如果有 AI 程式助手在幫你安裝，答案請自己輸入，特別是不會顯示的密碼。終端機會標出七個步驟，文字如下：

1. **Host name** — **Name this Host** 預設為 `oysterun-<電腦名稱>`。建議直接按 Enter 接受；也可以輸入另一個容易辨識的名稱。
2. **Project folders** — **Default Browse Root**（Oysterun 可以瀏覽的最上層資料夾，你的專案資料夾都放在它底下）預設為 `~/OysterunAgents`。建議直接按 Enter 接受，並把專案資料夾放在裡面。
3. **Host password** — 在 **Create Host password** 輸入瀏覽器和 App 使用的密碼，再在 **Confirm Host password** 輸入一次。輸入時畫面不會顯示。
4. **Managed connectivity** — 這是不用固定 IP，也能從外面連到你的 Host 的連線技術。Setup 會註冊 Host，並分配 **Managed Endpoint**（Oysterun 分配給你的 Host 的專屬網址，在外面也能用它連回 Host）。
5. **Help improve Oysterun?** — 回答 **Enable daily telemetry?**。這項選用設定會在每個本地日結束後，直接送出一份匿名每日使用摘要至 Oysterun Cloud（不使用第三方分析服務），並以不關聯帳號與 Email 的本機隨機統計碼區分安裝。只包含功能使用次數與環境版本，不包含對話內容、檔案、路徑、終端機輸出、專案名稱或密碼；之後隨時可在 **Host Preferences**（Host 的設定頁）更改，關閉時會清除尚未送出的本機計數。
6. **Phone app** — 準備配對 App 時，回答 **Show phone app download link and QR code?**。QR code 是手機相機可以掃描的方形圖案。如果回答 `y`，Setup 會顯示 App 下載連結，並停在 **Press Enter after installing the phone app to continue to login QR...**；安裝 App 後按 Enter。
7. **Start Host** — Setup 會安裝並啟動 Host 服務。Ubuntu 還會顯示伺服器重開後，Host 是否會自動啟動。

看到 **Oysterun is ready**，而且能開啟顯示的 Managed Endpoint，才算成功。只安裝終端機指令不算成功。

Host 網址和 Host 密碼都要保密。登入 QR code（二維碼）可能包含暫時登入資訊，因此絕對不要把仍有效的 QR code 發佈到文件或聊天中，也不要保存它。

Ubuntu 只會顯示一種 **Start at boot**（伺服器重開後自動啟動）結果；macOS 不會顯示這段結果：

| Start at boot | 怎麼做 |
|---|---|
| **enabled**（已開啟） | 不用再操作 |
| **not enabled yet**（尚未開啟） | 貼上畫面顯示的 `sudo loginctl enable-linger [你的 Ubuntu 帳號]`，再按 Enter。若系統要求密碼，輸入你登入這台 Ubuntu 電腦使用的密碼；輸入時畫面不會顯示。接著執行 `loginctl show-user [你的 Ubuntu 帳號] -p Linger`；看到 `Linger=yes` 就成功了。 |
| **not set up**（尚未設定） | 執行 `oysterun setup` 再跑一次 Setup，或使用 `--reinstall` 重新執行安裝程式，再依新的結果處理 |
| **this system does not support it (no systemd)**（這個系統不支援） | 每次伺服器重開後，執行 `oysterun service:start` |

如果看不到 **Oysterun is ready**，記下最後一個錯誤，再執行 `oysterun setup` 完成未成功的步驟。下載、權限或作業系統問題請回到安裝段落逐項檢查；其他錯誤可到 [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues) 回報，附上錯誤文字和系統版本，但絕對不要附密碼或 token（登入憑證）。

<details>
<summary>更多說明：Setup 會顯示什麼</summary>

方括號裡的值來自你的電腦或選擇：

```terminal
[1/7] Host name
? Name this Host [oysterun-<computer name>]:

[2/7] Project folders
Default Browse Root [~/OysterunAgents]:

[3/7] Host password
? Create Host password:
? Confirm Host password:

[4/7] Managed connectivity
  Registering with backend at https://api.oysterun.com...
  Allocating Oysterun Managed Endpoint...

[5/7] Help improve Oysterun?
? Enable daily telemetry? (Y/n)

  ✓ Cloud registration complete
  Oysterun Managed Endpoint: [your Host URL]

[6/7] Phone app
? Show phone app download link and QR code? (y/N)
? Press Enter after installing the phone app to continue to login QR...

[7/7] Start Host
  Installing LaunchAgent and starting Oysterun Host ([Host name])...
  ✓ Oysterun Host is running at [local Host URL]

Oysterun is ready.
Config: [Host config path]
Host URL: [Managed Host URL]
Host configuration, Cloud identity, service health, and endpoint were verified.

[Ubuntu 接著只會顯示以下其中一種結果：]
Start at boot: enabled. The Host starts by itself after this server restarts.

Start at boot: not enabled yet. Run this once, then the Host starts by itself after a restart:
  sudo loginctl enable-linger [你的 Ubuntu 帳號]

Start at boot: not set up. Run Setup again (or the installer with --reinstall) to set it up.

Start at boot: this system does not support it (no systemd). After a restart, run: oysterun service:start
```

| 英文輸出 | 意思 |
|---|---|
| **Registering with backend** | 正在向 Oysterun 的後端服務登記這台 Host |
| **Cloud registration complete** | 雲端登記已完成 |
| **Installing LaunchAgent and starting Oysterun Host** | 正在安裝 Mac 的背景啟動項目並啟動 Host |
| **Oysterun Host is running** 和 **Oysterun is ready** | Host 已啟動並可使用 |
| **Config: …** | 後面是 Host 設定檔的位置 |
| **Host URL: …** | 後面是從外面連到這台 Host 的網址 |
| **Host configuration, Cloud identity, service health, and endpoint were verified** | 設定、雲端身分、程式狀態和外部網址都已通過檢查 |

在引導流程中，Setup 會顯示 Host 網址。

</details>

## 登入並配對手機 App {#browser-and-phone}

1. 用一般瀏覽器開啟 Host 網址，以 Host 密碼登入。
2. 電腦版在左邊欄 **OYSTERUN** 選 **Host Preferences**；手機版先按左上角 **>|** 開關打開側邊選單，再選 **Host Preferences**。
3. 在 **Host Identity And Browse Root**（Host 識別資訊和瀏覽根目錄）下比較 **Host Display Name**（Host 顯示名稱）和 Setup 時輸入的名稱。

還沒有任何 Session 時，這個畫面會顯示 **No sessions yet**。建立第一個 Session 後，登入會直接打開上次的對話。電腦版從側邊欄的 **Running Sessions** 找到所有 Session；手機版先按左上角 **>|** 打開同一個側邊選單。

![還沒有任何 Session 時顯示的畫面](media/sessions-ready.webp "還沒有任何 Session 時，No sessions yet 表示瀏覽器已透過 Managed Endpoint 進入新的 Host。Managed WebRTC 是連線狀態名稱；看到它表示已連線，不需要另外設定。OYSTERUN 功能磚裡有 New Session、Mail 和 Host Preferences。")

配對手機：

1. 安裝 [Oysterun iOS App](https://apps.apple.com/tw/app/oysterun/id6762069229)。
2. 掃描 Setup **Phone app** 步驟顯示的新登入 QR code（手機相機可以掃描的方形圖案）。
3. 之後要重新產生時，從 **OYSTERUN** 功能磚（手機版是側邊選單）打開 **Host Preferences** → **Connection**（連線設定）→ **Login QR code**（登入二維碼），再選擇 **Generate Login QR**（產生登入二維碼）。每個登入 QR code 會在 15 分鐘後失效；請等手機準備掃描時再產生。

![在 Host Preferences 產生的登入 QR code](media/login-qr.webp "登入 QR code 會在 15 分鐘後失效。絕對不要把仍有效的登入 QR code 分享給任何人。")

![iPhone 模擬器上的 Oysterun App 登入畫面](media/app-sign-in.webp "App 可以輸入 Host 網址與密碼，也可以按 Scan QR code 開啟相機掃描畫面。"){.small}

App 也可以使用相同的 Host 網址和 Host 密碼。瀏覽器和手機是使用同一台 Host 和相同 Sessions 的兩種方式；配對手機不會建立另一台 Host。

<details>
<summary>更多說明</summary>

| 問題 | 怎麼做 |
|---|---|
| 顯示不同的 Host 名稱或網址 | 關閉頁面，再從 Setup 成功輸出複製正確的 Managed Endpoint |
| 仍出現安全性警告 | 不要輸入密碼；到 [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues) 回報警告文字和系統版本，但不要附密碼、QR code 或 token |
| 密碼被拒絕 | 回到登入畫面，重新輸入 Setup 設定的 Host 密碼 |
| 網址無法開啟 | 重新複製 Setup 成功輸出裡的 Managed Endpoint 並檢查網路；仍無法開啟時，執行 `oysterun setup` 並完成失敗的 Host 步驟 |

</details>

## 安裝並登入一個 Provider {#choose-provider}

Provider 會在每個 Session 中執行 Agent。Oysterun 平等支援五種選擇；只要安裝其中一種就能繼續。請用執行 Host 的同一個作業系統帳號安裝。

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

2. 登入。瀏覽器會打開。依照 [Google 登入流程](https://antigravity.google/docs/install?tab=cli)，個人 Google 帳號選 Google OAuth，組織帳號則選組織使用的 Google Cloud 方式。完成瀏覽器流程後回到終端機：

```bash
agy
```

Antigravity 直接打開主畫面，標題列顯示帳號電子郵件而不是要求登入，就表示已登入。Oysterun 沒有規定 Antigravity 的最低版本。

### [OpenCode](https://opencode.ai/docs/) {#install-opencode}

1. 使用 OpenCode 官方安裝程式：

```bash
curl -fsSL https://opencode.ai/v2/install | bash
```

2. 安裝完先執行 `exec $SHELL`（或開一個新的終端機視窗），再登入。
3. 在終端機登入，並依照[OpenCode 官方登入說明](https://opencode.ai/docs/cli/providers)選擇模型服務（例如 OpenAI 或 Anthropic）和登入方式。若使用 OAuth（由瀏覽器授權的登入方式），完成瀏覽器或授權碼流程後回到終端機：

```bash
opencode auth login
```

4. 確認清單裡出現剛才登入的模型服務：

```bash
opencode auth list
```

Oysterun 沒有規定 OpenCode 的最低版本。

如果第一個 Oysterun Session（工作對話）顯示 **Login required**，請回到這一節，重新登入該工具。

**確認 Oysterun 找到 Provider：**

1. 從電腦版側邊欄的 **OYSTERUN** 功能磚選 **New Session** 開啟 **Session Setup**。手機版先按左上角 **>|** 開關打開側邊選單。Mac 也可按 **⌘⇧P** 打開指令選單，再選 **Open New Session**。
2. 選擇該 Provider，再按 **Refresh provider models**（重新尋找 Provider 和模型）。

Model（模型）是 Provider 用來回答和工作的 AI 版本。Host 已在執行時，這個按鈕會尋找剛安裝的 Provider 執行程式和模型；如果不按，要等到下一次 Host 啟動才會自動找到。

| 畫面顯示 | 意思 |
|---|---|
| **Installed: version … (found automatically)** | 已找到可用版本，可以繼續 |
| **Not installed** | 尚未找到；先依上方步驟安裝並登入，再按 **Refresh provider models** |
| **Update required: …** | 版本太舊；依該 Provider 的官方連結更新，再按 **Refresh provider models** |

## 建立第一個 Session {#first-session}

從電腦版側邊欄的 **OYSTERUN** 選 **New Session**。手機版先以 **>|** 打開側邊選單。這會開啟 **Session Setup**：

1. 選擇剛才登入的 Provider。
2. 選擇可用的 **Model**，以及 **Reasoning Effort**（Agent 用多少時間與運算量思考）。
3. 為 Agent 和 Session 取容易辨識的名稱。
4. 選擇要交給 Agent 的確切專案資料夾。
5. 保持勾選 **Install/Overwrite Oysterun Skills**（安裝或更新 Oysterun 說明檔）。它只會安裝或更新給 Agent 使用的 Oysterun 指令說明檔，不會覆寫專案檔案。
6. 選擇 **Start Session**。

成功時會開啟新的對話，並在側邊欄的 **Running Sessions** 列出它。

![Session Setup 裡已勾選 Oysterun Skills](media/session-skills.webp "第一個 Session 要保持勾選 Install/Overwrite Oysterun Skills。")

<details>
<summary>更多說明：無法啟動時</summary>

| 畫面顯示 | 怎麼做 |
|---|---|
| **Not installed** | 先安裝並登入 |
| **Update required** | 先更新 |
| 沒有 Model | 按 **Refresh provider models** |
| 資料夾錯誤 | 選擇 Default Browse Root 裡的專案 |
| 其他啟動錯誤 | 到 [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues) 回報錯誤文字和系統版本，但不要附密碼或 token |

如果現有 Session 缺少產品 Skills，請開啟該 Session，macOS 按 **⌘⇧P**，Windows 或 Linux 按 **Ctrl+Shift+P**，再選擇 **Open Session Profile**。在 **Oysterun Skills** 選擇 **Install/Update Oysterun Skills**，再請 Agent 使用 Mail。

</details>

先傳送一個範圍小、唯讀的要求：

```prompt
只讀取這個專案，不要變更檔案。告訴我專案資料夾名稱，並用三個重點摘要內容。
```

![準備傳送的第一個唯讀要求](media/first-prompt.webp "範圍明確的第一個要求，請 Agent 讀取但不要變更檔案。")

等待最後回覆：

| 畫面顯示 | 意思 |
|---|---|
| **Connected**（已連線） | 只表示瀏覽器或 App 已連到 Host |
| **Typing**（正在輸入）或 **Working**（正在處理） | Agent 還沒完成 |
| 完整回覆出現在對話最下方，而且 Typing／Working 消失 | 工作完成 |

![Codex 還在輸入時的第一個 Session](media/session-working.webp "Typing 或 Working 都表示還在處理，不是最後答案。")

之後要回到這個對話：

1. 電腦版從側邊欄的 **Running Sessions**（正在執行的對話）開啟同一個 Session；手機版先按左上角 **>|** 打開側邊選單。
2. 若 Session 已停止，展開 **Stopped**，在該列點 **•••** 再選 **Resume Chat**（繼續對話）。

確認 Session 名稱、Agent、專案資料夾和剛才的回覆都相同。要繼續同一份工作時，請打開這個 Session，不要重複建立一個新的。

## 收到第一份 Mail 報告 {#first-mail-report}

1. 在該 Session 送出：

```prompt
/oysterun_mail_skill 請用剛才的專案摘要建立一份簡短的網頁格式（HTML）報告。使用清楚的標題和一句話摘要，不要包含私人資料，並傳送到我的 Oysterun Mail。
```

開頭的 /oysterun_… 會讓 Agent 使用對應的 Oysterun 技能。

2. 等 Agent 確認報告已送出。
3. 到 **OYSTERUN** 的 **Mail**（產品內信箱）看結果：新報告在 **Inbox**（收件匣）最上方。手機版先按左上角 **>|** 開關打開側邊選單；桌面版在左邊欄。

![有旁白的示範影片：收到第一份 Mail 報告](media/mail-report-zh-narrated.mp4 "有旁白的示範影片：收到第一份 Mail 報告")

Oysterun Mail 不是寄到外部的電子郵件。

![Oysterun Mail Inbox 裡的第一份報告](media/mail-inbox.webp "Mail 功能磚會打開 Inbox，顯示新報告的標題和一句話摘要。")

![已開啟的 Getting Started Demo 報告](media/mail-report.webp "開啟 Mail 項目即可閱讀完整的網頁格式報告。")

<details>
<summary>更多說明</summary>

| 問題 | 怎麼做 |
|---|---|
| Agent 尚未確認送出 | 先等它完成 |
| 已確認但看不到 | 再選一次 **Mail** 功能磚 |
| Agent 回報缺少 Skills | macOS 按 **⌘⇧P**，Windows 或 Linux 按 **Ctrl+Shift+P**，選 **Open Session Profile**（開啟 Session 設定頁）安裝或更新 Oysterun Skills，再重新要求傳送 |

</details>

## 接下來讀什麼 {#what-to-read-next}

前往[使用指南](/guides/zh/index.html)，閱讀各項工作和功能的說明。

## 解除安裝 Oysterun {#uninstall-oysterun}

請用你登入這台 Mac 或 Ubuntu 電腦時使用的帳號（不是 Oysterun 帳號），在終端機：

1. 先預覽確切的移除計畫：

```bash
oysterun uninstall --dry-run --confirm DELETE
```

2. 讀取 `--dry-run` 顯示的預覽內容。它必須是你準備移除的 Host 服務、設定和為這個使用者安裝的 Oysterun 終端機指令；只要有一項不符就停止。
3. 移除選定的 Host 服務、設定和同一份全域 Oysterun 終端機指令：

```bash
oysterun uninstall --confirm DELETE
```

Default Browse Root、Agent 資料夾、專案、Node.js、npm 和不相關的全域套件都會保留。如果要移除 Host 服務但保留 Oysterun 設定和終端機指令，請改用 `oysterun uninstall --keep-config`；不要和 `--confirm DELETE` 一起使用。

| 結果 | 意思 |
|---|---|
| **Complete uninstall succeeded: service removed, configuration removed, CLI removed; user data preserved.** | Host 程式、設定和 Oysterun 終端機指令已移除，使用者資料保留 |
| 移除前檢查錯誤 | Oysterun 無法確認要移除的檔案或權限 |
| **Complete uninstall failed at …** | 在標出的步驟失敗，移除尚未完成；保留完整輸出，依標出的步驟修正 |

<details>
<summary>更多說明</summary>

無法判斷時到 [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues) 回報，但不要附密碼或 token。

</details>
