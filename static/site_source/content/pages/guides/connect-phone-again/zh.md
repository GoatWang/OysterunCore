---
title: iPhone / Android 登入（QR code）
description: 第一次配對手機，或用 App 和手機瀏覽器重新連上 Host。
section: guides
group: remote-access
order: 4
features: [phone-pairing, login-qr, running-sessions]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/setup/OysterunSetupSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostAccountSection.tsx
  - dev/client/web-chat/capacitor-bootstrap/index.html
  - host-service/cli-account-bind.mjs
  - host-service/host-login-bootstrap-tokens.mjs
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Account & Remote", heading: "generate-login-qr", order: 10 }
  - { screen: "Host Preferences", section: "Connection & QR", heading: "generate-login-qr", order: 10 }
  - { screen: "Sidebar", section: "Running Sessions", heading: "steps", order: 11 }
product_version: 1.6.0-beta.61
updated: 2026-12-25
---

讓電腦保持喚醒並持續執行 Oysterun，就能在手機接續同一個 Session（工作對話）。

想請 AI 助手帶你操作？把這段提示貼給 Codex 或 Claude Code：

```prompt
請讀 https://oysterun.com/guides/connect-phone-again/zh/index.html，一步一步帶我用手機登入並接續家裡的 Session。先確認專案或 Session，密碼與權杖由我在對應介面私下輸入。若你不能操作 Oysterun，告訴我該按哪個控制項並等我確認。最後核對文中的驗收結果。
```

## 首次配對或重新連線 {#generate-login-qr}

