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

請優先選擇 **Default Browse Root**（專案根目錄）底下第一層、且內含 `.oysterun` 目錄的專案資料夾（例如根目錄是 `Projects` 時選 `Projects/Sales`）。**Scheduler**（排程）與 **Oysterun Website**（網站）不適用更深層的資料夾（如 `Projects/Sales/Reports`），且 **Scheduler** 另外要求該資料夾已有 `.oysterun`。至於 **Oysterun Skills** 的 **Update all**，會掃描 **Default Browse Root** 下的第一層資料夾以及其下的執行中與歷史 Session 資料夾（含較深層目錄），但只更新已安裝、可辨識、未自行修改且過期的副本。

1. 在銷售資料夾開一個 Session。練習時可用空資料夾，放一份 CSV，內含同幣別的兩筆銷售，日期均為當地時區的昨天，金額分別是 `12` 和 `8`。讓 Host 保持開機。
2. 確認資料夾與時區。將下列提示貼進 Oysterun Session 一次，建立每天的排程並試跑一次。若助手已完成建立與試跑，直接到第 3 步。

```prompt
/oysterun_scheduler_skill 每天早上 9 點，整理昨天的銷售並寄 Mail 報告給我。請確認銷售資料夾與時區，送到 Oysterun Mail 並試跑一次。 https://oysterun.com/guides/schedule-a-daily-mail-report/zh/index.html
```

3. 開 **OYSTERUN → Scheduler**，找到已啟用的 09:00 工作，從該工作的 **⋯ → Runs / Logs** 選取帶有 **Log** 的試跑紀錄，閱讀日誌，確認結果或錯誤原因。
4. 手機登入同一台 Host，開 **>| → Mail → Inbox**，點新報告，確認日期是昨天、合計為 **20**。

![Scheduler](media/sched-3-result.webp "Scheduler 顯示已啟用的每日工作。")

[觀看 Mail 操作示範](/getting-started/install/zh/index.html#first-mail-report)
