---
title: 認識 Oysterun
description: 找到側邊欄、OYSTERUN 工具、執行中的 Sessions（工作對話）、手機抽屜和鍵盤快捷鍵。
section: guides
group: screen
order: 1
features: [sidebar, function-tiles, running-sessions, keyboard-shortcuts]
sources:
  - dev/client/web-chat/src/oysterun/OysterunSidebarFunctionBlock.tsx
  - dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx
  - dev/client/web-chat/src/oysterun/OysterunShortcutReference.tsx
  - dev/client/web-chat/src/oysterun/OysterunShortcutController.tsx
screens:
  - { screen: "Sidebar", section: "Header", heading: "sidebar-header-controls", order: 5 }
  - { screen: "Sidebar", section: "OYSTERUN", heading: "oysterun-tools", order: 10 }
  - { screen: "Sidebar", section: "Running Sessions", heading: "running-sessions", order: 20 }
  - { screen: "Phone drawer", section: "OYSTERUN", heading: "phone-drawer", order: 10 }
  - { screen: "Keyboard Shortcuts", section: "Command palette", heading: "keyboard-shortcuts", order: 10 }
product_version: 1.6.0-beta.55
updated: 2026-12-25
---

認識 Oysterun 畫面：側邊欄的工具、你的 **Session**（你和 AI（人工智慧）在專案資料夾裡的工作對話），以及鍵盤快捷鍵。

登入後，Oysterun 會打開上次的 Session；還沒有任何 Session 時，則會顯示 **No sessions yet**。電腦版會一直顯示側邊欄；手機版按左上角 **>|** 開關，打開放有相同內容的側邊抽屜。側邊欄也能打開 **Host**（你自己電腦或伺服器上執行的 Oysterun 服務）的設定。

![Oysterun 側邊欄上方的回報問題、通知鈴鐺、重新整理和關閉圖示](media/sessions-screen.webp "在側邊欄的 Running Sessions 選擇 Session，右側就會顯示對話。")

## 使用側邊欄頂部工具列 {#sidebar-header-controls}

側邊欄右上角（電腦側邊欄與手機抽屜皆相同）排列四個快速圖示：

- **Report a Bug（Bug 圖示，位於鈴鐺左側）**：開啟 App 內 Bug 回報表單並支援單一自動儲存草稿。當圖示右上亮起暖棕色小圓點時，代表你有一份未送出或由 Agent 起草完成的草稿待檢視。詳見[在 Oysterun App 內回報 Bug](/guides/report-a-bug/zh/index.html)。
- **通知歷史（鈴鐺）**：檢視近期 Host 通知與回報追蹤編號。
- **重新整理**：刷新 Session 清單。
- **關閉**：收合側邊欄或手機抽屜。

## 打開 Oysterun 工具 {#oysterun-tools}

在 **OYSTERUN** 下，依照要做的事選功能磚：

| 功能磚 | 打開 |
|---|---|
| **New Session** | 開始新對話 |
| **Explorer** | 資料夾和檔案 |
| **Full Text Search** | 搜尋訊息 |
| **Scheduler** | 排程工作 |
| **Mail** | Inbox（收件匣）裡的報告 |
| **Web** | Oysterun Websites（網站） |
| **Host Preferences** | Host 的設定頁 |
| **Terminal** | Host 的終端機 |
| **Usage** | **Plan limit**（AI 方案額度）、**Token Usage Statistics**（AI 處理文字的計量單位 Token 用量統計）、**Tunnel Traffic**（連線流量）與 **Machine**（電腦資源狀態） |

你選的工具會在主要區域打開，側邊欄仍會保留。

## 回到執行中的 Session {#running-sessions}

電腦版側邊欄的 **Running Sessions**（執行中的對話）會列出仍在執行的 Sessions；手機版先按左上角 **>|** 打開側邊抽屜。

| 要打開 | 這樣做 |
|---|---|
| 執行中的對話 | 點該列 |
| 已停止的對話 | 展開 **Stopped**，打開該列的 **⋯** 選單，再選 **Resume Chat**（繼續對話） |

## 在手機打開側邊抽屜 {#phone-drawer}

1. 點左上角 **>|** 開關。抽屜裡有和電腦側邊欄相同的 **OYSTERUN** 功能磚與 **Running Sessions**。
2. 選一項後，抽屜會關閉並打開該頁面。

## 使用鍵盤快捷鍵 {#keyboard-shortcuts}

| 想做的事 | Mac | Windows/Linux |
|---|---|---|
| 切換 Session：輸入幾個字，再按 Enter | **⌘P** | **Ctrl+P** |
| 聚焦 Session 清單，用 ↑ ↓ 移動、按 Enter 打開（macOS 可用 **⌘↑ ⌘↓** 跳到第一或最後一項） | **⌘⇧E** | **Ctrl+Shift+E** |
| 打開指令選單，再搜尋 **Open New Session**、**Open Host Preferences** 或 **Open Usage** 等操作 | **⌘⇧P** | **Ctrl+Shift+P** |
| 打開 Full Text Search（全文搜尋） | **⌘⇧F** | **Ctrl+Shift+F** |
| 顯示或隱藏 Session 清單 | **⌘B** | **Ctrl+B** |
| 聚焦訊息，用 ↑ ↓ 移動、J K 捲動（macOS 可用 **⌥↑ ⌥↓** 在完成的回覆之間跳轉） | **⌘1** | **Ctrl+1** |
| 聚焦訊息框；⇧Enter 換行，Esc 離開 | **⌃&#96;** | **Ctrl+&#96;** |
| 打開完整的 **Keyboard Shortcuts**（鍵盤快捷鍵）說明 | **⌘/** | **Ctrl+/** |

也可以選 OYSTERUN 功能磚下方的 **Keyboard shortcuts**；說明表只會顯示目前畫面可以使用的快捷鍵。

![有旁白的完整示範：鍵盤快捷鍵](media/shortcuts-zh-narrated.mp4 "有旁白的完整示範：鍵盤快捷鍵")

下面每段短片示範表格裡的一列。

![用 ⌘P 切換 Session](media/shortcut-switch-session.mp4 "用 ⌘P 切換 Session")

![用 ⌘⇧E、↑ ↓ 和 Enter 在 Session 清單移動](media/shortcut-session-list.mp4 "用 ⌘⇧E、↑ ↓ 和 Enter 在 Session 清單移動")

![用 ⌘⇧P 從指令選單執行操作](media/shortcut-command-palette.mp4 "用 ⌘⇧P 從指令選單執行操作")

![用 ⌘⇧F 打開全文搜尋](media/shortcut-full-text-search.mp4 "用 ⌘⇧F 打開全文搜尋")

![用 ⌘B 隱藏和顯示 Session 清單](media/shortcut-session-list-toggle.mp4 "用 ⌘B 隱藏和顯示 Session 清單")

![用 ⌘1、↑ ↓、J K 和 ⌥↑ ⌥↓ 瀏覽訊息](media/shortcut-messages.mp4 "用 ⌘1、↑ ↓、J K 和 ⌥↑ ⌥↓ 瀏覽訊息")

![用 ⌃`、⇧Enter 和 Esc 在訊息框輸入](media/shortcut-message-box.mp4 "用 ⌃`、⇧Enter 和 Esc 在訊息框輸入")

![用 ⌘/ 打開快捷鍵列表](media/shortcut-shortcut-list.mp4 "用 ⌘/ 打開快捷鍵列表")
