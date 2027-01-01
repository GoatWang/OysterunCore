---
title: 使用自己的 HTTPS 網域或固定 IP（自架遠端連線）
description: 不需綁定 Oysterun 帳號或啟用 Managed Tunnel，直接透過自己的 HTTPS 反向代理或固定 IP 連線到 Oysterun Host 並分享網站。
section: guides
group: remote-access
order: 7
features: [self-hosted-access, remote-access]
sources:
  - host-service/self-hosted.mjs
  - host-service/cli-self-hosted.mjs
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Remote Access", heading: "configure-in-oysterun", order: 13 }
product_version: 1.6.0-beta.61
updated: 2027-01-01
---

**給多數使用者的建議：** 一般情況請優先使用預設推薦的 **Oysterun Managed Tunnel**（免 DNS、免開防火牆、免設反向代理、自動 HTTPS）。本指南僅供**已經擁有自有網域或內網固定 IP**、希望完全透過自己的反向代理存取主機的使用者參考（不需綁定 Oysterun 帳號或開啟 Managed Tunnel）。

## 1. 雙子網域與本機對應埠號 {#proxy-requirements}

Oysterun Host 在本機同時監聽**兩個獨立連接埠**。將兩個埠號分別對應到**兩個不同的主機名稱（子網域）**，可讓分享出去的網站 JavaScript 與瀏覽器 Cookie 跟主控台登入狀態完全隔離。

| 服務介面 | 子網域範例 | 本機轉發目標 | 用途 |
|---|---|---|---|
| **Oysterun Dashboard** | `oysterun.yourdomain.com` | `http://localhost:8802`（或你設定的 `port`） | 對話、Session、Mail、排程、Terminal WebSocket、Host Preferences 與 API |
| **Oysterun Websites** *(選填)* | `sites.yourdomain.com` | `http://localhost:8803`（本機 `site_port`） | 分享的 `/sites/` 網站隔離來源（`public`、`password` 與 `owner_only`） |

隨時可執行 `oysterun self-hosted status --json` 查詢本機確切埠號。若只需遠端聊天與操作 Session、不對外分享 Website，可只設定 Dashboard 網址並留空 Websites 欄位。

## 2. 反向代理轉發需求 {#forwarding-requirements}

在你既有的反向代理中套用以下 4 項 Oysterun 介面要求：

1. **兩個獨立來源（`websites_origin !== dashboard_origin`）：** 將 Dashboard 子網域轉發至 `http://localhost:8802`，若有分享 Website，則將另一個獨立子網域轉發至 `http://localhost:8803`（`site_port`）。不同主機名稱可完全隔離瀏覽器 Cookie；若兩個來源僅以埠號區分，瀏覽器仍會在同主機跨埠共用 Cookie，因此分享網站時強烈建議使用不同主機名稱。
2. **保留轉發標頭：** 保留外部 `Host` 標頭（含非預設埠號）、`X-Forwarded-Proto`（`https`）與 `X-Forwarded-For`，讓 Oysterun 執行精準來源驗證並正確設定 `Secure` Cookie。
3. **WebSocket 升級與關閉串流緩衝：** 在 Dashboard 路由啟用 WebSocket Upgrade 標頭（`Upgrade` 與 `Connection: upgrade`）並關閉回應緩衝（`proxy_buffering off`），以維持即時聊天串流、Terminal 與通知運作。
4. **保護本機初始化路徑且勿重導向 `/health`：** 請勿在公開代理上暴露未認證的本機限定初始化路由，也不要對任一來源的 `/health` 回傳 `30x` 重導向—Oysterun 內建連線測試會拒絕重導向，並以單次加密權杖直接驗證目標指向這台 Host。

## 3. 在 Oysterun 儲存並測試 {#configure-in-oysterun}

### 方法 A：透過 Host Preferences {#configure-host-preferences}

1. 開啟 **Host Preferences → Connection → Remote Access**。
2. 展開 **Self-Hosted HTTPS Domain / Fixed IP**。
3. 開啟 **Enable Self-Hosted Access**，填入 **Dashboard HTTPS URL**（例如 `https://oysterun.yourdomain.com`）與選填的 **Websites HTTPS URL**（例如 `https://sites.yourdomain.com`）。
4. 點擊 **Save**，設定會立即生效，不需重啟 Host。
5. 點擊 **Test Connection**，端對端驗證 DNS、HTTPS 憑證、反向代理轉發、Host 身分與 Websites 隔離路由。
6. 在 **Host Preferences → Connection → Pairing QR code** 選擇是否勾選 **Use phone unlock for future sign-ins**，再點擊 **Generate Pairing QR**，直接連線 iPhone 或 Android App。

### 方法 B：透過命令列（CLI／AI Agent） {#configure-cli}

首次安裝時或安裝後隨時皆可透過終端機設定與驗證：

