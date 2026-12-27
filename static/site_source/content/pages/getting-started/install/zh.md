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

這份指南帶你從新安裝的 Oysterun 走到第一個實用結果：第一段對話和第一份 Mail 報告。

| 名詞 | 意思 |
|---|---|
| **Host** | 你自己電腦或伺服器上執行的 Oysterun 服務 |
| **Session** | Agent 在某個專案資料夾裡工作的對話 |
| **Agent** | 會在你電腦上讀檔、改檔、執行指令的 AI（人工智慧）助手，在某個專案資料夾裡替你工作 |
| **Provider** | 執行 Agent 的工具，例如 Codex、Claude Code、Grok、Antigravity 或 OpenCode |
| **Oysterun Mail** | 接收 Agent 報告的產品內信箱 |

準備一台 Mac 或 Ubuntu 電腦和瀏覽器即可，手機可選用。第一次對話只需要一個 Provider。

## 確認系統需求 {#requirements}

執行 Oysterun Host 的電腦需要：

| 項目 | 需要 | 檢查方式 |
|---|---|---|
| 系統 | macOS，或 Ubuntu 22.04 以上版本 | `sw_vers -productVersion` / `lsb_release -ds` |
| 處理器 | 1 個處理器核心（畫面或規格可能寫作 vCPU） | `getconf _NPROCESSORS_ONLN` |
| 記憶體 | 2 GB 記憶體，或 1 GB 記憶體加上至少 2 GiB 交換空間（swap，也就是硬碟上暫時當記憶體用的空間） | Ubuntu 用 `free -h` |
| 磁碟 | 10 GB 磁碟空間，更新時至少保留 2 GiB 可用空間 | `df -h .` |
| 網路 | 安裝、登入和使用 Managed connectivity（不用固定 IP，也能從外面連到你的 Host 的連線技術）時要能連網 | 開啟 `https://oysterun.com` |

GB 和 GiB 都是容量單位。Mac App 內含專用執行環境。終端機安裝程式會下載並驗證 Oysterun 專用的 Node.js 22，放在 `~/.local/share/oysterun/runtime`。兩種方式都不會修改 `~/.npmrc`，也不會把 `node` 或 `npm`（Node.js 套件安裝工具）加入終端機的 `PATH`（終端機尋找指令的位置）。

<details>
<summary>更多說明</summary>

因為 Oysterun 將私有 Node.js 22 執行環境完全隔離，你的終端機 `node` 與 `npm` 不會被改動。如果之後要安裝需要 npm 的 Provider（**Codex** 或 **Grok**），請先在終端機自行安裝 Node.js 與 npm（或改選不需要 npm 的 **Claude Code**、**Antigravity** 或 **OpenCode**）。

</details>

### 新增 Linux 交換空間（swap，僅限低記憶體 Linux 伺服器，一般 Mac 使用者可略過） {#add-linux-swap}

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

- **Mac App**（Apple Silicon，macOS 13 以上）可從[下載頁](/download/zh/)取得磁碟映像檔。開啟後，把 **Oysterun Host.app** 拖進「應用程式」並啟動，瀏覽器就會開啟設定頁。
- **終端機**（macOS 或 Ubuntu 22.04 以上，也可透過 SSH 遠端登入伺服器操作；在 Mac 可由 Spotlight 搜尋「終端機」開啟）請用執行 Oysterun 和 AI 工具的電腦帳號輸入下列指令。

```bash
curl -fsSL https://oysterun.com/install.sh | bash
```

終端機安裝程式會在 `~/.local/bin` 建立 `oysterun` 指令。你可以略過在 `/usr/local/bin` 建立啟動指令的選項。在 Apple Silicon Mac（macOS 13 以上）上，**Oysterun Host.app** 與 macOS 終端機安裝程式共用同一份帳號獨立 Host Core（`~/Library/Application Support/Oysterun/Core/`），因此選單列與 `oysterun` 指令可操作同一台 Host。

在 Mac 選單列中，**Quit Oysterun App（`⌘Q`）** 只會關閉選單列介面，獨立 Host 會繼續在背景運作；**Stop Oysterun Host** 則會安全停止 Host。macOS 的開機自啟動可在 **Host Preferences → Host Management → Connection & QR → Start Oysterun Host when I log in to this Mac** 切換（全新安裝預設開啟，既有安裝會保留原本偏好）。

成功時套件會完成準備並開啟 Setup（設定引導流程）。

<details>
<summary>更多說明</summary>

安裝程式會先顯示選定的版本與已準備好的套件，接著開始 Setup：

