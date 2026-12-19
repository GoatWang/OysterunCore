---
title: 查看 Tunnel 連線與自訂連線網址
description: 如何檢查 Host（執行 Oysterun 的電腦）網址、連線狀態和診斷資訊？
section: guides
group: remote-access
order: 5
features: [managed-connectivity, connection-diagnostics]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Connection", heading: "check-status", order: 10 }
  - { screen: "Host Preferences", section: "Custom address", heading: "custom-address", order: 10 }
  - { screen: "Host Preferences", section: "Connection Diagnostics", heading: "check-diagnostics", order: 11 }
  - { screen: "Usage", section: "Tunnel Traffic", heading: "view-tunnel-traffic", order: 20 }
product_version: 1.6.0-beta.61
updated: 2026-12-19
---

檢查 **Host**（你自己電腦或伺服器上執行的 Oysterun 服務）能否連上，連不上時收集可以安全分享的資訊。

![Host Preferences 裡的 Connection 區段](media/connection-section.webp "Connection 會顯示本機網址、Managed Endpoint 和 Custom address 控制項。")

## 檢查連線狀態 {#check-status}

1. 在 **OYSTERUN** 選 **Host Preferences**（Host 的設定頁）；手機版先用左上角 **>|** 打開側邊抽屜。再打開 **Connection**（連線資訊區段）。
2. 確認 Host 目前是 **Local only** 還是 **Remote Ready**。在 **Local only** 模式下，Oysterun 只在本機提供服務（`http://localhost:8802/app/sessions`，網站亦僅提供本機 `site_port` 預覽而無對外網址），直到你綁定已驗證的 Apple 或 Google 帳號（所有 Managed 遠端連線均須綁定且沒有寬限期）。
3. 綁定完成且 **Managed Tunnel Status** 顯示 **Ready** 後，在 **Oysterun Managed Endpoint**（Oysterun 分配給你的 Host 的專屬網址，在外面也能用它連回 Host）選 **Copy**。
4. 在瀏覽器打開這個網址。

成功時，Oysterun 會載入並顯示 Host 已連線。**Local address (this computer)** 只能從 Host 所在的電腦打開（或透過 `ssh -L 8802:localhost:8802 <user>@<server>`）。

## 設定 Custom address（自訂網址） {#custom-address}

當 Host 已綁定已驗證帳號且啟用 Managed Tunnel 時，**Connection** 會顯示 **Custom address** 欄位（**Local only** 模式下會隱藏；**Managed Tunnel Status** 為 **Ready** 時即可儲存），讓你替 Managed Endpoint 取一個更好記的名稱：

- **命名規則：** 3–32 個小寫英文字母、數字或連字號（`-`），必須以英文字母開頭，且不能以 `h-` 開頭。
- **保留原有網址：** 設定自訂名稱後，原本的 `h-...` 永久網址仍會保留為備用，**Generate Login QR** 也會同時帶入永久網址與自訂名稱。
- **解除綁定與 30 天保留期：** 解除帳號綁定會立即停止 Managed Tunnel、TURN／WebRTC 與對外分享網站（Host 回到 **Local only**，同時完整保留本機檔案、對話與 Host 密碼），並為同一帳號保留該自訂網址 **30 天**。若這台 Host 日後改綁到不同帳號，原本設為公開或密碼保護的網站會維持本機 `owner_only`，直到新擁有者明確重新發佈。
- **改名與既有連結：** 改名有次數限制；已經分享出去的舊連結會維持原網址，舊版 App 可能需要重新掃描登入 QR。

## 用自己的固定 IP 或網域連線 {#direct-ip-or-domain}

如果你用 Oysterun 內建網址，系統已經自動幫你把主控台和分享網站分開（Managed 網站位址為 `https://<name>--sites.<domain>`），不需要另外設定。

如果你想用自己的固定 IP、區網位址或網域連回家，請把這兩個埠號分開對應（分開較安全，避免別人打開你分享的網頁時碰到你的登入狀態）：

- **Oysterun 主控台（聊天、管理 AI）：** 預設埠號 **`8802`**
- **分享出去的網站（`/sites/...`）：** 預設埠號 **`8803`**（例如 `http://<你的 IP 或網域>:8803/sites/...`；安裝或首次啟動時若 `8803` 被佔用，系統會自動選一個空閒埠號固定記在 Host 設定的 `site_port`，之後重啟不會再自動順延）

**關於 HTTPS：** 如果沒有 HTTPS 網域（直接用 `http://` 固定 IP 連線），只有**瀏覽器版**會受限於這兩項功能（Oysterun App 不受影響）：

1. 瀏覽器推播通知
2. 網頁版麥克風語音輸入

## 檢查連線診斷資訊 {#check-diagnostics}

1. 打開 **Connection Diagnostics**，再選 **Refresh**。畫面會顯示目前使用的連線路徑和狀態。
2. 只要能開啟 Oysterun，請優先點側邊欄 **Report a Bug**（Bug 圖示）或請 Agent 協助起草，直接附上自動去敏診斷送給 Oysterun Cloud（見[在 Oysterun App 內回報 Bug](/guides/report-a-bug/zh/index.html)）；若處於無法連上 Cloud 的離線情境，仍可選 **Copy Debug Info**，先檢查內容並移除私人資訊再分享。

絕對不要分享密碼、登入權杖或登入 QR code 的內容。

| Managed Tunnel Status | 意思 |
|---|---|
| **Ready** | 連線服務已可使用 |
| **Pending** | 請等待後重新檢查 |
| **Denied** 或 **Disabled** | Managed Endpoint 尚未可用；回報問題時，請附上畫面狀態和 Oysterun 版本，不要附上私人資訊 |

## 查看 Tunnel Traffic {#view-tunnel-traffic}

在 **OYSTERUN** 選 **Usage**（用量與狀態），再打開 **Tunnel Traffic**（連線流量）。

- 這裡會以 UTC 月份分別顯示 **Oysterun traffic** 與 **Site traffic** 的本月用量（各 10 GB 上限）與最近 30 天紀錄；達到 80% 時會顯示提醒，需要更高額度可使用頁面的申請連結。
- 直接連線（Direct）的流量會顯示在頁面上，但**不計入** Managed 流量額度。
- 若這台 Host 未使用 Managed Connectivity，頁面會顯示 **This Host does not use Oysterun Managed Connectivity**。
