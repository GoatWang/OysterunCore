---
title: 在 Oysterun App 內回報 Bug
description: 使用側邊欄 Bug 圖示、單一自動儲存草稿、單檔 25 MiB 附件、去敏診斷報告，或請 Agent 協助起草並彈窗審閱送出。
section: guides
group: troubleshooting
order: 1
features: [bug-report, single-draft, agent-bug-report-skill]
sources:
  - dev/client/web-chat/src/oysterun/OysterunBugReportModal.tsx
  - dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx
  - host-service/bug-report-store.mjs
screens:
  - { screen: "Sidebar", section: "Header", heading: "open-report-form", order: 10 }
  - { screen: "Report a Bug", section: "Single draft", heading: "auto-saved-draft", order: 20 }
  - { screen: "Report a Bug", section: "Attachments", heading: "attach-and-preview", order: 30 }
  - { screen: "Report a Bug", section: "Sanitized diagnostics", heading: "sanitized-diagnostics", order: 40 }
product_version: 1.6.0-beta.62
updated: 2026-12-27
---

直接在 Oysterun 側邊欄向 Oysterun Cloud 回報 Bug，附上截圖、螢幕錄影或日誌，或請 **Agent**（替你在專案資料夾裡工作的 AI 助手）協作起草，再由你本人審閱並按 **Submit Report**（送出回報）。

## 開啟 Report a Bug 視窗 {#open-report-form}

1. 在側邊欄標題列（手機版先點左上角 **>|** 打開側邊抽屜），點選通知鈴鐺左側的 **Report a Bug**（Bug 圖示）。無論 Host 為 **Remote Ready** 或 **Local only** 皆可使用（在 Local only 模式下送出時，系統只會按需註冊最小本機裝置識別碼，不會啟用 Managed Tunnel）。
2. 填寫 **Title**（標題）、**Affected surface**（影響頁面）與 **What happened**（發生什麼問題）。
3. 視需要填寫 **Steps to reproduce**（重現步驟）、**Expected behavior**（預期行為）與後續聯繫 Email：
   - **已綁定且具備帳號 Email 的 Host：** 介面預設勾選 **Include account email for follow-up**（`<email>`）。取消勾選即可匿名送出（不傳送任何 Email），或點下方的 **Use a different email** 改填其他聯絡信箱。
   - **Local only／未綁定 Host（或帳號未提供 Email）：** 維持原本的空白選填 **Contact email** 欄位，不填即為匿名送出。
4. 按下 **Submit Report**。送出成功後，頁頂通知會顯示追蹤編號（`BR-YYYYMMDD-XXXX`），並同步留存於側邊欄通知歷史鈴鐺。

![Oysterun 側邊欄標題列中的 Bug 圖示與暖棕色草稿提示點，位於通知鈴鐺左側。](media/sidebar-bug-icon.webp "Bug 圖示位於通知鈴鐺左側；右上角暖棕色小圓點表示目前有一份未送出的草稿。")

## 單一自動儲存草稿與 Clear {#auto-saved-draft}

你的 **Host**（執行 Oysterun 的電腦或伺服器）會統一維護 1 份自動儲存的單一草稿：

- 每次編輯文字或增刪附件都會自動儲存至本機 Host，並在表單底部顯示 **✓ Draft saved**。
- 按右上角 **×**、**Esc** 或點擊背景關閉視窗時，草稿與已上傳附件會靜默保留，並在側邊欄 Bug 圖示右上角亮起柔和暖棕色小圓點，方便你先去補截圖再回來續寫。
- 草稿會一直保留到送出成功或按下標題列右上角的 **Clear** 清空為止。

## 上傳附件與整列點擊預覽 {#attach-and-preview}

- 每筆報告最多可附 **5 個檔案**，**單檔上限 25 MiB**、**總計上限 50 MiB**。
- 支援格式：圖片（`.png`、`.jpg`、`.webp`）、螢幕錄影（`.mp4`、`.mov`、`.webm`）與純文字／日誌（`.log`、`.txt`、`.json`、`.md`）。
- 上傳進度條只顯示在上傳中的檔案列本身，可按該列右側 **×** 單獨取消；上傳完成前 **Submit Report** 會維持停用。
- 點擊任一已上傳檔案列或 `diagnostics-summary.json` 即可開啟預覽層檢視內容，按 **Esc**、**×** 或 **Back to Bug Report** 返回表單，所有未送出的編輯都會完整保留。

## 檢視自動去敏診斷報告 {#sanitized-diagnostics}