```terminal
  ✓ Oysterun release selected: [current version] ([release channel])
  ✓ Package verified: [current version]; continuing to Host setup.
```

- **Oysterun release selected: … (release channel)**：已選好要安裝的版本和發布管道。
- **Package verified** 表示下載的套件已通過驗證。接著完成設定，才能開始使用 Host。

| 問題 | 怎麼做 |
|---|---|
| **Mac App** 未開啟設定頁或出現錯誤 | 查看 Mac 上方選單列的 Oysterun 圖示狀態，選開啟本機頁（或重開 `http://localhost:8802/app/sessions`）；無法排解時帶系統版本至 [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues) 回報 |
| **終端機**安裝失敗 | 檢查能否下載、目前使用者是否可寫入 `~/.local/share/oysterun`，以及系統是否為 macOS 或 Ubuntu 22.04 以上 |
| **終端機**非互動式 SSH／沒有 TTY（伺服器專用，一般 Mac 可略過） | 改用 `ssh -t` 進行互動設定，或傳入 `--setup-input-file <path>`（見下方範例） |
| **終端機**安裝成功但 Setup 沒有開啟 | 用同一個使用者執行 `oysterun setup` |

</details>

## 完成 Host Setup {#host-setup}

新 Host（在你電腦或伺服器上執行的 Oysterun 服務）預設為 **Local only**，在本機使用不需要 Oysterun 帳號。透過新版設定流程啟用遠端連線時，請綁定已驗證的 Apple 或 Google 帳號。既有 Host 即使尚未綁定，仍可沿用原本已啟用的遠端連線。

設定時不必先安裝 AI 工具。在瀏覽器輸入 Host 名稱、**Default project browse root**（專案根目錄）和密碼，再確認密碼。確認 **Help improve Oysterun?** 的選項後按 **Save & Start Oysterun**。若只在本機使用，選 **Use on this computer (localhost)**。

**使用終端機時**，依序回答以下問題。

1. 看到 **Name this Host** 時，選一個在手機上容易認出的名稱。
2. **Default project folder**（預設專案資料夾）可沿用 `~/OysterunAgents` 或自行指定。設定完成時，**Default Browse Root** 會顯示你選的路徑。請優先把專案資料夾放在這個 **Project Root**（專案根目錄）的第一層：**Oysterun Website**（網站）與 **Scheduler**（排程工作）須使用 **Default Browse Root** 下第一層的專案資料夾（**Scheduler** 另外要求該資料夾內已有 `.oysterun` 目錄）；**Oysterun Skills** 的 **Update all** 則會掃描該根目錄下第一層資料夾以及其下的執行中與歷史 Session 資料夾（包含較深層的 Session 目錄），但只會更新已安裝、可辨識、未自行修改且過期的 Oysterun Skill 副本。
3. **Host password**（Host 密碼）請親自輸入兩次，供本機或直接連線時使用。這與 Apple 或 Google 帳號登入分開。
4. **Help improve Oysterun?**（協助改善 Oysterun）預設開啟每日使用統計。看到 **Enable daily telemetry?** 時可輸入 `n` 關閉，日後也可在 **Host Preferences**（Host 設定頁）更改。統計不含對話、檔案或密碼。

看到 **Local access is ready** 後，開啟 **Open Oysterun** 下方的網址（通常是 `http://localhost:8802/app/sessions`）。若透過 SSH 連到伺服器，先在**你的本機電腦**執行畫面上的轉發指令，例如 `ssh -L 8802:localhost:8802 user@server`。請換成實際帳號和伺服器位址，並保持連線。

接著看到 **Enable remote access on your phone now?** 時，按 Enter 略過配對，終端機就不會印出 QR code。輸入 `y` 可立即配對，也可日後執行 `oysterun bind`。用瀏覽器開啟綁定連結時，無須設定 SSH 轉發。安裝完成時會看到 **Oysterun is ready.**

若要免互動設定（伺服器自動化用，一般單機 Mac 使用者可略過），請以執行 Host 的使用者建立權限為 `600` 的私人檔案，使用不經符號連結的絕對路徑。與互動式設定不同，免互動設定不會自動建立不存在的 `default_browse_root`——該路徑必須是已存在的實際目錄（基於安全建議，請選用由執行者擁有的目錄）。以下 Bash 範例會先建立 `$HOME/OysterunAgents`（在 `set -eu` 下若建立失敗會立即停止，不會繼續執行）、在可信任終端機隱藏輸入密碼（不寫入命令列），並於結束時自動清除暫存檔。你也可以將 `browse_root` 改成另一個已存在的絕對目錄。全自動執行時，可用密碼管理工具提供相同的四個欄位。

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

