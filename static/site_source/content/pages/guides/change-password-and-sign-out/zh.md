---
title: 更改密碼與登出
description: 如何更改 Host 密碼，或從一個瀏覽器或手機應用程式（App）登出 Oysterun？
section: guides
group: your-host
order: 10
features: [host-password, sign-out]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/shared/sharedHostMenu.ts
  - dev/client/web-chat/src/oysterun/surfaces/utilities/StandaloneUtilitySurfaces.tsx
screens:
  - { screen: "Sidebar", section: "Account menu", heading: "change-password" }
  - { screen: "Sidebar", section: "Account menu", heading: "sign-out" }
product_version: 1.6.0-beta.42
updated: 2026-11-17
---

更改 **Host**（你自己電腦或伺服器上執行的 Oysterun 服務）密碼，或讓這個瀏覽器或手機應用程式（**App**）登出。Host 密碼保護你在瀏覽器和 App 裡的 Oysterun。

## 更改密碼 {#change-password}

更改密碼會讓現有的瀏覽器和 App 連線登出，所以繼續前先準備好新密碼。

1. 打開側邊欄上方的 **☰** 帳號選單，再選 **Change Password**（更改密碼）。手機版先用左上角 **>|** 打開側邊抽屜。Mac 也可按 **⌘⇧P** 打開指令選單，再選 **Change Password**。

![側邊欄上方的 ☰ 帳號選單，展開後顯示 Change Password 與 Logout。](media/account-menu-change-password.webp "點擊側邊欄左上角的 ☰，即可選擇 Change Password 或 Logout。"){.small}

2. 在 **Current Password** 輸入目前使用的密碼。
3. 在 **New Password** 輸入新密碼。
4. 在 **Confirm New Password** 再輸入一次。
5. 選 **Change Password**。

![Change Password 表單。](media/change-password-form.webp "輸入目前密碼，再輸入並確認新密碼。")

成功時會出現登入畫面。接著在每個瀏覽器和 App 用新密碼重新登入。

絕對不要分享密碼，也不要把密碼放進截圖、訊息或診斷檔案。

<details>
<summary>更多說明</summary>

| 問題 | 怎麼做 |
|---|---|
| 表單不接受目前密碼 | 先確認你打開的是正確的 Host，再重新輸入目前密碼 |
| 兩次輸入的新密碼不同 | 重新輸入兩欄 |

</details>

## 登出 {#sign-out}

1. 打開側邊欄上方的 **☰** 帳號選單。手機版先用 **>|** 打開側邊抽屜。
2. 選 **Logout**（登出）。

這只會讓目前這個瀏覽器或 App 登出；不會停止 Host，也不會停止其他 **Sessions**（工作對話）。成功時會出現登入畫面。之後可用 Host 網址和密碼再次登入。
