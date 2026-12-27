---
title: 查看 Tunnel 連線與自訂連線網址
description: 如何檢查 Host（執行 Oysterun 的電腦）網址、連線狀態和診斷資訊？
section: guides
group: remote-access
order: 5
features: [managed-connectivity, connection-diagnostics]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostAccountSection.tsx
  - dev/client/web-chat/src/oysterun/oysterunTrafficLimit.ts
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Account & Remote", heading: "check-status", order: 10 }
  - { screen: "Host Preferences", section: "Connection & QR", heading: "check-status", order: 10 }
  - { screen: "Host Preferences", section: "Custom address", heading: "custom-address", order: 10 }
  - { screen: "Host Preferences", section: "Connection Diagnostics", heading: "check-diagnostics", order: 11 }
  - { screen: "Usage", section: "Tunnel Traffic", heading: "view-tunnel-traffic", order: 20 }
product_version: 1.6.0-beta.61
updated: 2026-12-25
---

檢查 **Host**（你自己電腦或伺服器上執行的 Oysterun 服務）能否連上，連不上時收集可以安全分享的資訊。

![Connection & QR 裡的本機網址和 Remote Access 開關](media/connection-section.webp "查看 Remote Access 旁的狀態。有 ⓘ 時可點開說明。圖中 localhost:19650 為示範埠號，請以自己畫面顯示的網址為準。"){.small}

## 檢查連線狀態 {#check-status}

新設定的 Host 預設為 **Local only**（僅限本機）。設定時要啟用遠端連線，須綁定已驗證的 Apple 或 Google 帳號。先前已啟用遠端連線的 Host，即使尚未綁定，仍可沿用原有連線。

1. 在電腦登入 Oysterun 後，點左側 **OYSTERUN → Host Preferences**（主機設定；手機版先按左上角 **>|** 打開側邊欄），再打開 **Connection & QR**。若手機連不上，請先回到電腦本機頁檢查狀態。
2. 查看 **Remote Access**（遠端連線）開關旁的狀態。有 **ⓘ** 時可點開說明。

| Remote Access | 操作方式 |
|---|---|
| **Off (Account not bound)** | 尚未綁定，開關無法使用。到 **Account & Remote** 選 **Sign in to Enable Remote** 登入，或選 **Enable Remote Access (Phone QR)** 用手機配對。 |
| **Off (Local only)** | 帳號仍綁定，可直接開啟開關，不必重新配對。 |
| **Connecting…** | 正在連線，稍候再查看。 |
| **On (Ready)** | 在 **Oysterun Managed Endpoint** 旁按 **Copy**，用瀏覽器開啟複製的網址。 |
| **Suspended** | 查看 Host 或帳號的停權提示。本機仍可使用。 |

若顯示 **Unavailable**，請查看 **Managed Tunnel Status** 和下方訊息。

關閉 **Remote Access** 會停止遠端連線與網站對外分享，但會保留帳號綁定（日後可直接重新開啟）。**Unbind Account**（解除綁定）也會立即停止遠端連線與網站對外分享，並解除這台 Host 的帳號連結；刪除帳號則會解除該帳號所有 Host 的綁定。

成功時，Oysterun 會載入並顯示 Host 已連線。**Local address (this computer)** 只能從 Host 所在的電腦打開（或透過 `ssh -L 8802:localhost:8802 <user>@<server>`）。

## 設定 Custom address（自訂網址） {#custom-address}

當 Host 已綁定已驗證帳號且啟用 **Managed Tunnel**（Oysterun 託管中繼連線）時，**OYSTERUN → Host Preferences → Connection & QR** 會顯示 **Custom address** 欄位（**Local only** 模式下會隱藏；**Managed Tunnel Status** 為 **Ready** 時即可儲存），讓你替 **Managed Endpoint**（託管遠端網址）取一個更好記的名稱：

- **設定與驗證步驟：** 在欄位輸入想要的名稱（例如 `studio-mac`），按 **Save**（儲存）並等待成功提示。若畫面提示名稱已被占用或受限，請改用其他名稱再按儲存。儲存成功後，請按 **Custom address 列的 Copy**（不是原本永久網址的 **Oysterun Managed Endpoint** 列），核對複製出的網址已顯示新的自訂主機名稱，再貼到瀏覽器開啟驗證。
- **命名規則：** 3–32 個小寫英文字母、數字或連字號（`-`），必須以英文字母開頭、不可使用 `h-` 開頭、不可結尾為連字號、也不可包含連續連字號（`--`）；保留字與受限名稱亦無法使用。
- **保留原有網址：** 設定自訂名稱後，原本的 `h-...` 永久網址仍會保留為備用，**Generate Pairing QR** 也會同時帶入永久網址與自訂名稱。
- **解除綁定與 30 天保留期：** 遠端連線與網站對外分享會在解除帳號綁定時立即停止——包含 Managed Tunnel（託管中繼連線）、TURN／WebRTC（中繼與點對點即時連線）與對外分享網站（Host 回到 **Local only**，同時完整保留本機檔案、對話與 Host 密碼），並為同一帳號保留該自訂網址 **30 天**。若這台 Host 日後改綁到不同帳號，原本設為公開或密碼保護的網站僅限擁有者查看，直到新擁有者明確重新發佈。
- **改名與既有連結：** 改名有次數限制；已經分享出去的舊連結會維持原網址，舊版 App 可能需要重新掃描登入 QR。

