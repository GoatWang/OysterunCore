---
title: 設定排程與 Mail 通知
description: 讓助手每天整理昨天的銷售，在手機的內建收件匣閱讀。
section: guides
group: automation
order: 13
features: [scheduler, mail]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - skills/oysterun-scheduler/SKILL.md
screens:
  - { screen: "Mail", section: "Inbox", heading: "steps" }
product_version: 1.6.0-beta.42
updated: 2026-12-25
---

讓助手每天整理昨天的銷售，在手機的內建收件匣閱讀。

想請 AI 助手帶你操作？把這段提示貼給 Codex 或 Claude Code：

```prompt
請讀 https://oysterun.com/guides/schedule-a-daily-mail-report/zh/index.html，一步一步帶我排程昨天的銷售報告並到 Oysterun Mail 核對。先確認專案或 Session，密碼與權杖由我在對應介面私下輸入。若你不能操作 Oysterun，告訴我該按哪個控制項並等我確認。最後核對文中的驗收結果。
```

## 完整操作步驟 {#steps}

在家裡電腦[安裝 Oysterun](/getting-started/install/zh/index.html)、[安裝並登入一個 Provider](/getting-started/install/zh/index.html#choose-provider)，再[開啟第一個 Session](/getting-started/install/zh/index.html#first-session)。

掃描器只會辨識 **Default Browse Root**（專案根目錄）下第一層且含有 `.oysterun` 的資料夾（例如根目錄是 `Projects` 時可辨識 `Projects/Sales`；更深層的 `Projects/Sales/Reports` 或尚未建立 `.oysterun` 的資料夾不會被 **Scheduler**（排程）與 **Oysterun Website**（網站）掃描器辨識）。隱藏的 `.oysterun` 目錄會在你於該第一層資料夾啟動過 Session 後自動建立；若尚未存在，請先用該資料夾開啟一次 **New Session**。至於 **Oysterun Skills** 的 **Update all**，會掃描 **Default Browse Root** 下的第一層資料夾以及其下的執行中與歷史 Session 資料夾（含較深層目錄），但只更新已安裝、可辨識、未自行修改且過期的副本。

1. 在銷售資料夾開一個 Session。練習時可在第一層建一個空資料夾，並存一份 CSV（逗號分隔的純文字表格，例如 `sales.csv`），內含當地時區「昨天」的兩筆同幣別銷售（請把下方日期換成你的昨天 `YYYY-MM-DD`）：

```text
date,amount,currency
2026-12-24,12,USD
2026-12-24,8,USD
```

讓 Host 保持開機。
2. 確認資料夾與時區。將下列提示貼進 Oysterun Session 一次，建立每天的排程並試跑一次。若助手已完成建立與試跑，直接到第 3 步。

```prompt
/oysterun_scheduler_skill 每天早上 9 點，整理昨天的銷售並寄 Mail 報告給我。請確認銷售資料夾與時區，送到 Oysterun Mail 並試跑一次。 https://oysterun.com/guides/schedule-a-daily-mail-report/zh/index.html
```

3. 開 **OYSTERUN → Scheduler**，找到已啟用的 09:00 工作，從該工作的 **⋯ → Runs / Logs** 選取帶有 **Log** 的試跑紀錄，閱讀日誌，確認結果或錯誤原因。若還沒看到紀錄，請先確認工作內容、時區以及助手是否已完成試跑，避免重複建立。
4. 手機登入同一台 Host（步驟見[用手機連線](/guides/connect-phone-again/zh/index.html)），開 **>| → Mail → Inbox**，點新報告，確認日期是昨天——若使用上方練習資料，合計應為 **20**（使用真實資料時，請對照你原本的 CSV 表格）。

![Scheduler](media/sched-3-result.webp "截圖呈現試跑前（No runs）的已啟用每日工作；第 2 步完成試跑後，請點 ⋯ → Runs / Logs 查看紀錄。")

[觀看 Mail 操作示範](/getting-started/install/zh/index.html#first-mail-report)