首次安裝時直接帶入旗標並測試：

```bash
curl -fsSL https://oysterun.com/install.sh | bash -s -- \
  --self-hosted-url https://oysterun.yourdomain.com \
  --self-hosted-sites-url https://sites.yourdomain.com \
  --test-self-hosted
```

安裝後隨時設定與測試：

```bash
oysterun self-hosted set \
  --url https://oysterun.yourdomain.com \
  --sites-url https://sites.yourdomain.com --json
oysterun self-hosted test --json
oysterun show-qr
```

執行 `oysterun setup` 或 `oysterun onboard` 時也可直接帶入 `--self-hosted-url`、`--self-hosted-sites-url` 與 `--test-self-hosted`。

## 4. 自架 HTTPS 與純固定 IP（`http://`）功能差異 {#https-vs-http}

在區網或私有網路（例如 LAN 或 Tailscale 位址）上，也可直接輸入固定 IP 的 `http://` 網址（例如 `http://<your-ip>:8802`）搭配獨立 `site_port`。產生手機配對 QR 或以主機密碼登入時，Oysterun 會跳出明確的安全確認視窗提醒未加密 HTTP 風險。瀏覽器與 iOS 安全政策會在純 `http://` 下限制部分功能：

| 功能項目 | 自架 `https://` 網域 | 純固定 IP `http://` |
|---|---|---|
| **主控台登入、聊天室、終端機、檔案管理** | 全程加密（`https://` / `wss://`） | 可用（明文 `http://` / `ws://`，僅限私有網路） |
| **語音輸入（麥克風）** | 正常支援 | 瀏覽器安全環境政策封鎖 |
| **瀏覽器通知與 Service Worker** | 正常支援 | 無法使用（含 Service Worker 認證媒體載入路徑） |
| **一鍵「複製」剪貼簿按鈕** | 正常支援 | 多數頁面受限（瀏覽器 Clipboard API 需 HTTPS） |
| **iPhone App 檔案下載（分享選單）** | 正常支援 | iOS App 基於安全頁面檢查封鎖 |

## 5. 雲端專屬功能範圍與 Managed Tunnel 共存 {#dual-mode}

- **免帳號接收手機推播通知：** 在 Oysterun 手機 App 以主機密碼或裝置金鑰登入，或勾選 **Use phone unlock for future sign-ins** 掃描自架網址 Pairing QR 完成配對與登入後，該手機即可透過 Oysterun 雲端推播服務接收這台主機的通知，無須開啟 Managed Tunnel 或綁定帳號。未勾選該選項的一次性登入 QR 不會更動這台主機的推播裝置名單。可在 **Host Preferences → Notification → Push Devices** 逐機開關收件並按 **Save** 儲存；在 **Push Devices** 中設為關閉的手機重新登入後仍維持關閉，且手機系統仍須允許通知。於自架區塊的 **Phone Notifications** 可查看各平台註冊狀態，並於 **Host Preferences → Connection → Authorized Devices** 管理已配對手機。
- **需綁定 Oysterun 帳號之雲端專屬功能：** 跨裝置同步的 **My Hosts 清單**、Managed **Custom Address**（`*.tunnel.oysterun.com`）與 Managed 中繼流量額度統計皆屬於帳號／雲端專屬功能（與自架網域共存時照常運作）。
- **與 Managed Tunnel 同時使用：** 自架遠端連線與 Managed Tunnel 彼此獨立：
  - 關閉 **Self-Hosted Access** 或點擊 **Clear** 會立即拒絕該自架網域的新連線與既有連線，不影響本機連線與 Managed Tunnel。
  - 同時啟用 **Managed Tunnel** 與 **Self-Hosted Access** 時，**Remote Access** 會顯示 **Default URL for Agent links**，**Pairing QR code** 會顯示 **Pairing QR target**，讓你決定 Agent 連結與配對 QR 優先使用哪一個網址。
  - 透過自架 **Websites HTTPS URL** 存取的分享網站不計入每月的 Managed Relay 網站流量額度。

## Test Connection 常見診斷 {#troubleshooting}

| 錯誤類型 | 代表意義 |
|---|---|
| **TLS / 憑證錯誤** | 反向代理的憑證不受信任、已過期，或與網域名稱不符。 |
| **拒絕重新導向（`30x`）** | 反向代理將 `/health` 重導向，而未直接轉發到 Oysterun。 |
| **指向錯誤的 Host 或介面** | 網址連到其他服務，或將 Dashboard 網域轉到 `8803`（或把 Websites 網域轉到 `8802`）。請確認 Dashboard 指向 `8802`、Websites 指向 `8803`。 |
| **逾時或無法連線** | DNS、防火牆或反向代理上游在單一來源 12 秒期限內無法連通這台 Host。 |
