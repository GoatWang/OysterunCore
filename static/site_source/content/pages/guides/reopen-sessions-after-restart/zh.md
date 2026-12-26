---
title: 重啟電腦自動重建 Session
description: 如何恢復先前的 Sessions（工作對話），並處理 Restoring 或 Restore failed 狀態？
section: guides
group: your-host
order: 9
features: [session-restore]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - dev/client/web-chat/src/oysterun/surfaces/sessions/SessionsSurface.tsx
  - host-service/server.mjs
screens:
  - { screen: "Host Preferences", section: "Session Workspace Restore", heading: "automatic-restore", order: 40 }
  - { screen: "Host Preferences", section: "Session Workspace Restore", heading: "manual-restore", order: 40 }
  - { screen: "Sidebar", section: "Stopped", heading: "restore-failed" }
product_version: 1.6.0-beta.42
updated: 2026-12-25
---

帶回 **Host**（你自己電腦或伺服器上執行的 Oysterun 服務）停止時仍開著的 **Session**（你和 AI（人工智慧）助手在某個專案資料夾裡的工作對話）。Oysterun 會重新打開 AI 工具裡的對話，但不會重做訊息或指令。

## 開啟或關閉自動恢復 {#automatic-restore}

1. 在 **OYSTERUN** 選 **Host Preferences**（Host 的設定頁）；手機版先用左上角 **>|** 打開側邊抽屜。
2. 打開 **Session Workspace Restore**。
3. 開啟或關閉 **Restore previous Sessions after restart**（自動恢復的開關）。
4. 儲存 Host Preferences。

![有旁白的示範影片：打開自動恢復](media/restore-toggle-zh-narrated.mp4 "影片示範如何開啟 Automatic restore 自動恢復開關；下方「手動恢復」截圖為現行手動恢復控制。")

開啟時，Host 回來後 Oysterun 會開始恢復。這段時間仍可使用側邊欄和打開其他對話。標示 **Restoring…** 的列還在啟動，請等待，不要重複建立 Session。

## 手動恢復 {#manual-restore}

1. 在同一區段展開 **Previous Sessions**（先前的對話清單）。
2. 可以針對單一對話按 **Restore**，或按 **Restore all** 一次恢復全部符合條件的對話。
3. 確認清單上顯示的恢復狀態與結果。

![Session Workspace Restore 顯示 Automatic restore 開關、展開的 Previous Sessions (2)、Restore all (2) 與逐列 Restore 按鈕](media/restore-controls.webp "開啟 Automatic restore，或展開 Previous Sessions (2) 按逐列 Restore 恢復單一 Session，或按 Restore all (2) 一次恢復所有可用的 Session。"){.small}

成功時，Session 會回到 **Running Sessions**，並保留對話紀錄。重新啟動時中斷的工作不會重做；繼續前先看最後一則完整回覆。

## 出現 Restore failed 時 {#restore-failed}

**Restore failed** 表示 Oysterun 無法重新打開這個 Session。

1. 打開失敗的列：電腦版先在側邊欄展開 **Stopped** 再打開該列；手機版先按左上角 **>|** 打開側邊抽屜。
2. 先修正畫面顯示的問題（見下表）。
3. 打開失敗列的 **⋯** 選單，選 **Resume Chat**（繼續對話）。

成功時，Session 會出現在 **Running Sessions**。

| 問題 | 處理方式 |
|---|---|
| 專案資料夾不存在 | **想延續原本的對話紀錄：** 請把原資料夾放回原本路徑，再點失敗列的 **⋯** 選單選 **Resume Chat**。**若原資料夾無法復原：** 請改從 **OYSTERUN** 選 **New Session**，在其他 **Start Folder** 另開一個新對話（這會建立新的對話歷史，不接續原對話；步驟見[建立第一個 Session](/getting-started/install/zh/index.html#first-session)）。 |
| AI 工具不存在或已登出 | 按[安裝並登入一個 Provider（讓 AI 工具執行工作的服務）](/getting-started/install/zh/index.html#choose-provider)的步驟處理，完成後再回失敗列點 **Resume Chat** |

檢查失敗的列之前，不要建立替代 Session，否則對話紀錄可能分散在兩個地方。
