---
name: oysterun-telegram
description: Use the Oysterun CLI to connect an Oysterun Session to a Telegram bot, so the user can chat with that Session from Telegram, and to check or change that connection.
metadata:
  short-description: Manage Oysterun Telegram setup
---

# Oysterun Telegram

Connects a Session to a Telegram bot: messages to the bot reach the Session,
and the agent's replies go back to Telegram. Telegram is set per Session and
is off by default.

Inside a Session, run `"$OYSTERUN_CLI_BIN" ... --json`. The Oysterun index
skill (`Oysterun/SKILL.md`) explains running commands, targets, `--json`
output and `--help`.

## Commands

| Command | What it does |
|---|---|
| `telegram status` | Inside a Session: this Session's Telegram state. Outside: the Host's Telegram overview |
| `sessions telegram get [target]` | A Session's Telegram settings and connection state |
| `sessions telegram enable [target]` | Turn Telegram on |
| `sessions telegram disable [target]` | Turn Telegram off |
| `sessions telegram update [target] [--telegram-enabled true\|false] [--telegram-bot-token <token>] [--telegram-allowed-users <a,b>] [--telegram-send-tool-messages true\|false]` | Change the settings |

`[target]` is empty for the current Session, or `--session-ref <name>` /
`--session-id <id>` for another one. Add `--persist-config true` to
`enable`, `disable` or `update` to save the change in the project folder, so
later Sessions in that folder use it too.

## Set Up Telegram

1. In Telegram, open `@BotFather` and prepare the bot for private and group
   chats:

   ```text
   /setjoingroups -> select the bot -> Enable
   /setprivacy    -> select the bot -> Disable
   ```

   If the bot was already in a group before this change and group messages
   still do not arrive, remove it from the group and add it again. Private
   chat working does not prove group chat works.

2. Check the current state:

   ```bash
   "$OYSTERUN_CLI_BIN" sessions telegram get --json
   ```

3. If the bot token and allowed users are already saved but Telegram is off:

   ```bash
   "$OYSTERUN_CLI_BIN" sessions telegram enable --persist-config true --json
   ```

4. Otherwise ask the user for the bot token and the allowed users, then save
   them:

   ```bash
   "$OYSTERUN_CLI_BIN" sessions telegram update \
     --telegram-enabled true \
     --telegram-bot-token "$TELEGRAM_BOT_TOKEN" \
     --telegram-allowed-users "$TELEGRAM_ALLOWED_USERS" \
     --persist-config true --json
   ```

   The token is saved in the folder's private `.oysterun/local.json`, not in
   shared files.

Allowed users: a comma-separated list of Telegram numeric user IDs or
usernames (with or without `@`, any case). `.` allows everyone.

`--telegram-send-tool-messages true` also sends the agent's tool activity to
Telegram, not only its replies.

## One Session Per Folder

Only one Session in a project folder can use the folder's Telegram bot at a
time. If another Session in the folder already has it,
`sessions telegram get` reports that Session in
`result.telegram_runtime.owner_session_id`. Stop Telegram there first, or
use that Session.

Never print the bot token or the allowed-user list.
