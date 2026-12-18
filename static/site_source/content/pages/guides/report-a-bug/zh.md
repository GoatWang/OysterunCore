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
product_version: 1.6.0-beta.60
updated: 2026-12-18
---

直接在 Oysterun 側邊欄向 Oysterun Cloud 回報 Bug，附上截圖、螢幕錄影或日誌，或請 Agent 協作起草並交由你審閱後送出。

## 開啟 Report a Bug 視窗 {#open-report-form}

1. 在側邊欄標題列（手機版先點左上角 **>|** 打開側邊抽屜），點選通知鈴鐺左側的 **Report a Bug**（Bug 圖示）。
2. 填寫 **Title**（標題）、**Affected surface**（影響頁面）與 **What happened**（發生什麼問題）。
3. 視需要填寫 **Steps to reproduce**（重現步驟）、**Expected behavior**（預期行為）與 **Contact email**（預設空白，僅在需要後續聯繫時才主動輸入）。
4. 按下 **Submit Report**。送出成功後，頁頂通知會顯示追蹤編號（`BR-YYYYMMDD-XXXX`），並同步留存於側邊欄通知歷史鈴鐺。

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

你可以請任何 Session 使用 `oysterun-bug-report` Skill 協助起草報告。例如先在表單裡附上一張截圖、關閉視窗保留草稿，再對 Agent 說：

```prompt
請讀取我目前的 Oysterun Bug 草稿，幫我補上重現步驟和去敏後的重連日誌，然後打開 Report a Bug 視窗讓我確認後再送出。
```

Agent 會先讀取你現有的單一草稿、保留你原本的截圖、追加它上傳的證據檔（標註 **Agent**），並在開啟中的瀏覽器分頁直接彈窗交接（若當下沒開瀏覽器，則僅亮起側邊欄暖棕圓點而不打斷操作）。Agent 永遠無法代你自動送出 Bug 回報。

## 無法進入 App 時的備援方式 {#when-app-cannot-open}

如果安裝或啟動失敗導致完全無法開啟 Oysterun 畫面，請附上可見錯誤訊息與 Oysterun 版本，到 [GitHub Issues](https://github.com/GoatWang/OysterunCore/issues) 回報，且切勿附上密碼或登入權杖。
