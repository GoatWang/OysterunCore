---
title: 了解中繼流量與連線路徑（Bootstrap、STUN Direct 與 TURN）
description: Bootstrap、STUN Direct 與 TURN 三條連線路徑怎麼運作？哪些流量會計入每月的 Managed Relay Usage？
section: guides
group: remote-access
order: 6
features: [managed-connectivity, managed-relay-usage]
sources:
  - dev/client/web-chat/src/oysterun/oysterunTrafficLimit.ts
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/settings/managedRelayUsageText.ts
screens:
  - { screen: "Host Preferences", section: "Connection & QR", heading: "how-usage-is-counted", order: 12 }
  - { screen: "Usage", section: "Tunnel Traffic", heading: "how-usage-is-counted", order: 21 }
product_version: 1.6.0-beta.61
updated: 2026-12-25
---

新設定的 Host（在你電腦上執行的 Oysterun 服務）預設為 **Local only**（僅限本機）。設定時要啟用遠端連線，須綁定已驗證的 Apple 或 Google 帳號。先前已啟用遠端連線的 Host，即使尚未綁定，仍可沿用原有連線。

在 **Host Preferences → Connection & QR** 關閉 **Remote Access** 會保留帳號綁定。連不上時，先[檢查連線狀態](/guides/check-connection/zh/index.html#check-status)。

![手機／瀏覽器與 Oysterun Host 之間的 Bootstrap、STUN Direct 與 TURN 三條路徑示意圖](media/paths-zh.webp "Oysterun 會優先從 Bootstrap 升級到加密的 STUN Direct 點對點直連，僅在嚴格防火牆阻擋時改走 TURN 中繼。")

## 三條連線路徑白話說明 {#three-paths}

1. **Bootstrap（初次載入，計入中繼流量）：** 打開 `*.tunnel.oysterun.com` 時的第一道入口，負責載入初始網頁並協助手機與電腦交換 WebRTC 握手資訊；只要 WebRTC 建立成功，日常對話與傳檔就會立刻升級離開 Bootstrap。
2. **STUN Direct（不扣中繼流量）：** 最優先採用的路徑。透過極輕量的 STUN 查詢，讓手機與你的電腦直接點對點加密連線（DTLS／WebRTC）。資料不經過 Oysterun 中繼伺服器，完全不計入每月中繼流量額度。
3. **TURN（計入中繼流量額度）：** 自動備援安全網。部分公司 Wi-Fi 或嚴格行動網路會阻擋點對點直連；此時 Oysterun 會自動改走加密的 TURN 中繼通道，協助維持連線。

## 中繼流量（Managed Relay Usage）怎麼計算 {#how-usage-is-counted}

| 連線路徑 | 是否經過 Oysterun 中繼伺服器 | 是否計入每月中繼流量額度 |
|---|---|---|
| **本機／區網（Local / LAN）** | 否 | 否 |
| **STUN Direct（WebRTC 點對點直連）** | 否（裝置間直接加密傳輸） | 否 |
| **Bootstrap** | 是（計算中繼伺服器出站流量） | 是 |
| **TURN** | 是（計算中繼伺服器出站流量） | 是 |

在 **Host Preferences → Connection & QR** 查看 **Managed Relay Usage**（中繼流量）。**Oysterun traffic** 計算主控台和聊天流量，**Site traffic** 計算分享出去的網站流量。兩者也可在 **Usage → Tunnel Traffic** 查看。

你透過 Tailscale 直接連到自己的電腦時，這段連線不占用 Oysterun 中繼額度。其他人打開你分享的公開網站時，若流量經過 Oysterun 中繼，仍會計入網站流量。

兩項額度都在每月 1 日 UTC 00:00 重設。若只有 **Site traffic** 用完，透過中繼開啟的網站會暫停服務，主控台仍可使用。

看到 **Oysterun traffic limit reached**（HTTP 429），表示這台 Host 本月的 Oysterun 中繼流量已用完。可在 Host 上開啟本機網址，或在同一區域網路使用直連網址。下個月額度重設後，再開啟遠端網址。

## 隱私與安全 {#privacy-and-security}

- 所有 Managed Tunnel 與 WebRTC 路徑皆全程加密傳輸（Bootstrap 採 HTTPS/TLS，STUN Direct 與 TURN 採 DTLS）。
- Oysterun 中繼端僅統計總位元組用量以控管額度，不會讀取或記錄你的對話內容、檔案或指令。

想看更深入的底層技術原理？請閱讀工程部落格專文：[深入拆解 Oysterun Managed Tunnel：Bootstrap、STUN、TURN、無縫切換實作，以及與 ngrok、Tailscale 的本質差異](https://oysterun.com/blog/how-oysterun-connects/zh/index.html)。
