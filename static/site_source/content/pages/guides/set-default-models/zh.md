---
title: 設定每個 AI 工具的預設模型
description: 如何選擇新 Claude、Codex、Grok、Antigravity 或 OpenCode Session（工作對話）預設使用的模型？
section: guides
group: your-host
order: 3
features: [provider-model-defaults]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Claude Runtime Defaults", heading: "choose-default-model", order: 80 }
  - { screen: "Host Preferences", section: "Claude Runtime Defaults", heading: "refresh-model-list", order: 80 }
  - { screen: "Host Preferences", section: "Codex Runtime Defaults", heading: "choose-default-model", order: 81 }
  - { screen: "Host Preferences", section: "Codex Runtime Defaults", heading: "refresh-model-list", order: 81 }
  - { screen: "Host Preferences", section: "Grok Runtime Defaults", heading: "choose-default-model", order: 82 }
  - { screen: "Host Preferences", section: "Grok Runtime Defaults", heading: "refresh-model-list", order: 82 }
  - { screen: "Host Preferences", section: "Antigravity Runtime Defaults", heading: "choose-default-model", order: 83 }
  - { screen: "Host Preferences", section: "Antigravity Runtime Defaults", heading: "refresh-model-list", order: 83 }
  - { screen: "Host Preferences", section: "OpenCode Runtime Defaults", heading: "choose-default-model", order: 84 }
  - { screen: "Host Preferences", section: "OpenCode Runtime Defaults", heading: "refresh-model-list", order: 84 }
product_version: 1.6.0-beta.42
updated: 2026-11-17
---

為每個 AI 工具選擇新 **Session**（你和 AI 在某個專案資料夾裡的工作對話）使用的模型。**AI**（人工智慧）模型是 AI 工具用來回答和工作的版本。

這項設定只用於新建的 Session，不會改變正在執行的 Session。這些設定屬於 **Host**（你自己電腦或伺服器上執行的 Oysterun 服務）。

![Codex Model 欄位和重新取得按鈕](media/default-model.webp "每個已安裝的 AI 工具都有 Model 欄位，以及重新取得模型清單的 ↻ 按鈕。")

## 選擇預設模型 {#choose-default-model}

1. 在 **OYSTERUN** 選 **Host Preferences**（Host 的設定頁）；手機版先用左上角 **>|** 打開側邊抽屜。
2. 找到相符的 **Runtime Defaults**（AI 工具執行程式的預設值）：**Claude**、**Codex**、**Grok**、**Antigravity** 或 **OpenCode**。
3. 在該區段的 **Model**（模型）欄位選擇要使用的模型。
4. 選 **Save**。

之後用這個 AI 工具建立新 Session 時，畫面會預先選好儲存的模型。每個你會使用的 AI 工具都可分別設定。

## 重新取得模型清單 {#refresh-model-list}

若清單是空的，或剛安裝的模型沒有出現：

1. 按 Model 欄位旁的 **↻** 按鈕。
2. 選好模型再儲存。

| 畫面顯示 | 怎麼做 |
|---|---|
| **Last successful refresh**（上次成功重新取得的時間）後面出現時間 | 已成功，Model 清單可以選擇 |
| **Not installed** | 先安裝並登入該 AI 工具，再按 ↻ |
| **Update required** | 先更新工具，再按 ↻ |

<details>
<summary>更多說明</summary>

安裝或登入可依照[安裝並登入一個 Provider（讓 AI 工具執行工作的服務）](/getting-started/install/zh/index.html#choose-provider)處理。

若重新取得仍失敗，請優先點側邊欄的 **Report a Bug**（Bug 圖示）或請 Agent 協助起草，直接送出可見錯誤給 Oysterun Cloud（見[在 Oysterun App 內回報 Bug](/guides/report-a-bug/zh/index.html)）；切勿附上密碼或登入權杖。

</details>
