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

請先在家裡電腦[安裝 Oysterun](/getting-started/install/zh/index.html)、[安裝並登入一個 Provider](/getting-started/install/zh/index.html#choose-provider)，並[開啟第一個 Session](/getting-started/install/zh/index.html#first-session)。

新設定的 Host（在你電腦上執行的 Oysterun 服務）預設為 **Local only**（僅限本機）。設定時要啟用遠端連線，須綁定已驗證的 Apple 或 Google 帳號。先前已啟用遠端連線的 Host，即使尚未綁定，仍可沿用原有連線。

**用 iPhone 或 Android 瀏覽器登入**

Android App 目前僅供內部測試，請用手機瀏覽器。iPhone 也可從 [App Store](https://apps.apple.com/tw/app/oysterun/id6762069229) 下載 Oysterun。若你的 App 尚未顯示下方配對選項，可先用瀏覽器。

1. 新 Host 請在電腦選 **Host Preferences → Account & Remote → Sign in to Enable Remote**。若已綁定，到 **Connection & QR** 開啟 **Remote Access**。
2. 等 **Managed Tunnel Status** 顯示 **Ready**，在手機用綁定的帳號登入 [My Hosts](https://oysterun.com/login)，選擇這台 Host。也可以在 **Oysterun Managed Endpoint** 旁按 **Copy**，私下將網址傳到手機，開啟後輸入 Host 密碼。

**第一次用 App 配對**

1. 設定時選 **Use on Phone App (Remote Access)**。若已完成設定，選 **Host Preferences → Account & Remote → Enable Remote Access (Phone QR)**，或在 Host 開啟 `/app/setup?step=phone`。
2. 用手機相機掃第一張 QR code 可開啟[下載頁](https://oysterun.com/download)。安裝後，在電腦按 **I have the Oysterun App →**。
3. 在 App 點 **Scan QR Code**，於 10 分鐘內掃第二張一次性配對碼。依提示用 Apple 或 Google 登入，核對 Host 名稱後確認配對，等電腦顯示 **Remote Ready**。

若 App 提示掃到下載碼，請回到第 2 步。若無法辨識，請確認掃的是 Oysterun 顯示的配對碼。過期或取消後，按 **Generate New QR Code** 重新產生。

透過 SSH 操作時，可在 Host 執行 `oysterun bind`，依提示掃碼或開啟登入連結，不必轉送連接埠。過期或取消後重新執行即可。

**重新連上已就緒的 Host**

到 **My Hosts** 選擇這台 Host，或在電腦開啟 **Host Preferences → Connection & QR**，按 **Generate Login QR**，在 15 分鐘內用 App 掃描登入碼。

![產生登入碼的 Generate Login QR 按鈕](media/login-qr-button.webp "手機準備好掃描時，再產生登入碼。"){.small}

## 在手機接續你的對話 {#steps}

1. 在手機點左上角 **>|** 打開側邊欄，找到 **Running Sessions**。
2. 點選家裡電腦正在跑的同一個對話名稱，最新訊息會自動同步。
3. 送出一句話（例如「我們剛才做到哪裡了？」），確認回覆同時出現在手機與電腦畫面。

| 注意 | |
|---|---|
| 綁定 QR code 10 分鐘後過期；登入 QR code 15 分鐘後過期 | 過期就重新產生一張 |
| 絕對不要分享有效 QR code | 它含有暫時綁定或登入資訊 |

<details>
<summary>更多說明</summary>

若 **Generate Login QR** 無法點選，請檢查 **Remote Access**，等 **Managed Tunnel Status** 顯示 **Ready** 後再試。若對話清單是空的，先確認手機登入的是同一台 Host。

完整的首次瀏覽器與手機登入教學請看[登入並配對手機 App](/getting-started/install/zh/index.html#browser-and-phone)。

</details>
