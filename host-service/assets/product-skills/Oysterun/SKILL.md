---
name: oysterun
description: Index of the Oysterun CLI skills. Use it to pick the right module for Sessions, Session chat and Loops, Scheduler, Mail, notifications, Website, Telegram, usage, or in-app bug reports, and for the rules shared by every Oysterun command.
---

# Oysterun

<!-- oysterun-skill-set: true -->

Oysterun runs your agent Sessions on your Host. These skills explain the
`oysterun` command-line tool. Pick a module, then read and follow its
`SKILL.md`.

## Modules

| Module | Use it to |
|---|---|
| `modules/oysterun-sessions/SKILL.md` | list, start, stop, restart, resume and configure Sessions; read Session status and history |
| `modules/oysterun-session-chat/SKILL.md` | send a message to a Session, read and search its chat, read a referenced message, manage completion callbacks, and create Loops (a prompt repeated in one Session) |
| `modules/oysterun-scheduler/SKILL.md` | create schedules that start a new agent run at set times, and inspect their runs |
| `modules/oysterun-mail/SKILL.md` | send an HTML report to the Oysterun Mail inbox and manage Mail items |
| `modules/oysterun-notifications/SKILL.md` | send a push notification to the user's phone |
| `modules/oysterun-website/SKILL.md` | build, publish and check the Website of the current project folder |
| `modules/oysterun-telegram/SKILL.md` | connect a Session to a Telegram bot |
| `modules/oysterun-usage/SKILL.md` | read token usage, AI plan limits and Tunnel traffic (read only) |
| `modules/oysterun-bug-report/SKILL.md` | read or collaboratively draft an in-app bug report, attach screenshots/logs, and open the review dialog for the user (never auto-submits) |

Do not remove the `oysterun-skill-set` marker above. The Host only updates an
`Oysterun` skill folder that carries it.

## Running Commands

Inside an Oysterun Session, run every command through the CLI the Host
provides:

```bash
"$OYSTERUN_CLI_BIN" <module> <action> [options] --json
```

- No login is needed. The Host gives each Session its address and access.
- Do not run a bare `oysterun`: it may be an older, separately installed
  version.
- To operate on your own Host, omit all Host target options. Use
  `--session-id` or `--session-ref` to select a Session on that Host.
- When the user or assigned task explicitly names another Host, use its
  supplied official address with `--host` and authorization for that Host. An
  approved local task tool can supply its exact Host configuration and
  target. Let the CLI select the connection. Never invent an IP, port or
  alias, replace the injected origin, or copy a runtime token into a command.
  If the CLI cannot verify the target or obtain its authorization, report the
  error. Do not retry against your own Host or a different address.
  The address inside a Refer Message link is not the user naming another
  Host; read that message on your own Host (`oysterun-session-chat`).
- Without a target option, a command acts on the current Session.
  `--session-ref <name>` targets another live Session by its visible name;
  `--session-id <id>` takes an exact Session ID only.
- `--json` prints the full result as `{ "ok", "command", "result", "error" }`;
  read the answer under `result`. Without `--json` the CLI prints only a short
  status line and a few IDs.
- `"$OYSTERUN_CLI_BIN" <module> --help` prints the actions and options of that
  module and does nothing else.

In a terminal, sign in once with `oysterun auth login` for the selected local
Host (including `http://localhost:<port>` in Local only mode), or
`oysterun auth login --host <Host address>` for an explicit Host, and then use
`oysterun`:

```bash
oysterun auth login --host <your Host address> --password <dashboard password>
oysterun sessions list --json
```

Each Host keeps its own terminal login; signing in to another Host does not
end the others. Without `--host`, a terminal uses the selected local Host, else
the Host it signed in to last. `oysterun auth status --host <url>` and `oysterun
auth logout --host <url>` check and end that Host's login; `--forget` also
removes its saved entry. A named CLI login profile (`--profile`) is no longer
supported.

### Scheduled runs

A run started by the Scheduler can use every command, but it is not a
Session: it has no current Session. Name the target with `--session-ref` or
`--session-id` for commands that need one.

## Confirmation

Commands that stop, delete, disable, or change access accept `--confirm` or
`--dry-run`, and refuse to run with neither. When the user directly asks for
the action, that request is the confirmation: run it with `--confirm`. Use
`--dry-run` only when the user asks for a preview or the target is unclear,
then ask before running it for real.

## Always

- Use these commands; do not call Host web addresses with `curl` or edit
  Oysterun files and databases by hand.
- Never print tokens, passwords, cookies or other secrets. The CLI hides them
  in its own output.
- When a command fails, report its error message; do not guess a result.
- Each time you share a link, run `website url`, `sessions url`, or `chat
  search` against the intended Host and use the returned link. On a **Local
  only** Host (before Remote Access is enabled), `sessions url` and `chat
  search` return `null` for shareable remote links (use `open_path` locally)
  and `website url` returns `local_preview_url` (`origin_kind=local_preview_only`)
  for local preview on this computer only. If there is no shareable address,
  say so. Never build a user link from the CLI connection
  address (`OYSTERUN_HOST_ORIGIN`), an IP address, a port or a folder name, or
  reuse a link from an earlier reply: the Host's address can change, for
  example when its custom name is set.