勾選 **Include sanitized diagnostic report** 時，系統會附上採白名單生成的 `diagnostics-summary.json`，內容僅包含 Host 版本、作業系統與架構、Node 主版本、連線路徑類別、去識別化路由樣板、視窗與瀏覽器大類，以及近期去敏錯誤碼摘要。

它絕不包含聊天內容、Prompt、本機檔案路徑、原始碼、密碼、Token 或自動抓取的 Email。送出前可隨時點擊 `diagnostics-summary.json` 逐行核對。

## 與 Agent 協作起草 {#draft-with-an-agent}

1. *（選用）* 先在側邊欄通知鈴鐺左側點 **Report a Bug**（Bug 圖示；手機版先按左上角 **>|** 打開側邊抽屜），附上想保留的截圖，再按 **×** 或 **Esc** 關閉視窗以存進單一草稿。
2. 打開側邊欄（手機版先點左上角 **>|**）。如果遇到問題的那個 **Session**（一個 Agent 在某個專案資料夾裡的工作對話）還在執行，請在 **Running Sessions**（進行中的對話）下點回它；若改在其他 Session 發問，請補充當時的畫面、操作步驟與可見錯誤訊息。
3. 把下方要求貼到該對話底部的 **Send a message...**（訊息輸入框），再按傳送圖示（**Send message**）。`/oysterun_bug_report_skill` 是內建 **Skill**（給 AI 助手用的具名技能）的快捷指令（輸入 `/` 可查看包含 `/oysterun_bug_report_skill` 在內的現有快捷指令，也可直接以 `oysterun-bug-report` 稱呼）。按傳送只會把要求送給 AI 助手，**不會**送出 Bug 回報；你仍須在 **Report a Bug** 視窗核對後按 **Submit Report** 送出。

```prompt
/oysterun_bug_report_skill 幫我起草這段對話裡遇到問題的 Bug 回報（如果我是在另一段對話發問，請依我下方補充的說明整理）。請先讀取我目前的 Bug 草稿以保留我已附上的截圖，補上清楚的重現步驟、預期行為，以及可用的去敏日誌，再打開 Report a Bug 視窗讓我本人核對並按 Submit Report 送出。完整指南：https://oysterun.com/guides/report-a-bug/zh/index.html
```

4. AI 助手（Agent）會依 `/oysterun_bug_report_skill`（內建 `oysterun-bug-report` Skill）先讀取你現有的單一草稿、保留你原本的截圖、寫入重現步驟與該環境可取得之去敏證據（附件列標註 **Agent**），並嘗試在開啟中的瀏覽器分頁彈出 **Report a Bug** 視窗。Agent 永遠無法代你自動送出 Bug 回報，只有你本人按下 **Submit Report** 才會送件。
5. 若 Agent 回覆完畢卻未自動彈出視窗，請打開側邊欄（手機版先點 **>|**），點選通知鈴鐺左側的 **Report a Bug** 圖示（留意右上角暖棕色草稿提示點）檢查草稿。如果視窗裡仍無 Agent 草稿或內容未更新，請回對話查看 Agent 最後一則回覆是否有錯誤或追問，也可以直接在 **Report a Bug** 自行補寫欄位並按 **Submit Report** 送出。

![Report a Bug 視窗清晰局部畫面，顯示 Drafted by Agent 標籤、標註 Agent 的附件與使用者截圖、已勾選的去敏診斷報告、Draft saved 狀態與 Submit Report 送出按鈕。](media/report-bug-dialog-review.png "審閱 Agent 整理的草稿、核對附件上的 Agent 標記，點擊任一附件或 diagnostics-summary.json 預覽內容，確認無誤後由你按 Submit Report 送出。點圖開啟原圖，必要時再放大。")

<details>
<summary>檢視完整桌機畫面</summary>

![Oysterun 完整桌機畫面，側邊欄 Bug 圖示旁開啟 Report a Bug 視窗。](media/report-bug-dialog.webp "完整桌機畫面：同時顯示側邊欄帶草稿圓點的 Bug 圖示與開啟中的 Report a Bug 視窗。點圖開啟原圖，必要時再放大。")

</details>

## 無法進入 App 時的備援方式 {#when-app-cannot-open}

如果安裝或啟動失敗導致完全無法開啟 Oysterun 畫面，請附上可見錯誤訊息與 Oysterun 版本，到 [GitHub Issues](https://github.com/GoatWang/OysterunCore/issues) 回報，且切勿附上密碼或登入權杖。
