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
  - { screen: "Host Preferences", section: "Remote Access", heading: "generate-login-qr", order: 10 }
  - { screen: "Host Preferences", section: "Pairing QR code", heading: "generate-login-qr", order: 10 }
  - { screen: "Sidebar", section: "Running Sessions", heading: "steps", order: 11 }
product_version: 1.6.0-beta.61
updated: 2027-01-01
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

1. 新 Host 請在電腦登入 Oysterun 後，點左側 **OYSTERUN → Host Preferences**（主機設定；手機版先按左上角 **>|**），進入 **Connection → Remote Access** 並選擇 **Setup Remote Access**（若已綁定，開啟 **Remote Access**）。
2. 在 **Connection → Remote Access** 等 **Remote Access** 顯示 **On (Ready)**（且 **Managed Tunnel Status** 顯示 **Ready**；若手機連不上，請先回到電腦本機頁檢查這項狀態），接著在手機瀏覽器開啟 [My Hosts](/login/)（`https://oysterun.com/login/`），以綁定的 Apple 或 Google 帳號登入並選擇這台 Host。也可以在 **Oysterun Managed Endpoint** 旁按 **Copy**，私下將網址傳到手機，開啟後輸入 Host 密碼。

**兩階段 QR 配對（使用 Oysterun 手機 App）**

1. 打開手機上的 Oysterun App，在 **Find a Host**（或已有紀錄時的 **Saved Hosts**）畫面確認看得到 **Scan QR Code**。若舊版 App 尚未支援此配對碼，請改用上方「電腦設定＋手機瀏覽器」方式或直接以 **Host 密碼**登入。
2. 設定時選 **Use on Phone App (Remote Access)**。若已完成設定，請在電腦登入後點左側 **OYSTERUN → Host Preferences → Connection → Remote Access → Setup Remote Access**，或從 Mac 選單列選 **Enable Remote Access…**。
3. 需要時可用手機相機掃第一張下載碼開啟[下載頁](/download/zh/)；回到電腦按 **I have the Oysterun App →** 進入 Step 2B，確認是否勾選 **Use phone unlock for future sign-ins**，再顯示 10 分鐘有效的一次性配對碼。
4. 在 App 點 **Scan QR Code**，於 10 分鐘內掃描配對碼。依提示用 Apple 或 Google 登入，在 **Pair this Host?**（首次配對）或 **Reconnect this Host?**（同帳號重新連線）核對 Host 名稱後按 **Bind & Connect**，等電腦顯示 **Remote Ready**。若出現明確錯誤（例如登入過期、配對碼過期或網路失敗），請依提示重新登入、按 **Generate New QR Code** 換碼或檢查連線。

![電腦端 Step 2A：Download Oysterun App 下載碼與 I have the Oysterun App 按鈕](media/setup-step2a-download-qr.png "電腦端 Step 2A：第一張碼只開啟 https://oysterun.com/download 下載頁；按下 I have the Oysterun App → 才會顯示第二張配對碼。")

![電腦端 Step 2B：含 Use phone unlock for future sign-ins 勾選框與 10 分鐘一次性配對碼畫面（圖中 QR 碼已安全遮蔽為不可掃描範例）](media/setup-step2b-pairing-qr.png "電腦端 Step 2B：選擇是否勾選 Use phone unlock for future sign-ins，再以 Oysterun App 掃描這張 10 分鐘一次性配對碼（範例圖已遮蔽為不可掃描）。")

![Oysterun 手機 App 的 Find a Host 畫面，顯示 Scan QR Code、Apple／Google 登入與手動輸入 Host 網址](media/app-connect.webp "手機端：在 Find a Host（或 Saved Hosts）點選 Scan QR Code、登入帳號尋找已綁定主機，或手動輸入 Host 網址。"){.small}

若舊掃碼器要求輸入 Host URL（主機網址）或 bootstrap token（一次性登入憑證），或拒絕一次性登入碼，請勿反覆重掃——請更新 App、改用 **Host 密碼**登入，或從 **Host Preferences → Connection → Remote Access** 啟用遠端連線後，在手機瀏覽器登入 [My Hosts](/login/)。

透過 SSH（遠端登入伺服器）操作時，可在 Host 執行 `oysterun bind`，以支援配對的 App 掃碼或在任何瀏覽器開啟私人登入連結，不必轉送連接埠。過期或取消後重新執行即可。

**配對另一支手機或登入已就緒的 Host（Pairing QR 與零信任瀏覽器登入）**

從 [My Hosts](/login/) 點開 Host 或在瀏覽器直接開啟 Host 網址時，你的 Host 會直接驗證你的身分——可使用 **Host 密碼**，或在已於支援的 Oysterun App 版本完成註冊配對時使用 **Approve with Phone App**（以手機掃描核准碼）登入，不依賴雲端簽章金鑰。

若要將另一支手機直接連線或配對到已就緒的 Host（與首次帳號綁定分開），請在電腦登入後點左側 **OYSTERUN → Host Preferences → Connection → Pairing QR code**。勾選 **Use phone unlock for future sign-ins** 可在該手機儲存裝置金鑰（不勾選則為一次性登入），再按 **Generate Pairing QR** 於過期前用 Oysterun App 掃描。日後隨時可在 **Host Preferences → Connection → Authorized Devices** 查看並撤銷已配對手機或既有裝置授權。

![Connection → Pairing QR code 區塊，顯示 Use phone unlock for future sign-ins 勾選框與 Generate Pairing QR 按鈕](media/login-qr-button.webp "在 Connection → Pairing QR code 決定是否允許日後以手機解鎖登入，手機準備好掃描時再產生配對碼。"){.small}

## 在手機接續你的對話 {#steps}

1. 在手機點左上角 **>|** 打開側邊欄，找到 **Running Sessions**。
2. 點選家裡電腦正在跑的同一個對話名稱，最新訊息會自動同步。
3. 送出一句話（例如「我們剛才做到哪裡了？」），確認回覆同時出現在手機與電腦畫面。

| 注意 | |
|---|---|
| 配對 QR code 為單次使用且有時效限制 | 過期就重新產生一張 |
| 遺失手機或想撤銷已授權裝置 | 到 **Host Preferences → Connection → Authorized Devices** 即可立即撤銷授權 |
| 絕對不要分享有效 QR code | 它含有暫時配對或登入核准資訊 |

<details>
<summary>更多說明</summary>

若 **Generate Pairing QR** 無法點選，請依你的遠端連線方式檢查：使用 **Managed Remote Access**（託管遠端連線）時，請在 **Host Preferences → Connection → Remote Access** 開啟 **Remote Access** 並等 **Managed Tunnel Status** 顯示 **Ready**；使用 **Self-Hosted HTTPS Domain / Fixed IP**（自架 HTTPS／固定 IP，不需要 Managed Tunnel）時，請在 **Host Preferences → Connection → Remote Access** 儲存手機可連線的 HTTPS 或區網網址後再試。若對話清單是空的，先確認手機登入的是同一台 Host。

完整的首次瀏覽器與手機登入教學請看[登入並配對手機 App](/getting-started/install/zh/index.html#browser-and-phone)。

</details>
