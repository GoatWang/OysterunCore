---
title: 找出改動的訊息，引用給另一個 Agent 修正
description: 用檔名或關鍵字找到原始對話，透過 Copy Reference 把那則訊息精準交給另一個助手。
section: guides
group: conversations
order: 12
features: [full-text-search, message-reference]
sources:
  - dev/client/web-chat/src/app/features/room/message/MessageReferenceMenu.tsx
screens:
  - { screen: "Full Text Search", section: "Results", heading: "steps" }
product_version: 1.6.0-beta.42
updated: 2026-12-13
---

用檔名或關鍵字找到原始對話，再把那則訊息透過 **Copy Reference** 交給另一個助手，讓它直接讀取原始上下文、不必手動貼整段對話歷史。

想請 AI 助手帶你操作？把這段提示貼給 Codex 或 Claude Code：

```prompt
請讀 https://oysterun.com/guides/find-and-reference-a-message/zh/index.html，一步一步帶我找出原始訊息並引用給第二個 Session。先確認專案或 Session，密碼與權杖由我在對應介面私下輸入。若你不能操作 Oysterun，告訴我該按哪個控制項並等我確認。最後核對文中的驗收結果。
```

## 完整操作步驟 {#steps}

在家裡電腦[安裝 Oysterun](/getting-started/install/zh/index.html)、[安裝並登入一個 Provider](/getting-started/install/zh/index.html#choose-provider)，再[開啟第一個 Session](/getting-started/install/zh/index.html#first-session)。

```step-player
{
  "title": "互動步驟語音教學（點擊「下一步」或等播放結束自動接續）",
  "prevLabel": "← 上一步",
  "nextLabel": "下一步 →",
  "steps": [
    {
      "label": "① 全文搜尋 → Open",
      "video": "media/ref-step1-zh.mp4",
      "poster": "media/ref-step1-zh-poster.webp",
      "caption": "第一步：打開左側 Full Text Search，輸入關鍵字或檔名搜尋，找到原始對話裡的訊息後點 Open 直接跳過去。"
    },
    {
      "label": "② ⋯ → Copy Reference",
      "video": "media/ref-step2-zh.mp4",
      "poster": "media/ref-step2-zh-poster.webp",
      "caption": "第二步：在原始訊息上點 ⋯ 選單，選擇 Copy Reference，系統會自動複製專屬引用連結與讀取指引。"
    },
    {
      "label": "③ 貼進 Fixer 輸入框",
      "video": "media/ref-step3-zh.mp4",
      "poster": "media/ref-step3-zh-poster.webp",
      "caption": "第三步：切到另一個 Fixer 對話，把剛複製的引用貼進輸入框，在最底下補上你的問題再送出。"
    },
    {
      "label": "④ 自動讀取並回覆",
      "video": "media/ref-step4-zh.mp4",
      "poster": "media/ref-step4-zh-poster.webp",
      "caption": "第四步：Fixer 會自動透過 messages-around 讀取原始訊息並精準回覆，不用手動複製整段歷史。"
    }
  ]
}
```

1. 建立空的練習專案資料夾，在 **OYSTERUN → New Session** 的 **Session Setup** 選已安裝的工具和這個資料夾，將 Session 命名為 **Source**，按 **Start Session**。
2. 在 Source 送出「DEMO-ROBIN：驗收顏色是琥珀色。請只回 OK。」這則訊息存有下一個助手需要讀取的答案。
3. 再點 **New Session**，選同一個專案資料夾，命名為 **Fixer**，按 **Start Session**。暫時把輸入框留白。
4. 在側欄開 **Full Text Search**（手機先點 **>|**）。在 **Message Search** 輸入 `DEMO-ROBIN`，按 **Enter**。在 Source 的結果中，找到包含驗收顏色的原始訊息，按該筆的 **Open**。
5. 點原始訊息的 **⋯**（電腦也可按右鍵），選 **Copy Reference**。
6. 從 **Running Sessions** 切到 **Fixer**，貼上引用，加上「讀取所引用的訊息，告訴我驗收顏色」，送出。確認回覆包含「琥珀色」，而你在 Fixer 裡只提供了引用。實際修建置時，可在引用後附上錯誤並要求助手核對改動、執行建置。
