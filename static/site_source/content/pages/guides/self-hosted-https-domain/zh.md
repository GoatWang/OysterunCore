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
  - { screen: "Host Preferences", section: "Connection & QR", heading: "configure-in-oysterun", order: 13 }
product_version: 1.6.0-beta.61
updated: 2026-12-27
---

自架遠端連線（Self-Hosted Access）讓你直接透過自己的 HTTPS 網域（搭配你既有的反向代理）或固定 IP，從瀏覽器、iPhone 與 Android 連線到這台 Oysterun Host，不需綁定 Oysterun 帳號或開啟 Managed Tunnel。

## 反向代理需要滿足的條件 {#proxy-requirements}

Oysterun Host 在本機同時監聽兩個獨立連接埠：

| 服務介面 | 本機轉發目標 | 網域（Origin）要求 | 用途 |
|---|---|---|---|
| **Oysterun Dashboard** | `http://localhost:8802`（或你設定的 `port`） | 主要 HTTPS 網域（例如 `https://oysterun.example.com`） | 對話、Session、Mail、排程、Host Preferences、API 與 WebSocket |
| **Oysterun Websites** *(選填)* | `http://localhost:8803`（或你設定的 `site_port`） | **必須與 Dashboard 不同**的 HTTPS 網域（例如 `https://sites.example.com`） | 分享的 `/sites/` 網站（`owner_only`、`password` 與 `public`） |

你的反向代理須符合以下條件：

1. **提供有效的 HTTPS/TLS 憑證**（對外網路強烈建議；Passkey 與語音錄音皆需 HTTPS）。
2. **Dashboard 與 Websites 必須使用不同 Origin**（`websites_origin !== dashboard_origin`），確保分享出去的網站永遠不會共用 Dashboard 的登入 Cookie。
3. **在 Dashboard 網域完整轉發 WebSocket 連線升級**（`Upgrade` 與 `Connection: upgrade` 標頭），以維持即時聊天、終端串流與通知運作。
4. **保留轉發標頭**（`Host`、`X-Forwarded-Proto: https` 與 `X-Forwarded-For`），讓 Oysterun 執行精準來源驗證並正確設定 `Secure` Cookie。
5. **不要將 `/health` 重新導向（`30x`）**；Oysterun 內建的連線測試會拒絕重導向，並透過單次加密驗證權杖直接確認目標指向這台 Host。

> 若只在區網或私有網路（例如 LAN 或 Tailscale 固定位址 `http://<your-ip>:8802`）使用固定 IP，可直接輸入 `http://` 網址。產生手機配對 QR 或以密碼登入時，Oysterun 會跳出明確的安全確認視窗提醒未加密 HTTP 風險。

## 在 Oysterun 中設定 {#configure-in-oysterun}

### 方法 A：透過 Host Preferences {#configure-host-preferences}

1. 開啟 **Host Preferences → Connection & QR**。
2. 展開 **Self-Hosted HTTPS Domain / Fixed IP**。
3. 開啟 **Enable Self-Hosted Access**，填入 **Dashboard HTTPS URL**（與選填的 **Websites HTTPS URL**）。
4. 點擊 **Save**，設定會立即生效，不需重啟 Host。
5. 點擊 **Test Connection**，端對端驗證 DNS、TLS、反向代理轉發與 Host 身分。
6. 點擊 **Generate Pairing QR**，直接配對 iPhone 或 Android App。

### 方法 B：透過命令列（CLI） {#configure-cli}

隨時可在 Host 終端機設定或測試：

```bash
oysterun self-hosted set --url https://oysterun.example.com --sites-url https://sites.example.com
oysterun self-hosted test
oysterun show-qr
```

執行 `oysterun setup` 時也可直接帶入 `--self-hosted-url`、`--self-hosted-sites-url` 與 `--test-self-hosted`。

## 與 Managed Tunnel 同時使用 {#dual-mode}

自架遠端連線與 Managed Tunnel 彼此獨立：

- 關閉 **Self-Hosted Access** 或點擊 **Clear** 會立即拒絕該自架網域的新連線與既有連線，不影響本機連線與 Managed Tunnel。
- 同時啟用 **Managed Tunnel** 與 **Self-Hosted Access** 時，**Connection & QR** 會顯示 **Default URL for Agent links** 與 **Pairing QR target**，讓你決定 Agent 連結與配對 QR 優先使用哪一個網址。
- 透過 **Websites HTTPS URL** 存取的分享網站不計入每月的 Managed Relay 網站流量額度。

## Test Connection 常見診斷 {#troubleshooting}

| 錯誤類型 | 代表意義 |
|---|---|
| **TLS / 憑證錯誤** | 反向代理的憑證不受信任、已過期，或與網域名稱不符。 |
| **拒絕重新導向（`30x`）** | 反向代理將 `/health` 重導向，而未直接轉發到 Oysterun。 |
| **指向錯誤的 Host 或介面** | 網址連到其他服務，或將 Dashboard 網域轉到 `8803`（或把 Websites 網域轉到 `8802`）。請確認 Dashboard 指向 `8802`、Websites 指向 `8803`。 |
| **逾時或無法連線** | DNS、防火牆或反向代理的上游設定無法連通這台 Host。 |
