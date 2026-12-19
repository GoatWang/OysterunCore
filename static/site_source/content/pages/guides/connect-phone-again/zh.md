---
title: iPhone / Android 登入（QR code）
description: 用登入 QR code 配對 Oysterun 手機 App，或用手機瀏覽器開啟專屬網址，隨時接手家裡電腦的 Session。
section: guides
group: remote-access
order: 4
features: [phone-pairing, login-qr, running-sessions]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Connection", heading: "generate-login-qr", order: 10 }
  - { screen: "Sidebar", section: "Running Sessions", heading: "steps", order: 11 }
product_version: 1.6.0-beta.61
updated: 2026-12-19
---

使用 10 分鐘一次性 **Binding QR**（首次啟用遠端連線）或 15 分鐘 **Login QR**（已進入 Remote Ready），或從 **My Hosts** 直接開啟已綁定的 Host，就能在 iPhone 或 Android 接手電腦正在執行的同一個 Session。

想請 AI 助手帶你操作？把這段提示貼給 Codex 或 Claude Code：

```prompt
請讀 https://oysterun.com/guides/connect-phone-again/zh/index.html，一步一步帶我用手機登入並接續家裡的 Session。先確認專案或 Session，密碼與權杖由我在對應介面私下輸入。若你不能操作 Oysterun，告訴我該按哪個控制項並等我確認。最後核對文中的驗收結果。
```

![Host Preferences 裡的 Generate Login QR 按鈕](media/login-qr-button.webp "手機準備好掃描時，再產生登入 QR code。")

## 產生登入 QR code {#generate-login-qr}

請先在家裡電腦[安裝 Oysterun](/getting-started/install/zh/index.html)、[安裝並登入一個 Provider](/getting-started/install/zh/index.html#choose-provider)，並[開啟第一個 Session](/getting-started/install/zh/index.html#first-session)。

使用外網 Managed Tunnel 遠端連線必須先綁定已驗證的 Apple 或 Google 帳號（沒有寬限期）：

- **首次啟用（Host 目前為 `Local only`）：** 從 macOS 選單列點 **Enable Remote Access…**，或開啟 `/app/setup?step=phone`（或 **OYSTERUN → Host Preferences → Connection**）顯示 **10 分鐘一次性 Binding QR**（不含 Tunnel 網址或 Host 密碼）。在 Oysterun App 點主要入口 **Scan QR Code**、以 Apple 或 Google 登入並確認電腦，Host 就會原地動態啟用 Managed Tunnel 與 WebRTC，**免重啟 Host** 也**不用再輸入第二次密碼**。
- **已進入 `Remote Ready`：**
  1. 讓家裡電腦保持開機，Oysterun 持續執行。
  2. 在電腦打開 **OYSTERUN → Host Preferences → Connection**。
  3. 確認 **Managed Tunnel Status** 顯示 **Ready**。
  4. 在 **Login QR code** 下按 **Generate Login QR**（或在 App 的 **My Hosts** 直接選擇你的電腦）。
  5. 在 iPhone 或 Android 的 Oysterun App 點 **Scan QR Code**，15 分鐘內掃描完成即可登入。

如果不想裝 App，也可以直接用手機瀏覽器連線：前往 `oysterun.com/login` → **My Hosts**，或在電腦按 **Oysterun Managed Endpoint → Copy**，私下傳到手機打開並輸入 Host 密碼登入。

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

若 **Generate Login QR** 無法點選，請確認 Host 已綁定已驗證的 Apple 或 Google 帳號並等 **Managed Tunnel Status** 顯示 **Ready** 後再試。若對話清單是空的，先確認手機登入的是同一台 Host。

完整的首次瀏覽器與手機登入教學請看[登入並配對手機 App](/getting-started/install/zh/index.html#browser-and-phone)。

</details>
