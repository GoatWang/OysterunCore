---
name: oysterun-sessions
description: Use the Oysterun CLI to list, start, stop, interrupt, restart, rename, resume and configure Oysterun Sessions, and to read a Session's status, address and history.
metadata:
  short-description: Manage Oysterun sessions
---

# Oysterun Sessions

A Session is one agent (Claude, Codex or Grok) working in one project folder
on the user's Oysterun Host. This module starts, stops and configures
Sessions and reads their state.

Inside a Session, run `"$OYSTERUN_CLI_BIN" sessions <action> ... --json`. The
Oysterun index skill (`Oysterun/SKILL.md`) explains running commands,
targets, `--json` output, `--help` and confirmation.

## Commands

| Command | What it does |
|---|---|
| `sessions list` | Running Sessions: `sessionId`, `sessionName`, `agentId`, `provider`, `model`, `cwd`, `alive`, `ready` |
| `sessions history [--limit 1..100]` | Stopped Sessions the Host keeps (up to 100), newest first |
| `sessions start --provider <provider> --model <model> <permission option> [--agent-id <id>] [--agent-folder <path>] [--session-name <name>] (--tags 'a,b' \| --clear-tags)` | Start a new Session |
| `sessions status [target]` | One Session's current state, including whether its agent is busy |
| `sessions url [target]` | The Chat link of a Session (`result.target_url`) |
| `sessions profile get [target]` | Name, tags, notification, Website and Telegram settings |
| `sessions profile update [target] ...` | Change name, tags, notifications or allowed paths (below) |
| `sessions rename [target] --session-name <name>` | Rename a Session |
| `sessions model set [target] --model <model> [--reasoning-effort <effort>]` | Switch the running Session's model (same provider) from its next turn |
| `sessions model cancel [target]` | Cancel a model switch that is still waiting for the current turn |
| `sessions stop [target] --confirm` | Stop a Session |
| `sessions interrupt [target] --confirm` | Stop the agent's current turn; the Session keeps running |
| `sessions restart [target] --confirm` | Restart the Session's agent with the same conversation |
| `sessions resume --session-id <id> \| --session-ref <name>` | Start a stopped Session again with its conversation |
| `sessions telegram get\|enable\|disable\|update` | Telegram per Session: see the `oysterun-telegram` module |

`[target]` is empty for the current Session, or `--session-ref <name>` /
`--session-id <id>` for another one.

## Start A Session

Review the task before each start. Prefer a short tag that describes the work
and reuse an existing tag for related work (for example, `--tags 'admin-site'`
for both the design and review of an admin site, or `--tags 'bug-report'` for
a standalone bug-report task; these are examples, never fixed defaults). Use
`--clear-tags` only when the Session should deliberately have no tags. Routine
starts do not require asking the user for a separate confirmation each time.

```bash
"$OYSTERUN_CLI_BIN" sessions start --provider codex --model gpt-5.5 \
  --approval-policy never --session-name "Review admin navigation" --tags 'admin-site' --json

# Deliberately untagged Session:
"$OYSTERUN_CLI_BIN" sessions start --provider codex --model gpt-5.5 \
  --approval-policy never --session-name "One-off scratch check" --clear-tags --json
```

- `--provider`, `--model` and the provider's permission option are required,
  and the permission value is fixed per provider:

  | Provider | `--provider` | Permission option |
  |---|---|---|
  | Claude | `claude` | `--permission-mode bypassPermissions` |
  | Codex | `codex` | `--approval-policy never` |
  | Grok | `xai` | `--approval-policy always-approve` |

  Other permission values are refused. When the user does not name a model,
  use the provider and model of your own Session (`sessions status`:
  `result.provider`, `result.model`) or ask.
- `--agent-id` is the project folder's ID as shown in Oysterun (the folder
  name under the Default Browse Root). Inside a Session it defaults to the
  current project, so the new Session works in the same folder. An existing
  Browser Root child folder can be opened before it has `.oysterun` settings;
  start initializes those settings. Use `--agent-folder <absolute path>` to
  pick an existing folder directly. A missing folder is refused, not created.
- Optional: `--reasoning-effort <effort>`, `--notifications-enabled true|false`,
  `--telegram-enabled true|false`. Leave `--sandbox-mode` out. It is
  ignored. Set the Website with `oysterun-website`, not `--web-access`.
- The new Session's ID is `result.session_id`. Before sending it work, read it
  back with both `sessions status --session-id <id> --json` and
  `sessions profile get --session-id <id> --json`, and check `session_name`
  and the full ordered `tags` array (including `[]` when started with
  `--clear-tags`). If they do not match, update that same Session in place
  with `sessions profile update --session-id <id> ...` (preserving intentional
  secondary tags) and re-read it. If a start result is unclear, check existing
  Sessions first instead of starting a duplicate.

