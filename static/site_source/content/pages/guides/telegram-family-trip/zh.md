---
title: 用 Telegram 群組，讓全家一起問家裡的 AI
description: 把家族群組連到存有行程表與住宿資料的工作對話。
section: guides
group: conversations
order: 14
features: [telegram, allowed-users]
sources:
  - host-service/telegram-bridge.mjs
screens:
  - { screen: "Session Profile", section: "Telegram", heading: "steps" }
product_version: 1.6.0-beta.54
updated: 2026-12-13
---

把家族群組連到存有行程表與住宿資料的工作對話，讓任何家人在群組裡 `@機器人` 就能直接向你家裡的 AI 提問。

想請 AI 助手帶你操作？把這段提示貼給 Codex 或 Claude Code：

```prompt
請讀 https://oysterun.com/guides/telegram-family-trip/zh/index.html，一步一步帶我把家族 Telegram 群組連到旅遊 Session。先確認專案或 Session，密碼與權杖由我在對應介面私下輸入。若你不能操作 Oysterun，告訴我該按哪個控制項並等我確認。最後核對文中的驗收結果。
```

## 完整操作步驟 {#steps}

先在家裡電腦[安裝 Oysterun](/getting-started/install/zh/index.html)、[安裝並登入一個 Provider](/getting-started/install/zh/index.html#choose-provider)，再[開啟第一個 Session](/getting-started/install/zh/index.html#first-session)。

```step-player
{
  "title": "互動步驟語音教學（點擊「下一步」播放下一段示範）",
  "prevLabel": "← 上一步",
  "nextLabel": "下一步 →",
  "steps": [
    {
      "label": "① @BotFather 建 Bot",
      "video": "media/tg-step1-zh.mp4",
      "poster": "media/tg-step1-zh-poster.webp",
      "caption": "第一步：在 Telegram 打開官方 @BotFather，送出 /newbot 取名並設定結尾是 bot 的帳號，複製收到的 Bot Token。"
    },
    {
      "label": "② /mybots 關閉隱私",
      "video": "media/tg-step2-zh.mp4",
      "poster": "media/tg-step2-zh-poster.webp",
      "caption": "第二步：在 @BotFather 送出 /mybots → 點選你的機器人 → Bot Settings，確認 Allow Groups? 為開啟，再點 Group Privacy → Turn off 關閉隱私模式，最後把機器人加入家族群組。"
    },
    {
      "label": "③ 查 User ID 或填 .",
      "video": "media/tg-step3-zh.mp4",
      "poster": "media/tg-step3-zh-poster.webp",
      "caption": "第三步：設定 Allowed Users。最快是直接填一個半形句點「.」允許所有人；想只允許指定家人，就請大家開 @userinfobot 按 Start，把數字 ID 用逗號隔開填入。"
    },
    {
      "label": "④ 群組 @ 提問",
      "video": "media/tg-step4-zh.mp4",
      "poster": "media/tg-step4-zh-poster.webp",
      "caption": "第四步：在家族群組裡 @ 機器人提問，家裡電腦的 Oysterun Session 就會馬上根據行程表回覆。"
    }
  ]
}
```

1. **準備專案資料夾並啟動 Session**：建立旅遊資料夾，放進行程表、住宿資料（例如明天出發時間、天氣與附近商店）。在這個資料夾啟動 Session，並讓家裡電腦保持開機。
2. **在 @BotFather 建立機器人**：在 Telegram 搜尋並打開官方 **@BotFather**（帶藍色勾勾），送出 `/newbot`。先輸入顯示名稱（例如 `Trip Helper`），再輸入尚未使用、且結尾必須是 `bot` 的帳號（例如 `family_trip_helper_bot`）。收到 **Bot Token** 後請私下保存，不要貼進公開聊天室。
3. **開啟群組權限並加入群組**：
   - 在 **@BotFather** 送出 `/mybots` → 從清單點選剛剛建立的機器人 → 點 **Bot Settings**。
   - 點 **Allow Groups?** 確認為開啟狀態（若關閉則點 **Turn groups on**）。
   - 回到 `Bot Settings`，點 **Group Privacy**（預設為開啟）→ 按 **Turn off**，確認畫面顯示 **Privacy mode is disabled**（這樣機器人在群組裡才收得到訊息）。
   - 打開家族群組的成員列表 → **Add Members** → 依帳號把機器人加入群組。（如果機器人先前就已在群組內，關閉隱私模式後請先移除再重新加入。）
4. **設定允許提問的名單（Allowed Users，二選一）**：
   - **方式一（最快速）**：直接在 **Allowed Users** 填一個半形句點 **`.`**，代表允許所有能聯絡這支 Bot 的人（適合私人家庭群組或快速測試）。
   - **方式二（只允許指定家人）**：請每位家人在 Telegram 搜尋並打開 **@userinfobot**，點 **Start**，它會立刻回傳對方的數字 `Id`（例如 `123456789`）。也可以直接填家人的 Telegram 使用者名稱。把大家的 ID 或使用者名稱用逗號隔開填入（例如 `123456789, 987654321`）。名單外的訊息會被 Oysterun 靜默略過。
5. **在 Oysterun 開啟 Telegram 橋接**：
   - 切換到旅遊 Session，打開指令面板（Mac 按 **⌘⇧P**，Windows／Linux 按 **Ctrl+Shift+P**），選擇 **Open Session Profile**，往下找到 **Telegram** 區塊。
   - 打開 **Telegram enabled** 開關。
   - 在 **Bot Token** 私下貼上剛才從 `@BotFather` 取得的權杖。
   - 在 **Allowed Users** 填入 `.` 或用逗號分隔的家人 User ID。
   - 打開 **Save to .oysterun/config.json + local.json**（讓機密權杖與名單安全存進本機的 `local.json`），最後按 **Save**。
   - 若想先單獨測試發訊，可展開 **Test Send** 填入某位家人的數字 User ID 測試（`.` 只用於允許入站訊息，Test Send 需要明確的 User/Chat ID）。

![Session Profile 的 Telegram 設定畫面](media/telegram-settings.webp "Oysterun 真實介面：Session Profile → Telegram 設定區塊（範例數值）。")

6. **在家族群組驗證**：用允許名單上的帳號在群組裡 **`@你的機器人帳號`** 提問（或直接回覆機器人的訊息），例如「明天要幾點出發？」「附近有沒有超市？」。旅遊 Session 會收到問題並將回答送回群組。注意：在多人群組中，即使已關閉 BotFather 隱私模式，Oysterun 仍會要求點名 `@bot` 或回覆機器人才會觸發，避免打擾大家日常聊天。

<details>
<summary>給 Agent 的 CLI 操作</summary>

在旅遊 Session 中執行。由操作者私下設定環境變數，名單可為 `.` 或用逗號分隔的 User ID。

```sh
"$OYSTERUN_CLI_BIN" sessions telegram update --telegram-enabled true --telegram-bot-token "$TRIP_BOT_TOKEN" --telegram-allowed-users "$TRIP_FAMILY_USERS" --persist-config true --json
```

[BotFather 官方說明](https://core.telegram.org/bots/features#botfather)

</details>

需要助手帶你設定時，貼進 Oysterun Session：

```prompt
/oysterun_telegram_skill 一步步帶我把目前這個 Session 接到 Telegram 群組：先說明在 @BotFather 建 Bot 與用 /mybots 關閉 Group Privacy、確認 Allowed Users 要填 . 或 @userinfobot 的數字 ID，指引我在 Session Profile → Telegram 私下貼上 Bot Token 儲存，最後幫我檢查連線狀態並測試在群組 @ 機器人回覆。完整步驟參考：https://oysterun.com/guides/telegram-family-trip/zh/index.html
```
