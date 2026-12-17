---
name: oysterun-scheduler
description: Use the Oysterun CLI to create, change, enable, disable, delete and test-run Oysterun schedules that start a new agent run at set times, and to read their runs and run logs.
metadata:
  short-description: Manage Oysterun schedules
---

# Oysterun Scheduler

A schedule starts a new, separate agent run at set times (once, daily or
weekly) with a saved prompt. The run uses the setup (provider, model, folder)
of the Session it was created from, and it runs even when no Session is open.

A Loop is different: it repeats a prompt inside one running Session (see
`oysterun-session-chat`). When the user asks about a "loop" in the current
chat, use `chat loop list`, not this module.

Inside a Session, run `"$OYSTERUN_CLI_BIN" scheduler <action> ... --json`.
The Oysterun index skill (`Oysterun/SKILL.md`) explains running commands,
`--json` output, `--help` and confirmation.

## Commands

| Command | What it does |
|---|---|
| `scheduler list` | All schedules on the Host |
| `scheduler create [target] --title <title> --prompt <text> <rule> [options]` | Create a schedule from a Session's setup |
| `scheduler get --schedule-id <id>` | One schedule |
| `scheduler update --schedule-id <id> [fields]` | Change a schedule |
| `scheduler enable --schedule-id <id>` | Turn a schedule on |
| `scheduler disable --schedule-id <id> --confirm` | Turn a schedule off |
| `scheduler delete --schedule-id <id> --confirm` | Delete a schedule |
| `scheduler test-run --schedule-id <id>` | Run it once now |
| `scheduler runs --schedule-id <id> [--limit <n>]` | Recent runs and their results |
| `scheduler run-log --schedule-id <id> --run-id <id>` | The log of one run |

`[target]` is empty for the current Session's setup, or
`--session-ref <name>` / `--session-id <id>` for another Session.

When to run (`<rule>`):

- `--frequency once --run-at <ISO time>`
- `--frequency daily --time HH:mm`
- `--frequency weekly --weekdays monday,wednesday --time HH:mm`

`--title <title>` is required on create: a short name of at most 80
characters that the Scheduler page shows (`--name` is accepted as an alias).
`scheduler update --title <title>` sets or changes it.

Other fields: `--timezone <IANA zone>` (default: the Host's
timezone), `--start-at <iso>` and `--end-at <iso>` (active period),
`--run-timeout <15m|2h|3600s>` (1 minute to 24 hours, default 1 hour; it must
be finite), `--enabled true|false`.

## Examples

```bash
"$OYSTERUN_CLI_BIN" scheduler create --title "Morning digest" \
  --prompt "Collect yesterday's changes and mail me an HTML summary." \
  --frequency daily --time 09:00 --json

"$OYSTERUN_CLI_BIN" scheduler runs --schedule-id <schedule_id> --limit 5 --json
```

## Notes

- The first `scheduler create` in a project folder makes the Host create the
  folder's schedule file (`.oysterun/schedulers.json`). Do not create or edit
  that file by hand.
- The project folder must be a project under the Host's Default Browse Root.
  If create reports that it is not, or reports a conflict, tell the user the
  exact message.
- `--interval` is not a schedule option; repeating every N minutes inside a
  Session is a Loop.
- When a run fails, read `scheduler runs` and then `scheduler run-log` for the
  reason.

## Inside A Scheduled Run

The run can use every Oysterun command, but it has no current Session: name
the target with `--session-ref` or `--session-id` when a command needs one.
To report results, write an `.html` file and send it with
`mail send --html-file` (see `oysterun-mail`), or send a short
`notifications send`. `chat send` from a run gets no reply callback.

Do not print tokens, passwords or other secrets.
