---
title: "Usage 儀表板：查看 AI 額度、Token、流量與電腦資源"
description: 在同一個畫面查看各家 AI 方案剩餘額度、這台 Host 的 Token 統計、Tunnel 中繼流量與電腦負載。
section: guides
group: your-host
order: 5
features: [usage-dashboard, plan-limits, token-usage, tunnel-traffic, machine-stats]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/usage/UsageSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/usage/TunnelTraffic.tsx
  - dev/client/web-chat/src/oysterun/surfaces/usage/MachineStats.tsx
screens:
  - { screen: "Usage", section: "Plan Limits", heading: "plan-limits", order: 60 }
  - { screen: "Usage", section: "Token Usage Statistics", heading: "token-stats", order: 61 }
  - { screen: "Usage", section: "Tunnel Traffic", heading: "tunnel-traffic", order: 62 }
  - { screen: "Usage", section: "Machine", heading: "machine-stats", order: 63 }
product_version: 1.6.0-beta.60
updated: 2026-12-19
---

在側邊欄 **OYSTERUN** 點 **Usage**（手機版先點左上角 **>|** 打開側邊抽屜），就能在四個分頁裡一次查看 AI 方案剩餘額度、本機 Token 用量、遠端中繼流量與電腦資源狀態。

## AI 方案額度（Plan Limits） {#plan-limits}

查看 **Claude**、**Codex**、**Grok**、**Antigravity** 與 **OpenCode** 各家訂閱方案的目前使用百分比與下次重設倒數（例如 5 小時與 7 天額度視窗）。

- **額度範圍不同：** 這裡顯示的是**整個 Provider 帳號**的方案額度（包含你在 Oysterun 以外使用該帳號的用量）；下一頁的 **Token 用量統計** 則只計算這台 Host 上的 Oysterun 工作，兩邊數字不一定相同。
- 若使用 API key 登入或該 Provider 不提供額度查詢，卡片會直接說明原因。

## Token 用量統計（Token Usage Statistics） {#token-stats}

查看這台 Host 上由 Oysterun 執行的 Token 用量，可依時間區間（Today / Week / Month / Year）與不同 Provider、模型檢視分佈，方便掌握哪些專案或模型耗量最高。

## 遠端連線流量（Tunnel Traffic） {#tunnel-traffic}

查看遠端連線使用的中繼流量與剩餘額度。手機與電腦能直接建立 WebRTC 連線時，日常對話與傳檔不會消耗中繼額度；詳細計費與連線機制請見 [Managed Relay Usage](/guides/managed-relay-usage/zh/index.html)。

## 電腦資源（Machine） {#machine-stats}

查看這台 Host 的 CPU、記憶體與基本系統負載，方便在同時跑多個 Session 時確認電腦是否吃緊。

> 想開啟或關閉選用的「每日匿名使用次數統計」開關，請見[開啟或關閉使用次數統計](/guides/turn-usage-statistics-on-or-off/zh/index.html)。