若不傳送每日統計，請改為 `daily_telemetry_enabled=false`。若尚未安裝命令列工具，請將 `oysterun onboard` 那一行換成 `curl -fsSL https://oysterun.com/install.sh | bash -s -- --setup-input-file "$file"`。

Host 網址和 Host 密碼都要保密。QR code 可能包含暫時登入或綁定資訊，因此絕對不要把仍有效的 QR code 發佈到文件或聊天中，也不要保存它。

Ubuntu 只會顯示一種 **Start at boot**（伺服器重開後自動啟動，一般 Mac 使用者可略過）結果；macOS 不會顯示這段結果：

| Start at boot | 怎麼做 |
|---|---|
| **enabled**（已開啟） | 不用再操作 |
| **not enabled yet**（尚未開啟） | 貼上畫面顯示的 `sudo loginctl enable-linger [你的 Ubuntu 帳號]`（`sudo` 為暫時取得系統管理員權限），再按 Enter。若系統要求密碼，輸入你登入這台 Ubuntu 電腦使用的密碼；輸入時畫面不會顯示。接著執行 `loginctl show-user [你的 Ubuntu 帳號] -p Linger`；看到 `Linger=yes` 就成功了。 |
| **not set up**（尚未設定） | 執行 `oysterun setup` 再跑一次 Setup，或使用 `--reinstall` 重新執行安裝程式，再依新的結果處理 |
| **this system does not support it (no systemd)**（這個系統不支援） | 每次伺服器重開後，執行 `oysterun service:start` |

如果看不到 **Local access is ready**，記下最後一個錯誤，再執行 `oysterun setup` 完成未成功的步驟。下載、權限或作業系統問題請回到安裝段落逐項檢查；其他錯誤可到 [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues) 回報，附上錯誤文字和系統版本，但絕對不要附密碼或登入憑證。

<details>
<summary>更多說明：Setup 會顯示什麼</summary>

首次透過 SSH 互動設定時，若使用預設連接埠，會依序看到以下重點。中間部分輸出已省略。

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

隨時可執行 `oysterun service:status` 檢查目前的服務狀態、實際設定檔路徑與連線模式。

</details>

## 登入並配對手機 App {#browser-and-phone}

1. 在自己的電腦開啟設定時顯示的本機網址。若出現登入畫面，輸入 Host 密碼。透過 SSH（遠端登入伺服器）使用時，請保持轉發連線。
2. 先確認已進入 **Sessions** 畫面：還沒有任何 Session 時，畫面會顯示 **No sessions yet**（建立第一個 Session 後，登入會直接打開上次的對話；所有對話都列在左邊欄 **Running Sessions**，手機版按左上角 **>|** 打開側邊選單）。

![還沒有任何 Session 時顯示的畫面](media/sessions-ready.webp "還沒有任何 Session 時，No sessions yet 表示瀏覽器已連入新的 Host。OYSTERUN 功能磚裡有 New Session、Mail 和 Host Preferences（現行版本用量磚標示為 Usage，舊圖顯示 Token Usage）。")

3. 若要核對 Host 名稱，再點左邊欄 **OYSTERUN → Host Preferences**（手機版先按左上角 **>|**），在 **Host Identity & Folder**（Host 識別資訊與瀏覽根目錄）下比較 **Host Display Name** 與 Setup 時輸入的名稱。

**用手機瀏覽器連線（iPhone 與 Android 皆適用）**

1. 在電腦登入後，點左側 **OYSTERUN → Host Preferences → Account & Remote**，選 **Sign in to Enable Remote** 完成帳號登入（若這台 Host 已綁定，改到 **Connection & QR** 開啟 **Remote Access**）。
2. 在 **Connection & QR** 等 **Remote Access** 顯示 **On (Ready)**（且 **Managed Tunnel Status** 顯示 **Ready**）。
3. 在手機瀏覽器開啟 [My Hosts](/login/)（`https://oysterun.com/login/`），以同一個 Apple 或 Google 帳號登入並點選這台 Host。

