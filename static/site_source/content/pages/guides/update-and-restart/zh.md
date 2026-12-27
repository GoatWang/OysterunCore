---
title: 更新並重新啟動 Oysterun
description: 如何檢查並安裝 Oysterun 更新，以及在更新失敗時復原？
section: guides
group: your-host
order: 7
features: [host-update, update-recovery]
sources:
  - desktop/macos/OysterunHostApp/main.swift
  - bin/oysterun.mjs
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - dev/client/web-chat/src/oysterun/OysterunLifecycleOverlay.tsx
  - host-service/update-memory-preflight.mjs
  - host-service/host-lifecycle-recovery.mjs
screens:
  - { screen: "Host Preferences", section: "Update", heading: "before-update", order: 30 }
  - { screen: "Host Preferences", section: "Update", heading: "update-restart", order: 30 }
product_version: 1.6.0-beta.42
updated: 2026-12-25
---

請依安裝方式選擇更新途徑。

- **Mac 應用程式（.dmg）與 macOS 官方腳本（共用獨立 Core）** — 兩種方式共用該 macOS 帳號的獨立 Core（`~/Library/Application Support/Oysterun/Core/`）。日常請到 **Host Preferences → Update**（或在 **Oysterun Host.app** 選單列點選 **Update Available**）更新獨立 Core，不會改寫已簽署的 App 套件。
- **終端機安裝（Linux／CLI/npm）** — 到 **Host Preferences → Update** 更新 Host 套件。也可以在終端機執行 `oysterun service:update --channel latest` 更新正式版，或用 `oysterun service:update --channel beta` 更新測試版。

## 必要時透過 Finder 替換 Oysterun Host.app {#macos-finder-replace}

僅當系統明確提示需要替換 Applications 內的 `Oysterun Host.app` 且需要 macOS 管理員授權時，才依下列步驟操作：

1. 確認目前執行中的 Core 與工具位於獨立的 `~/Library/Application Support/Oysterun/Core/`、無其他 macOS 帳號占用，且沒有進行中的更新或復原（若舊版仍從 App 套件內執行，請改看下方[舊版 macOS 安裝遷移指南](#macos-legacy-migration)）。
2. 在選單列選擇 **Quit Oysterun App（`⌘Q`）**，只退出選單列介面並讓獨立 Core 持續運作。
3. 開啟已驗簽的 `.dmg` 映像檔，將 **Oysterun Host.app** 拖曳至原本的 Applications 位置並選擇**取代**，管理員認證完全交由 macOS 系統視窗完成。
4. 退出映像檔後從 Applications 重開 **Oysterun Host.app**，核對新版 App 版本、簽章，並確認接回同一個執行中的 Core 與 Host 身分。

## 舊版 macOS 安裝遷移指南（Agent Migration Guide） {#macos-legacy-migration}

若舊版 macOS Host 仍從舊 `Oysterun Host.app` 內或舊 npm prefix 執行，切換到共用獨立 Core 時請保留原資料根（預設 `~/.oysterun` 或自訂設定根）、原 Host 身分與原有登入自啟動偏好：

1. **先做唯讀盤點：** 從待停 Host 以外的獨立終端或 Agent 記錄 macOS 帳號、資料根、`local_host_id`、已載入的 LaunchAgent（`launchctl print`）、實際埠、Session、排程與原有登入啟動偏好（不以當下是否運行推定，也不因舊版缺欄位套用新裝預設值）。
2. **安全停機並建立一致備份：** 依官方流程停機並核實資料庫無持有者後，建立涵蓋 Matrix、工具事件、`oysterun.sqlite`（Scheduler）、搜尋快取、附件、外置媒體、設定與服務定義的一致備份（不可在運行中只複製主檔或硬套舊 WAL/SHM）。
3. **只切換一次並驗收：** 使用同帳號與原資料根部署共用獨立 Core，不得重設或重新註冊 Host。核對 App、CLI 與登入服務解析到同一份 Core 版本與 `local_host_id`，並確認 `status=ok`、`host_local_ready=true`，再逐項核對既有 Session、歷史、附件、排程與遠端連線。若退版時資料不相容，應拒絕不安全回退並保留現有資料與診斷。

## 更新前先檢查 {#before-update}

1. 在 **OYSTERUN** 選 **Host Preferences**（Host 的設定頁）；手機版先用左上角 **>|** 打開側邊抽屜。
2. 打開 **Update**，再選 **Check for updates**。

畫面會顯示 **Current Version**、**Newest Version**，以及是否有更新。

| Mac 或 Ubuntu Host 需要 | |
|---|---|
| 更新時的可用硬碟空間 | 至少保留約 2 GB |
| 處理器 | 至少 1 個處理器核心（畫面或規格可能寫作 vCPU） |
| 記憶體 | 2 GB；或 1 GB 記憶體加上約 2 GB 的 Linux 交換空間 |

若記憶體檢查失敗，請看 [Linux 交換空間步驟](/getting-started/install/zh/index.html#add-linux-swap)。

## Update & Restart {#update-restart}

1. 有新版本時，選 **Update & Restart**。
2. 核對版本，再選 **Confirm Update & Restart**。
3. 請保持頁面開啟。進度視窗會依序顯示套件檢查、安裝、重新啟動倒數、重新連線和最後結果。
4. 頁面重新連線後，確認 Oysterun 顯示 Host 已連線。

| 重新啟動後 | |
|---|---|
| 重新啟動前開著的 **Session**（你和 AI（人工智慧）在某個專案資料夾裡的工作對話） | 會恢復 |
| 當時正在執行的回覆、終端機指令、**Loop**（定時重複送出同一段請求的功能）或 **Scheduler**（在設定的時間自動執行工作的功能） | 會中斷，而且不會自動重做 |

若只要重新啟動相同版本，請看[重新啟動 Host](/guides/restart-host/zh/index.html)。

<details>
<summary>更多說明</summary>

如果新 Host 無法正常啟動，Oysterun 會自動嘗試回到先前可用的套件。若畫面要求你處理，請使用顯示的按鈕，例如 **Restore and restart**。

需要聯絡 Oysterun 支援時，可選 **Download diagnostic summary** 下載診斷摘要；分享前先檢查，絕對不要加入密碼或登入權杖。

</details>
