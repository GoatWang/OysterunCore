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

- **Mac 應用程式（.dmg）** — 在 **Oysterun Host.app** 的選單列看到 **Update Available** 時，點選它開啟 **Update**。若應用程式提示重新安裝，請[下載 Mac 版](https://oysterun.com/download)（Apple Silicon，macOS 13 以上）。
- **終端機安裝（CLI/npm）** — 到 **Host Preferences → Update** 更新 Host 套件。也可以在終端機執行 `oysterun service:update --channel latest` 更新正式版，或用 `oysterun service:update --channel beta` 更新測試版。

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
