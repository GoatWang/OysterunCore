---
title: 選擇預設 AI 工具與 Session 模型
description: 如何在 Host Preferences 設定預設 AI 工具，並在 Session Setup 選擇或重新整理模型清單？
section: guides
group: your-host
order: 3
features: [provider-model-defaults]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Default Runtime", heading: "choose-default-model", order: 80 }
  - { screen: "Session Setup", section: "Model", heading: "refresh-model-list", order: 81 }
product_version: 1.6.0-beta.60
updated: 2026-12-19
---

在目前的 Oysterun 中，**預設 AI 工具（Default Runtime）** 是在 **Host Preferences** 設定，而 **要使用的模型（Model）與重新整理模型清單（↻）** 則是在建立新對話時的 **Session Setup** 畫面選擇。

## 選擇預設 AI 工具與模型 {#choose-default-model}

### 1. 設定預設的 AI 工具（Host Preferences） {#default-runtime}

1. 在側邊欄 **OYSTERUN** 選 **Host Preferences**（手機版先點左上角 **>|** 打開側邊抽屜）。
2. 在 **Default Runtime** 選擇新建 Session 預設使用的工具（**Claude**、**Codex**、**Grok**、**Antigravity** 或 **OpenCode**）。
3. 按 **Save** 儲存。

### 2. 為新對話選擇模型（Session Setup） {#session-model}

1. 在側邊欄點 **New Session** 打開 **Session Setup**。
2. 選擇 **Agent Runtime**（AI 工具）後，在 **Model** 下拉選單挑選這個對話要使用的模型（若有支援推理強度，也可一併設定）。
3. 啟動 Session；若對話進行中想換模型，也可直接在對話介面中切換（視該 Provider 支援而定）。

## 重新取得模型清單 {#refresh-model-list}

若 **Session Setup** 的 **Model** 清單是空的，或剛新增的模型尚未出現：

1. 在 **Session Setup** 的 Model 欄位旁點 **↻**（重新整理）按鈕。
2. 等清單載入完成後，再挑選想要的模型。

| 畫面顯示 | 怎麼做 |
|---|---|
| 清單更新並顯示可用模型 | 直接挑選模型並啟動 Session |
| **Not installed** | 先在本機安裝並登入該 AI 工具，再按 ↻ |
| **Update required** | 在 **Host Preferences** 點該工具旁的更新按鈕，再回到 Session Setup 按 ↻ |

<details>
<summary>更多說明</summary>

安裝或登入可依照[安裝並登入一個 Provider](/getting-started/install/zh/index.html#choose-provider)處理。

若重新取得仍失敗，請優先點側邊欄的 **Report a Bug**（Bug 圖示）或請 Agent 協助起草，直接送出可見錯誤給 Oysterun Cloud（見[在 Oysterun App 內回報 Bug](/guides/report-a-bug/zh/index.html)）；切勿附上密碼或登入權杖。

</details>
