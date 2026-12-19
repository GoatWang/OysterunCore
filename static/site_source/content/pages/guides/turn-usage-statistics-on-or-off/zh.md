---
title: 開啟或關閉使用次數統計
description: 如何開啟或關閉 Oysterun 每日使用次數統計？
section: guides
group: your-host
order: 6
features: [daily-telemetry]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - host-service/host-telemetry.mjs
screens:
  - { screen: "Host Preferences", section: "Help improve Oysterun?", heading: "change-daily-report", order: 50 }
product_version: 1.6.0-beta.61
updated: 2026-12-19
---

開啟或關閉選用的每日使用統計（**Help improve Oysterun?** 在桌面 `/app/setup` 與終端機 Setup 皆預設為**開啟**，之後隨時可在 **Host Preferences** 調整）。開啟後，你的 **Host**（你自己電腦或伺服器上執行的 Oysterun 服務）會在每個本地日結束後，直接送出一份匿名每日摘要至 Oysterun Cloud（不使用第三方分析服務），離線最多補送 30 個已結束日，並在 Cloud 保留 45 天。它使用不關聯帳號與 Email 的本機隨機統計碼，關閉後會立即清除尚未送出的本機計數。

| 會傳送 | 不會傳送 |
|---|---|
| 不關聯帳號、Email 或 Host 身分的本機隨機統計碼、Oysterun 版本、作業系統、CPU 架構、Node.js 主版本、當日運行狀態，以及各功能使用彙總次數 | 對話內容、請求內容、檔案、檔案路徑、終端機輸出、專案名稱、密碼或憑證 |

![Host Preferences 裡的 Daily report 控制](media/daily-report.png "這個範例裡 Send daily report 是關閉狀態；更改後仍須儲存 Host Preferences。")

## 更改每日報告設定 {#change-daily-report}

1. 在 **OYSTERUN** 選 **Host Preferences**（設定頁）；手機版先用左上角 **>|** 打開側邊抽屜。
2. 找到 **Help improve Oysterun?** → **Daily report**。
3. 開啟或關閉 **Send daily report**。
4. 選 **Save**。

<details>
<summary>更多說明</summary>

若儲存失敗，保持原本開關狀態，並優先使用側邊欄的 **Report a Bug**（Bug 圖示）或請 Agent 協助起草，直接將可見錯誤回報給 Oysterun Cloud（見[在 Oysterun App 內回報 Bug](/guides/report-a-bug/zh/index.html)）；切勿附上密碼或登入權杖。

</details>
