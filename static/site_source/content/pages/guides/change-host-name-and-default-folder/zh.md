---
title: 更改 Host 名稱和預設資料夾
description: 如何更改 Host（執行 Oysterun 的電腦）名稱，或改變 Oysterun 可以瀏覽的資料夾？
section: guides
group: your-host
order: 2
features: [host-display-name, default-browse-root]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
screens:
  - { screen: "Host Preferences", section: "Host Identity & Folder", heading: "change-host-name", order: 60 }
  - { screen: "Host Preferences", section: "Host Identity & Folder", heading: "change-default-folder", order: 60 }
product_version: 1.6.0-beta.42
updated: 2026-12-25
---

更改這台 **Host**（你自己電腦或伺服器上執行的 Oysterun 服務）的名稱，或 Oysterun 可以瀏覽的最上層資料夾。

兩項設定都在 **Host Preferences**（Host 的設定頁）→ **Host Identity & Folder**。電腦版在 **OYSTERUN** 選 **Host Preferences**；手機版先用左上角 **>|** 打開側邊抽屜。

![Host Identity & Folder 的 Host Display Name 和 Default Browse Root 欄位](media/host-name-and-default-folder.webp "點 ⓘ 查看專案資料夾位置會影響哪些功能。"){.small}

## 更改 Host 名稱 {#change-host-name}

1. 在 **Host Display Name** 輸入方便你辨認這台電腦的名稱。
2. 選 **Save**。

儲存成功後會顯示新名稱。這不會改變 Host 網址或現有 Sessions（工作對話）。

## 更改預設資料夾 {#change-default-folder}

**Default Browse Root**：Oysterun 可以瀏覽的最上層資料夾，你的專案資料夾都放在它底下。

只有放在 **Project Root**（**Default Browse Root**，專案根目錄）底下第一層的資料夾能使用 Oysterun Website（網站）、Scheduler（排程）和一鍵更新 Skill。例如根目錄是 `Projects`，請選 `Projects/Sales`，再下一層的 `Projects/Sales/Reports` 就無法使用這三項功能。

1. 在 **Default Browse Root** 輸入已存在的資料夾，或選資料夾按鈕再選擇。
2. 選 **Save**。

| 儲存後 | 會怎樣 |
|---|---|
| 之後選擇資料夾 | 從儲存的路徑開始 |
| 現有 Sessions | 保留各自的 **Start Folder**（這個工作對話使用的專案資料夾） |

<details>
<summary>更多說明</summary>

若 Oysterun 顯示資料夾必填或無法使用，請選已存在的資料夾後再儲存。

</details>