## 用自己的固定 IP 或網域連線 {#direct-ip-or-domain}

如果你用 Oysterun 內建網址，系統已經自動幫你把主控台和分享網站分開（託管網站位址為 `https://<name>--sites.<domain>`），不需要另外設定。

此段僅適用於 **已具備區網固定 IP、路由器埠轉發或自架 HTTPS 反向代理**（加密轉送伺服器）的進階環境。如果你是在 **受信任的區域網路**（LAN）直接以固定 IP 連線，或對外透過自己的 **HTTPS** 網域連回家，請把這兩個埠號分開對應（分開較安全，避免別人打開你分享的網頁時碰到你的登入狀態）：

- **Oysterun 主控台（聊天、管理 AI）：** 預設埠號 **`8802`**
- **分享出去的網站（`/sites/...`）：** 預設埠號 **`8803`**（例如在受信任的區網使用 `http://<你的區網 IP>:8803/sites/...`，對外網則應透過 HTTPS 反向代理使用 `https://<你的網域>/sites/...`；安裝或首次啟動時若 `8803` 被佔用，系統會自動選一個空閒埠號並記住這個埠號，之後重啟不會再自動順延——可在左側 **OYSTERUN → Web** 或終端機 `oysterun service:status` 查看實際網站埠號）

如需完整的反向代理標頭設定、**Host Preferences → Connection & QR → Self-Hosted HTTPS Domain / Fixed IP** 畫面操作、CLI 旗標（`--self-hosted-url`、`--self-hosted-sites-url`）、免帳號手機推播，以及完整 `https://` 與純 `http://` 功能對照表，請看[使用自己的 HTTPS 網域或固定 IP（自架遠端連線）](/guides/self-hosted-https-domain/zh/index.html)。

**關於 HTTPS：** 純 `http://` 僅限受信任的區域網路使用——對外網連線請務必使用 HTTPS（`https://`），否則密碼、憑證與對話內容在傳輸過程不會加密。此外，在**瀏覽器版**使用純 `http://` 時，以下兩項瀏覽器安全環境功能也會受限（Oysterun App 不受此瀏覽器限制）：

1. 瀏覽器推播通知
2. 網頁版麥克風語音輸入

## 檢查連線診斷資訊 {#check-diagnostics}

1. 登入 Oysterun 後，點左側 **OYSTERUN → Host Preferences**（手機版先按左上角 **>|**）→ **Connection & QR**，展開預設收合的 **Connection Diagnostics**，再按 **Refresh** 載入目前的連線路徑與狀態。（注意：當 Host 處於 **Local only** 模式時，畫面不會顯示 **Connection Diagnostics** 列；此時請先查看 **Local address (this computer)** 與 **Remote Access** 狀態。）
2. 只要能開啟 Oysterun，請優先點側邊欄 **Report a Bug**（Bug 圖示）或請 Agent 協助起草，直接附上自動去敏診斷送給 Oysterun Cloud（見[在 Oysterun App 內回報 Bug](/guides/report-a-bug/zh/index.html)）；若處於無法連上 Cloud 的離線情境，請在 **Connection Diagnostics** 按 **Refresh** 載入診斷資料後，再點 **Copy Debug Info**，先檢查內容並移除私人資訊再分享。

絕對不要分享密碼、登入權杖或登入 QR code 的內容。

| Managed Tunnel Status | 意思 |
|---|---|
| **Ready** | 託管連線服務已可使用 |
| **Pending** | 請等待後重新檢查 |
| **Denied** 或 **Disabled** | Managed Endpoint（託管遠端網址）尚未可用；回報問題時，請附上畫面狀態和 Oysterun 版本，不要附上私人資訊 |

## 查看 Tunnel Traffic {#view-tunnel-traffic}

在 **OYSTERUN** 選 **Usage**（用量與狀態），再打開 **Tunnel Traffic**（連線流量）。

- 這裡會以 **UTC 月份**（世界協調時間每月 1 日 00:00 重算）分別顯示 **Oysterun traffic**（操作流量）與 **Site traffic**（網站流量）的本月用量（預設各 10 GB，實際額度以畫面顯示為準）與最近 30 天紀錄；達到 80% 時會顯示提醒，需要更高額度可使用頁面的申請連結。
- 直接連線（Direct）的流量會顯示在頁面上，但**不計入** Managed 流量額度。
- 若這台 Host 未使用 Managed Connectivity，頁面會顯示 **This Host does not use Oysterun Managed Connectivity**。

看到 **Oysterun traffic limit reached**（HTTP 429），表示這台 Host 本月的 Oysterun 中繼流量已用完。可在 Host 上開啟本機網址，或在同一區域網路使用直連網址。下個月 1 日 UTC 00:00 額度重設後，再開啟遠端網址。網站流量另計。
