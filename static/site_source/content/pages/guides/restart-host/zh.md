---
title: 重新啟動 Host
description: 如何不安裝 Oysterun 更新，只重新啟動 Host（執行 Oysterun 的電腦服務）？
section: guides
group: your-host
order: 8
features: [host-restart]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - dev/client/web-chat/src/oysterun/OysterunLifecycleOverlay.tsx
screens:
  - { screen: "Host Preferences", section: "Connection & QR", heading: "restart-host", order: 10 }
product_version: 1.6.0-beta.42
updated: 2026-12-25
---

再次啟動目前安裝的 Oysterun 版本。這裡的 **Host**（你自己電腦或伺服器上執行的 Oysterun 服務）會再次啟動。

當時正在執行的回覆、終端機指令、**Loop**（定時重複送出同一段請求的功能）和 **Scheduler**（在設定的時間自動執行工作的功能）會中斷，而且不會自動重做。

## 重新啟動 Host {#restart-host}

1. 在 **OYSTERUN** 選 **Host Preferences**（Host 的設定頁）；手機版先用左上角 **>|** 打開側邊抽屜。再打開 **Connection & QR**（連線資訊區段）。
2. 先儲存尚未儲存的 Host Preferences 變更。
3. 等目前工作可以中斷時，選 **Restart Host**。重新啟動會立即開始。
4. 倒數時請保持頁面開啟。

![Connection & QR 裡的 Restart Host 按鈕](media/restart-host-control.webp "手動按 Restart Host 會建立重啟快照並優先嘗試恢復原先執行中的 Sessions（不會重播中斷的請求）。點 Connection & QR 旁的 ⓘ 查看說明。"){.small}

成功時，頁面會重新連線並顯示 Host 已連線。

- **手動按 Restart Host 後：** Oysterun 會建立重啟快照，重新啟動後優先嘗試恢復原本執行中的 Sessions（中斷的工作不會自動重做，請繼續前先確認最後一則回覆）。重連後請先查看 **Running Sessions**；若有個別未恢復的對話，再到 **Previous Sessions** 或 **Stopped** 處理，避免重複建立。
- **一般電腦重新開機（或沒有有效重啟快照的啟動）：** 這類啟動才會依 **Automatic restore**（自動恢復）開關決定是否自動恢復；若開關關閉，請至 **Previous Sessions** 手動恢復（見[重啟電腦自動重建 Session（手動恢復）](/guides/reopen-sessions-after-restart/zh/index.html#manual-restore)）。

<details>
<summary>更多說明</summary>

若沒有重新連線：

1. 先等倒數結束。
2. 在 Host 電腦上重新開啟 **Local address (this computer)**，預設為 `http://localhost:8802/app/sessions`。若從遠端連線，等 **Managed Tunnel Status** 顯示 **Ready** 再重新載入 **Oysterun Managed Endpoint**。啟用遠端連線後，可在 **Host Preferences → Connection & QR** 查看這兩個網址。
3. 若畫面出現復原控制項，請使用 **Download diagnostic summary**。

</details>