### Tags

Tags are an ordered list; the first tag is the group shown on the Sessions
page and in the Chat list.

- **Agent guidance:** Always prioritize the owner's or user's explicit tag
  instructions (and any required project or round grouping, keeping a required
  group tag first). Before starting a new Session, read the current Session's
  tags (`sessions profile get --json`): if the new Session is working on a task
  in the same scope, reuse the same tag(s). Otherwise, give the new Session a
  short, proper task-relevant tag by default (reusing an existing tag for
  related work when appropriate). Treat `--clear-tags` as the last option—use
  `--clear-tags` only when the owner explicitly specifies untagged in the
  prompt or in an Agent file; otherwise give a proper task tag by default.
  Never automatically copy the parent Session's name as a default.
- **CLI enforcement on `sessions start`:** Exactly one of `--tags 'first,second'`
  or `--clear-tags` is required and may appear only once. Omitting both,
  combining them, repeating either flag, or passing an empty/invalid list is
  rejected before any request is sent. Literal values such as `--tags 'none'`,
  `--tags 'false'`, or `--tags '[]'` create ordinary tags with those literal
  names; always use `--clear-tags` to start without tags.
- At most 10 tags, each up to 128 characters; no commas, line breaks or
  duplicates. Case matters (`Review` and `review` are two tags); full-width
  and half-width forms of the same text are one tag. The CLI rejects invalid
  tags; it does not sort, shorten, auto-fill, or change them.

## Status And Activity

```bash
"$OYSTERUN_CLI_BIN" sessions status --session-ref "Review admin navigation" --json
```

`alive` and `ready` only mean the Session is running. Whether its agent is
working right now is in `result.provider_lifecycle`. Before sending more work
to another Session, read `references/session-activity.md` in this module.

## Change Settings

```bash
"$OYSTERUN_CLI_BIN" sessions profile update --notifications-enabled true --json
"$OYSTERUN_CLI_BIN" sessions profile update --tags 'research,reports' --json
```

- Options: `--session-name`, `--tags` / `--clear-tags`,
  `--notifications-enabled true|false`, `--allowed-paths <a,b>`, and the
  Telegram options described in `oysterun-telegram`.
- Notification, allowed-path and Telegram changes apply only to this Session.
  Add `--persist-config true` to also save them in the project folder, so
  later Sessions there use them too.
- `sessions model set` keeps the Session, its Chat and its conversation. A
  running turn finishes on the current model; the switch then applies and the
  next message uses the new model. `sessions status` shows `model_switch`
  (`stable`, `pending`, `applying` or `failed`). Pick values from the
  provider's model list; Grok keeps its reasoning effort.
- Change Website settings (on/off, access, password) with the
  `oysterun-website` module, which asks for confirmation, not here.

## Stop, Restart, Resume

- `sessions stop --confirm` ends the Session. It moves to History, keeps its
  chat, and is not reopened automatically after a Host restart. There is no
  command to delete a Session; a stopped Session stays in History, and the
  Host keeps the newest 100.
- `sessions interrupt --confirm` stops only the agent's current reply.
- `sessions restart --confirm` restarts the agent process with the same
  conversation.
- `sessions resume --session-ref "<name>"` reopens a stopped Session with its
  conversation, provider, model and folder. A name used by several stopped
  Sessions is refused; use `--session-id`. Saved provider permission settings
  are reused without extra flags. Older history without saved permission
  settings uses the provider's ordinary permission policy. CLI start and resume
  install the provider's Oysterun product Skills by default.

When the Host restarts, the Sessions that were running reopen by themselves
and show `Restoring…` in the running list until ready. One that cannot
reopen appears in History with `Restore failed` and its reason; reopen it with
`sessions resume`.

## History

```bash
"$OYSTERUN_CLI_BIN" sessions history --limit 20 --json
```

Each entry has `session_id`, `session_name`, `agent_id`, `agent_folder`,
`runtime` (provider), `model`, `last_active_at`, `restore_failed`,
`restore_failed_reason`, `resume_supported` and `resume_unavailable_reason`.
To read a stopped Session's chat, use `oysterun-session-chat` with its
`--session-id`. Reading never reopens it.

## Notes

- Use these commands, not Host web addresses or Oysterun's files and
  databases.
- For a Session's link, run `sessions url` each time and give its
  `target_url`; do not reuse an earlier link or build one from
  `OYSTERUN_HOST_ORIGIN`. It uses the Host's current address. When
  `target_url` is null the Host has no shareable address; say so.
- To act on a Session of another Host, name that Host with `--host` and pass
  the Session's `--session-id` or `--session-ref` on that Host; your own
  Session is never the default there.
- Do not print tokens, passwords or other secrets.
