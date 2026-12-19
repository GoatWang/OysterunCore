---
name: oysterun-session-chat
description: Use the Oysterun CLI to send a message to another Oysterun Session and get its reply back, read or search a Session's chat, read a referenced message (Refer Message), manage reply callbacks, and create or change Loops that repeat a prompt in a Session.
metadata:
  short-description: Chat, callbacks and loops
---

# Oysterun Session Chat

This module sends messages between Sessions, reads chat history, and manages
Loops.

Inside a Session, run `"$OYSTERUN_CLI_BIN" chat <action> ... --json`. The
Oysterun index skill (`Oysterun/SKILL.md`) explains running commands,
targets, `--json` output, `--help` and confirmation.

## Commands

| Command | What it does |
|---|---|
| `chat send [target] --text <text> [--no-callback]` | Send a message to a Session |
| `chat recent [target] [--limit 1..100]` | The latest messages, oldest first (default 10) |
| `chat messages [target] [--limit 1..100] [--after-seq <seq>] [--next-batch <cursor>]` | Read the chat page by page |
| `chat messages-around [target] --event-id <id> [--before 0..25] [--after 0..25]` | One message and the messages around it (default 5 each side) |
| `chat search [target] --query <text> [--sender <matrix user>] [--limit 1..100] [--next-batch <cursor>]` | Search a Session's chat, newest first (default 20) |
| `chat search --all-sessions [--session-id <id>] --query <text> [--next-batch <cursor>]` | Search every running and stopped Session on this Host at once; with `--session-id`, more matches of one of them |
| `chat callback list [target] [--state <state>] [--limit <n>] [--cursor <cursor>]` | Callbacks this Session sent or received |
| `chat callback get [target] --id <callback_id>` | One callback |
| `chat callback cancel [target] --id <callback_id>` | Stop waiting for a reply |
| `chat loop list [target]` | The Session's Loops |
| `chat loop create [target] --interval <n>s\|m\|h\|d --text <prompt> [--start-at <iso>] [--end-at <iso>] [--enabled true\|false]` | Create a Loop |
| `chat loop update [target] --loop-id <id> [--interval ...] [--text ...] [--enabled true\|false]` | Change a Loop |
| `chat loop enable\|disable [target] --loop-id <id>` | Turn a Loop on or off |
| `chat loop delete [target] --loop-id <id> --confirm` | Delete a Loop |

`[target]` is empty for the current Session, or `--session-ref <name>` /
`--session-id <id>` for another one.

## Read A Referenced Message (Refer Message)

`Refer Message` and `Copy Reference` in the Oysterun Chat insert a link like
`<Host>/app/sessions/<session_id>/chat?focus_event_id=<event_id>`, followed by
`User prompt:`. The link does not contain the message itself. Read it before
answering:

1. Take `<session_id>` from the path and URL-decode `focus_event_id`.
2. The `<Host>` part of the link is the Host's public address, usually your
   own Host. It is not another Host named by the user. Run the command on your
   own Host without `--host`, and do not decide you lack access only because
   you see that address:

   ```bash
   "$OYSTERUN_CLI_BIN" chat messages-around --session-id '<session_id>' \
     --event-id '<event_id>' --before 5 --after 5 --json
   ```

3. Always run the command. Answer about the message whose ID equals
   `<event_id>`; the others are context. Report an error only when the command
   actually fails, and then report its error. Do not guess the message from
   the link, from local files, or from the current conversation.

## Send A Message To Another Session

```bash
"$OYSTERUN_CLI_BIN" chat send --session-ref "Research" --text "Summarize today's findings." --json
```

- The other Session receives your text as a message from your Session.
- When its agent finishes that turn, its reply comes back into your Session
  automatically (a completion callback). `result.callback_id` identifies it.
- After sending, continue other work or end your turn; do not wait, poll its
  status, or ask it for progress reports. The reply will arrive.
- Add `--no-callback` only when the user wants this one message sent without
  a reply coming back. It applies to that single send.
- Before giving more work to a Session that may still be busy, follow
  `../oysterun-sessions/references/session-activity.md`.
- From a scheduled run there is no reply callback and `--nickname` is not
  allowed. From a terminal outside Oysterun, the message is shown as from
  `--nickname` (default `Owner`).