Android App 目前僅供 Google Play 內部測試，請使用手機瀏覽器。iPhone 可到 [App Store 查看 Oysterun](https://apps.apple.com/tw/app/oysterun/id6762069229)。請注意：舊版 App 雖已有 **Scan QR code** 按鈕，但該舊掃碼器僅支援 Host URL（主機網址）與 bootstrap token（一次性登入憑證），不支援新版帳號綁定配對碼。

**兩階段 QR 配對（僅限 App 歡迎頁明示「pair and enable Remote Access」的版本）**

1. 先看手機上 Oysterun App 的歡迎頁：只有畫面明示 *「Scan the QR code on your computer to pair and enable Remote Access」* 的版本，才走以下兩階段掃碼；否則請直接使用上方「電腦登入＋手機瀏覽器」方式。
2. 在桌面設定頁選 **Use on Phone App (Remote Access)**（日後也可從 Mac 選單列選 **Enable Remote Access…**，或在電腦點左側 **OYSTERUN → Host Preferences → Account & Remote → Enable Remote Access (Phone QR)**）。
3. **Download Oysterun App** 顯示的是第一張下載碼（只開啟下載頁），需要時可用手機相機掃描；回到電腦按 **I have the Oysterun App →**，才會顯示第二張一次性配對碼（10 分鐘內有效）。
4. 在 App 點 **Scan QR Code** 掃描第二張配對碼，依提示用 Apple 或 Google 登入，在 **Pair this Host?**（首次配對）或 **Reconnect this Host?**（同帳號重新連線）核對 Host 名稱後按 **Bind & Connect**。若出現明確錯誤（例如登入過期、配對碼過期或網路失敗），請依提示重新登入、按 **Generate New QR Code** 換碼或檢查連線。

若舊掃碼器要求輸入 Host URL（主機網址）或 bootstrap token（一次性登入憑證），或仍無法確認配對，請勿反覆重掃，改點電腦上的 **Sign in on this computer instead**（或左側 **OYSTERUN → Host Preferences → Account & Remote → Sign in to Enable Remote**），再用手機瀏覽器登入 [My Hosts](/login/)。

在終端機執行 `oysterun bind` 時，若回答尚未安裝 App，會先看到下載碼。接著可用支援配對的 App 掃描一次性配對碼，或直接用任何瀏覽器開啟私人登入連結。若已過期或取消配對，請重新執行 `oysterun bind`。

Host 進入 **On (Ready)** 後，Mac 選單列會提供 **Copy Remote URL** 和 **Generate QR Code**。在瀏覽器開啟 Host 時，系統會由你的 Host 直接驗證身分——可使用 **Sign in with Passkey**（通行金鑰）、**Approve with Phone App**（已於支援的 Oysterun App 版本完成註冊配對時，可用手機掃碼核准）或 **Host 密碼**，不依賴雲端簽章金鑰。若要將另一支手機配對到已就緒的 Host（與首次帳號綁定分開），請到 **Host Preferences → Connection & QR → Pairing QR code → Generate Pairing QR** 產生配對碼（詳見[用手機重新連線](/guides/connect-phone-again/zh/index.html#generate-login-qr)），並隨時可在 **Host Preferences → Authorized Devices** 管理或撤銷已授權裝置與 Passkey。

![電腦端 Step 2A：Download Oysterun App 下載碼與 I have the Oysterun App 按鈕](media/setup-step2a-download-qr.png "電腦端 Step 2A：第一張碼只開啟 https://oysterun.com/download 下載頁；按下 I have the Oysterun App → 才會顯示第二張配對碼。")

![電腦端 Step 2B：10 分鐘一次性配對碼畫面（圖中 QR 碼已安全遮蔽為不可掃描範例）](media/setup-step2b-pairing-qr.png "電腦端 Step 2B：在 Oysterun App 內掃描這張 10 分鐘一次性配對碼（範例圖已遮蔽為不可掃描）；手機歡迎頁辨識圖詳見快速開始與手機登入指南。")

關閉 **Remote Access** 會保留帳號綁定。**Unbind Account** 只解除這台 Host 的綁定。**Delete account** 會解除所有 Host 的綁定，並取消自訂網址的 30 天保留。本機檔案、對話與 Host 密碼都會保留。

<details>
<summary>更多說明</summary>

| 問題 | 怎麼做 |
|---|---|
| 顯示不同的 Host 名稱或網址 | 關閉頁面，再從 `oysterun service:status` 或 **Host Preferences → Connection & QR** 複製正確網址 |
| 仍出現安全性警告 | 不要輸入密碼；到 [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues) 回報警告文字和系統版本，但不要附密碼、QR code 或登入憑證 |
| 密碼被拒絕 | 回到登入畫面，重新輸入 Setup 設定的 Host 密碼 |
| 畫面要求綁定帳號 | 在 **Account & Remote** 選畫面顯示的 **Sign in to Enable Remote** 或 **Bind this Host** |
| 網址無法開啟 | **Mac App：** 檢查 Mac 上方選單列的 Oysterun 圖示狀態並重開本機頁（`http://localhost:8802/app/sessions`）。**終端機安裝：** 先用 `oysterun service:status` 確認服務正在執行；Local only 模式請開啟 `http://localhost:8802/app/sessions`（或透過 `ssh -L 8802:localhost:8802 <user>@<server>`） |

</details>

## 安裝並登入一個 Provider {#choose-provider}

Provider 會在每個 Session 中執行 Agent。Oysterun 平等支援五種選擇；只要安裝其中一種就能繼續。請用執行 Host 的同一個作業系統帳號安裝。

> **安裝 npm 型 Provider（Codex、Grok）前置說明：** `npm` 是 Node.js 的套件安裝工具。Oysterun 將自身的 Node.js 22 執行環境保持私有隔離，絕不把 `node` 或 `npm` 放進終端機 `PATH`（終端機尋找指令的位置），也不修改 `~/.npmrc`。若終端機尚未安裝 `npm`，請先自行安裝 Node.js 與 npm（`nodejs.org`、`nvm` 或 Homebrew），或改選不需 npm 的 **Claude Code**、**Antigravity** 或 **OpenCode**。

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

2. 登入。瀏覽器會打開。依照 [Google 登入流程](https://antigravity.google/docs/install?tab=cli)，個人 Google 帳號選 Google OAuth（由瀏覽器授權的 Google 登入），組織帳號則選組織使用的 Google Cloud 方式。完成瀏覽器流程後回到終端機：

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
2. 選擇該 Provider，再按 **Model** 下方的 **↻** 圖示按鈕（**Refresh provider models**，重新尋找 Provider 與模型）。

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
3. 在 **Start Folder** 選擇要交給 Agent 的確切專案資料夾（若 **Default Browse Root** 裡面是空的，請按 **Add folder here** 建立子資料夾並點進資料夾，再按路徑旁的三角形 **Use this folder** 確認，步驟見[快速開始第 5 步](/getting-started/zh/index.html#first-session)）。
4. 確認或修改 **Session Name**（也可按 **Generate name** 自動命名）；畫面上沒有另外的 Agent 名稱欄位。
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
| 其他啟動錯誤 | 到 [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues) 回報錯誤文字和系統版本，但不要附密碼或登入憑證 |

如果現有 Session 缺少產品 Skills，請開啟該 Session，macOS 按 **⌘⇧P**，Windows 或 Linux 按 **Ctrl+Shift+P**，再選擇 **Open Session Profile**。在 **Oysterun Skills** 選擇 **Install/Update Oysterun Skills**，再請 Agent 使用 Mail。

</details>

先傳送一個範圍小、唯讀的要求：

```prompt
只讀取這個專案，不要變更檔案。告訴我專案資料夾名稱，並用三個重點摘要內容。
```

![準備傳送的第一個唯讀要求](media/first-prompt.webp "範圍明確的第一個要求，請 Agent 讀取但不要變更檔案（以下兩張為不同示範範例）。")

等待最後回覆：

| 畫面顯示 | 意思 |
|---|---|
| **Connected**（已連線） | 只表示瀏覽器或 App 已連到 Host |
| **Typing**（正在輸入）或 **Working**（正在處理） | Agent 還沒完成 |
| 完整回覆出現在對話最下方，而且 Typing／Working 消失 | 工作完成 |

![Codex 還在輸入時的第一個 Session](media/session-working.webp "Typing 或 Working 都表示還在處理，不是最後答案（此為 Codex 示範範例；現行版本側欄標示為 Usage）。")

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

![Oysterun Mail Inbox 裡的第一份報告](media/mail-inbox.webp "Mail 功能磚會打開 Inbox，顯示新報告的標題和一句話摘要（示意用收件匣範例；現行版本側欄用量磚標示為 Usage）。")

![已開啟的 Getting Started Demo 報告](media/mail-report.webp "開啟 Mail 項目即可閱讀完整的網頁格式報告（示意用報告範例）。")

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

請用原本安裝 Oysterun 的電腦帳號執行以下指令，以乾淨移除 Host 服務、設定與終端機指令（在 macOS 共用獨立 Core 環境中，未被引用的 Core 版本與共用啟動器只會在最後一台使用它的 Host 移除後清理，不影響同帳號其他 Host；若不再需要選單列圖示，請另行從「應用程式」移除 **Oysterun Host.app**）。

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

無法判斷時到 [Oysterun Issues](https://github.com/GoatWang/OysterunCore/issues) 回報，但不要附密碼或登入憑證。

</details>