請先在家裡電腦[安裝 Oysterun](/getting-started/install/zh/index.html)、[安裝並登入一個 Provider（AI 工具）](/getting-started/install/zh/index.html#choose-provider)，並[開啟第一個 Session](/getting-started/install/zh/index.html#first-session)。

新設定的 Host（在你電腦上執行的 Oysterun 服務）預設為 **Local only**（僅限本機）。設定時要啟用遠端連線，須綁定已驗證的 Apple 或 Google 帳號。先前已啟用遠端連線的 Host，即使尚未綁定，仍可沿用原有連線。

**用 iPhone 或 Android 瀏覽器登入**

Android App 目前僅供 Google Play 內部測試，請用手機瀏覽器。iPhone 也可到 [App Store 查看 Oysterun](https://apps.apple.com/tw/app/oysterun/id6762069229)。請注意：舊版 App 雖已有 **Scan QR code** 按鈕，但該舊掃碼器僅支援 Host URL（主機網址）與 bootstrap token（一次性登入憑證），不支援新版帳號綁定配對碼。若你的 App 尚未支援下方配對畫面，請先用手機瀏覽器：

1. 新 Host 請在電腦登入 Oysterun 後，點左側 **OYSTERUN → Host Preferences**（主機設定；手機版先按左上角 **>|**），打開 **Account & Remote → Sign in to Enable Remote**。若已綁定，改到 **Connection & QR** 開啟 **Remote Access**。
2. 在 **Connection & QR** 等 **Remote Access** 顯示 **On (Ready)**（且 **Managed Tunnel Status** 顯示 **Ready**；若手機連不上，請先回到電腦本機頁檢查這項狀態），接著在手機瀏覽器開啟 [My Hosts](/login/)（`https://oysterun.com/login/`），以綁定的 Apple 或 Google 帳號登入並選擇這台 Host。也可以在 **Oysterun Managed Endpoint** 旁按 **Copy**，私下將網址傳到手機，開啟後輸入 Host 密碼。

**兩階段 QR 配對（僅限 App 歡迎頁明示「pair and enable Remote Access」的版本）**

1. 先確認手機上 Oysterun App 的歡迎頁：只有畫面明示 *「Scan the QR code on your computer to pair and enable Remote Access」* 的版本，才走以下兩階段掃碼；否則請直接使用上方「電腦登入＋手機瀏覽器」方式。
2. 設定時選 **Use on Phone App (Remote Access)**。若已完成設定，請在電腦登入後點左側 **OYSTERUN → Host Preferences → Account & Remote → Enable Remote Access (Phone QR)**，或從 Mac 選單列選 **Enable Remote Access…**。
3. 需要時可用手機相機掃第一張下載碼開啟[下載頁](/download/zh/)；回到電腦按 **I have the Oysterun App →**，才會顯示第二張一次性配對碼（10 分鐘內有效）。
4. 在 App 點 **Scan QR Code**，於 10 分鐘內掃描第二張配對碼。依提示用 Apple 或 Google 登入，在 **Pair this Host?**（首次配對）或 **Reconnect this Host?**（同帳號重新連線）核對 Host 名稱後按 **Bind & Connect**，等電腦顯示 **Remote Ready**。若出現明確錯誤（例如登入過期、配對碼過期或網路失敗），請依提示重新登入、按 **Generate New QR Code** 換碼或檢查連線。

![電腦端 Step 2A：Download Oysterun App 下載碼與 I have the Oysterun App 按鈕](media/setup-step2a-download-qr.png "電腦端 Step 2A：第一張碼只開啟 https://oysterun.com/download 下載頁；按下 I have the Oysterun App → 才會顯示第二張配對碼。")

![電腦端 Step 2B：10 分鐘一次性配對碼畫面（圖中 QR 碼已安全遮蔽為不可掃描範例）](media/setup-step2b-pairing-qr.png "電腦端 Step 2B：以 Oysterun App 掃描這張 10 分鐘一次性配對碼（範例圖已遮蔽為不可掃描），或改按 Sign in on this computer instead。")

![支援 QR 配對與帳號登入的 Oysterun 手機歡迎頁](media/app-connect.webp "手機端：支援新流程的 App 版本會在 Scan QR Code 上方明示「pair and enable Remote Access」。"){.small}

若舊掃碼器要求輸入 Host URL（主機網址）或 bootstrap token（一次性登入憑證），或仍無法確認配對，請勿反覆重掃——改按電腦上的 **Sign in on this computer instead**（或左側 **OYSTERUN → Host Preferences → Account & Remote → Sign in to Enable Remote**），再用手機瀏覽器登入 [My Hosts](/login/)。

透過 SSH（遠端登入伺服器）操作時，可在 Host 執行 `oysterun bind`，以支援配對的 App 掃碼或在任何瀏覽器開啟私人登入連結，不必轉送連接埠。過期或取消後重新執行即可。

**配對另一支手機或登入已就緒的 Host（Pairing QR 與零信任瀏覽器登入）**

從 [My Hosts](/login/) 點開 Host 或在瀏覽器直接開啟 Host 網址時，你的 Host 會直接驗證你的身分——可使用 **Sign in with Passkey**（通行金鑰）、**Approve with Phone App**（已於支援的 Oysterun App 版本完成註冊配對時，可用手機掃描核准碼）或 **Host 密碼**登入，不依賴雲端簽章金鑰。

若要將另一支手機直接配對到已就緒的 Host（與首次帳號綁定分開），請在電腦登入後點左側 **OYSTERUN → Host Preferences → Connection & QR → Pairing QR code → Generate Pairing QR**，於過期前用 Oysterun App 掃描配對。日後隨時可在 **Host Preferences → Authorized Devices** 查看並撤銷已配對手機或瀏覽器 Passkey 的權限。

![Connection & QR 裡的 Generate Pairing QR 控制項](media/login-qr-button.webp "手機準備好掃描時，再產生配對碼。"){.small}

## 在手機接續你的對話 {#steps}

1. 在手機點左上角 **>|** 打開側邊欄，找到 **Running Sessions**。
2. 點選家裡電腦正在跑的同一個對話名稱，最新訊息會自動同步。
3. 送出一句話（例如「我們剛才做到哪裡了？」），確認回覆同時出現在手機與電腦畫面。

| 注意 | |
|---|---|
| 配對 QR code 為單次使用且有時效限制 | 過期就重新產生一張 |
| 遺失手機或想撤銷瀏覽器 Passkey | 到 **Host Preferences → Authorized Devices** 即可立即撤銷授權 |
| 絕對不要分享有效 QR code | 它含有暫時配對或登入核准資訊 |

<details>
<summary>更多說明</summary>

若 **Generate Pairing QR** 無法點選，請依你的遠端連線方式檢查：使用 **Managed Remote Access**（託管遠端連線）時，請開啟 **Remote Access** 並等 **Managed Tunnel Status** 顯示 **Ready**；使用 **Self-Hosted HTTPS Domain / Fixed IP**（自架 HTTPS／固定 IP，不需要 Managed Tunnel）時，請在 **Host Preferences → Connection & QR** 儲存手機可連線的 HTTPS 或區網網址後再試。若對話清單是空的，先確認手機登入的是同一台 Host。

完整的首次瀏覽器與手機登入教學請看[登入並配對手機 App](/getting-started/install/zh/index.html#browser-and-phone)。

</details>