Callback states: `waiting_target`, `result_ready`, `source_queued`,
`delivered`, `cancelled`, `dropped_source_stopped`, `failed`.

## Read And Search Chat

- `chat recent --limit 10` returns the latest messages and
  `result.oldest_returned_seq`, `result.newest_returned_seq`,
  `result.latest_committed_seq` and `result.older_rows_exist`.
- `chat messages` reads forward. For a running Session continue with
  `--after-seq <newest seq>`; for a stopped one pass the returned
  `next_batch` with `--next-batch`.
- `chat search` returns `event_id`, a short `preview` and an `open_url` per
  match. When `result.next_batch` is not null and you need more, repeat the
  same command with `--next-batch '<value>'`. Pass the value unchanged, with
  the same query, filters and limit. Stop when you have enough; do not page
  through the whole history.

- `chat search --all-sessions` searches every Session this Host keeps,
  running or stopped, including Sessions too old for `sessions history`. It
  matches messages, every tool call and attachment file names (not tool
  output or reasoning). It returns up to 3 newest matches for each of up to 10
  Sessions, newest Session first; each match has `session_id`,
  `session_name`, `agent_folder`, `stopped`, `stopped_at` or
  `last_active_at`, `session_hit_count`, `session_remaining`,
  `session_next_batch`, `event_id`, `preview` and `open_url`. Use
  `result.next_batch` with `--next-batch` for the next Sessions. To read more
  matches of one Session, run `chat search --all-sessions --session-id <that
  session_id> --query <text> --next-batch '<its session_next_batch>'`; it
  returns up to 20 matches by the same rules (also for Sessions too old for
  `sessions history`), and its `result.next_batch` continues that Session. It
  cannot be combined with `--session-ref`, `--sender` or `--limit`.

Stopped Sessions: use the exact `--session-id` from
`sessions history` (names do not work). Reading does not reopen the Session.
Sending and Loops are refused for a stopped Session.

## Loops

A Loop sends the same prompt into a Session again and again at a fixed
interval, as long as that Session is running. It is saved in the project
folder (`.oysterun/loops.json`).

A schedule in the `oysterun-scheduler` module is different: it starts a new,
separate agent run at set times, whether or not a Session is open. When the
user says "loop" about the current chat, use `chat loop list`, not the
Scheduler.

```bash
"$OYSTERUN_CLI_BIN" chat loop create --interval 30m --text "Check the build and report failures." --json
"$OYSTERUN_CLI_BIN" chat loop list --json
"$OYSTERUN_CLI_BIN" chat loop disable --loop-id <loop_id> --json
"$OYSTERUN_CLI_BIN" chat loop delete --loop-id <loop_id> --confirm --json
```

`--interval` is a positive whole number followed by `s`, `m`, `h` or `d`.
`--start-at` and `--end-at` take ISO times.

## Chat `/loop` And `/search`

Choosing `/loop` or `/search` in the Oysterun Chat inserts the path of this
file and one of these lines. The user's own words follow the line:

- `Use the Loop commands in this skill for this Session:`: create or change
  a Loop of the current Session as the user describes, with the commands in
  **Loops** above and no target option. Take the interval and the prompt from
  the user's words. If either is missing, ask for it; do not guess. Then reply
  with the Loop's ID, interval and prompt, and whether it is on.
- `Use chat search in this skill to find:`: run `chat search` on the current
  Session with the user's words as `--query`, unless they name another
  Session. Answer from the matches and give each match's `open_url`. If
  nothing matches, say so.
- A message link is the `open_url` of a fresh `chat search`; do not reuse one
  from an earlier reply or build it from `OYSTERUN_HOST_ORIGIN`. It uses the
  Host's current address. When `open_url` is null (for example on a Local only
  Host before Remote Access is enabled), the Host has no shareable remote
  address; say so (you may still reference the returned `open_path` for local
  navigation). Refer Message links from local sessions may carry
  `http://localhost:<port>` as `<Host>` — still read them on your own Host
  with `chat messages-around` without `--host`.

## Notes

- Use these commands, not Host web addresses or local transcript files.
- Do not print tokens, passwords or messages the user marked secret.
