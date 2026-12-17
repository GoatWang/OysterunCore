---
title: Let the family ask your home AI in a Telegram group
description: Connect a private family group to the agent with your itinerary and hotel notes.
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

Connect a private family group to the agent with your itinerary and hotel notes so anyone in the group can `@mention` the bot and get answers from your home computer.

Want your AI agent to guide you? Paste this prompt into Codex or Claude Code:

```prompt
Open https://oysterun.com/guides/telegram-family-trip/en/index.html and help me connect my family Telegram group to the trip Session, one step at a time. Ask which project or Session I want. Have me enter private credentials in their own app. If you cannot operate Oysterun, tell me which control to choose and wait for my result. Finish by checking the result described there.
```

## Complete setup {#steps}

On the home computer, [install Oysterun](/getting-started/install/en/index.html), [install and sign in to a provider](/getting-started/install/en/index.html#choose-provider), then [start your first Session](/getting-started/install/en/index.html#first-session).

```step-player
{
  "title": "Interactive narrated walkthrough (click Next step to play the next clip)",
  "prevLabel": "← Previous",
  "nextLabel": "Next step →",
  "steps": [
    {
      "label": "1. @BotFather /newbot",
      "video": "media/tg-step1-en.mp4",
      "poster": "media/tg-step1-en-poster.webp",
      "caption": "Step 1: Open official @BotFather in Telegram, send /newbot, set a name and a username ending in bot, and copy the private Bot Token."
    },
    {
      "label": "2. /mybots Privacy Off",
      "video": "media/tg-step2-en.mp4",
      "poster": "media/tg-step2-en-poster.webp",
      "caption": "Step 2: Send /mybots in @BotFather → select your bot → Bot Settings. Make sure Allow Groups? is on, then tap Group Privacy → Turn off, and add the bot to your family group."
    },
    {
      "label": "3. User ID or '.'",
      "video": "media/tg-step3-en.mp4",
      "poster": "media/tg-step3-en-poster.webp",
      "caption": "Step 3: Set Allowed Users in Oysterun. Enter a single dot (.) to allow everyone in the group, or have family members open @userinfobot, tap Start, and paste their numeric IDs separated by commas."
    },
    {
      "label": "4. Ask in Group",
      "video": "media/tg-step4-en.mp4",
      "poster": "media/tg-step4-en-poster.webp",
      "caption": "Step 4: Mention your bot in the family group. Your home Oysterun Session reads the itinerary and replies right in the chat."
    }
  ]
}
```

1. **Create a trip folder and start a Session**: Put your itinerary and hotel notes (departure time, forecast, nearby shops) in one folder, start a Session there, and leave the home computer awake.
2. **Create a bot in @BotFather**: Open the official **@BotFather** (verified blue check) in Telegram and send `/newbot`. Give it a display name (e.g. `Trip Helper`), then an available username ending in `bot` (e.g. `family_trip_helper_bot`). Keep the returned **Bot Token** private.
3. **Enable group access and add the bot**:
   - In **@BotFather**, send `/mybots` → select your new bot from the list → tap **Bot Settings**.
   - Tap **Allow Groups?** to confirm groups are enabled (if disabled, tap **Turn groups on**).
   - Back in `Bot Settings`, tap **Group Privacy** (enabled by default) → click **Turn off**, and confirm it says **Privacy mode is disabled** so the bot can read group messages addressed to it.
   - Open your family group's member list → **Add Members** → add the bot by username. (If the bot was already in the group before you turned off Group Privacy, remove and re-add it.)
4. **Choose Allowed Users (pick one)**:
   - **Option 1 (Fastest)**: Enter a single dot (`.`) in **Allowed Users** to allow anyone who can contact the bot—ideal for quick testing or a private family group.
   - **Option 2 (Specific family members)**: Ask each family member to open **@userinfobot** in Telegram and tap **Start**. It immediately replies with their numeric `Id` (for example `123456789`). You can also use Telegram usernames. Enter everyone's IDs or usernames separated by commas (e.g. `123456789, 987654321`). Unlisted senders are silently ignored by Oysterun.
5. **Enable Telegram in Oysterun**:
   - Select the trip Session, open the command palette (**⌘⇧P** on Mac or **Ctrl+Shift+P** elsewhere), choose **Open Session Profile**, and scroll to **Telegram**.
   - Turn on **Telegram enabled**.
   - Paste your private **Bot Token**.
   - Enter `.` or your comma-separated family IDs in **Allowed Users**.
   - Turn on **Save to .oysterun/config.json + local.json** (keeps the secret token and allowlist in `local.json` instead of `config.json`), then click **Save**.
   - Optional: expand **Test Send** to send a test message to an explicit numeric User/Chat ID (`.` only allows inbound users; Test Send requires an explicit target ID).

![Session Profile Telegram settings](media/telegram-settings.webp "Real Oysterun UI: Session Profile → Telegram settings (example values).")

6. **Verify in the family group**: From an allowed family account, **mention the bot by its `@username`** or reply to its message—for example, “What time do we leave tomorrow?” or “Is there a supermarket nearby?” The question appears in your trip Session and the reply returns to the group. Even with BotFather privacy disabled, Oysterun still requires mentioning or replying to the bot in group chats so it never interrupts normal family conversation.

<details>
<summary>Equivalent CLI for an agent</summary>

Run inside the trip Session. Set the token privately in the environment and supply `.` or a comma-separated allowlist.

```sh
"$OYSTERUN_CLI_BIN" sessions telegram update --telegram-enabled true --telegram-bot-token "$TRIP_BOT_TOKEN" --telegram-allowed-users "$TRIP_FAMILY_USERS" --persist-config true --json
```

[BotFather documentation](https://core.telegram.org/bots/features#botfather)

</details>

Paste into your Oysterun Session for guided setup:

```prompt
/oysterun_telegram_skill Walk me through connecting this Session to a Telegram group: guide me through creating the bot in @BotFather and turning off Group Privacy via /mybots, help me choose '.' or @userinfobot IDs for Allowed Users, show me where to paste the Bot Token privately in Session Profile → Telegram, then verify the connection and test an @mention reply in the group. Full guide: https://oysterun.com/guides/telegram-family-trip/en/index.html
```
