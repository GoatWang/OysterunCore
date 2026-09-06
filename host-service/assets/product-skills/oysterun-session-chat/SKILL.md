---
name: oysterun-session-chat
description: Use for Oysterun chat and in-session loop operations through the P86 CLI, including send, recent, messages, search, and loop CRUD with confirm/dry-run protection.
metadata:
  short-description: Chat and loop session operations
---

# Oysterun Session Chat

Canonical product skill source lives at `skills/oysterun-session-chat/`. The repo-local Codex mirror at `.codex/skills/Oysterun/modules/oysterun-session-chat/` and Host packaged assets at `host-service/assets/product-skills/oysterun-session-chat/` and `host-service/assets/product-skills/Oysterun/modules/oysterun-session-chat/` are generated mirrors. Run `node tool_scripts/sync_product_skills_to_codex.mjs` after changing this skill and `node tool_scripts/check_product_skill_mirrors.mjs` before review.

Use this module skill for messages and current-session loop automation. It wraps the P86 product CLI contract:

```text
oysterun chat <action> [options]
```

The helper delegates to the same CLI surface:

```bash
node .codex/skills/Oysterun/modules/oysterun-session-chat/scripts/oysterun_session_chat.mjs recent --session-id <session_id>
```

When Host injects this skill into a live session, the helper path is:

```bash
node .claude/skills/Oysterun/modules/oysterun-session-chat/scripts/oysterun_session_chat.mjs recent
```

Inside a live Host session, current-session commands should omit the session
target unless the user explicitly asks for another session. The CLI will use
Host-injected runtime environment before saved dashboard profiles. If the user
provides a visible session display name, pass it with `--session-ref` or
`--session`, not `--session-id`. `--session-id` is exact Host session UUID only.
For another live session, `send`, `messages`, `messages-around`, `search`, and
loop commands may target `--session-ref`; the CLI resolves the target session
and target agent through Host-owned session status.

Loop questions without an explicit Host Scheduler reference default to the
current Session Loop store. Use `chat loop list` for current-session Loop rows;
the response names `.oysterun/loops.json` through
`storage_owner=agent_folder_oysterun_loops_json`. Do not answer that a current
Session Loop is missing from an empty Host Scheduler list.

## Commands

- `send`
- `recent`
- `messages`
- `messages-around`
- `search`
- `loop list`
- `loop create`
- `loop update`
- `loop enable`
- `loop disable`
- `loop delete --confirm` or `loop delete --dry-run`

## Exact Context Around A Known Event

Use a committed Matrix server event id for one bounded exact lookup:

```bash
"$OYSTERUN_CLI_BIN" chat messages-around \
  --event-id '<matrix_server_event_id>' \
  --before 5 \
  --after 5 \
  --json
```

For an authorized other live session, add `--session-ref <display_name>`.
P86 resolves the session and agent before one room-bound Host-owned Matrix
context request. It does not repeatedly paginate `/session/messages`, search
every room, call a Matrix facade from the skill, or inspect local JSONL. Each
side accepts `0..25`; a true exact not-found remains distinct from unsupported
local identity, authorization, Host, or storage failure.

## Matrix Search And Opaque Pagination

`chat search` uses the Host-owned Matrix room-search service that also backs
the visible GUI Message Search. It does not scan `/session/messages`, inspect
local transcript files, or maintain a second CLI-only search index.

Read one bounded page from the current Session:

```bash
"$OYSTERUN_CLI_BIN" chat search \
  --query '<search text>' \
  --sender '<exact Matrix sender, when filtering is required>' \
  --limit 20 \
  --json
```

For an authorized other live Session, add `--session-ref <display_name>`.
Results are newest first and include the exact Matrix `event_id`, bounded
preview, and directly openable `open_url`. The default and recommended page
size is 20; `--limit` accepts `1..100` and reads exactly one page.

When the response contains a non-null `result.next_batch`, fetch another page
only when the user or task needs it:

```bash
"$OYSTERUN_CLI_BIN" chat search \
  --query '<same search text>' \
  --sender '<same exact Matrix sender, when used on the first page>' \
  --limit 20 \
  --next-batch '<immediately preceding result.next_batch>' \
  --json
```

Treat `next_batch` as opaque. Pass it back unchanged with the exact same Host,
Session, query, sender filters, and page size. Do not decode, construct, guess,
persist for later unrelated work, reuse across Sessions, or skip ahead. Stop
when enough results have been returned or `next_batch` is null. There is no
implicit `--all` mode and agents must not hide a full-history crawl behind
repeated page requests. An invalid, expired, changed-query, changed-filter,
changed-limit, or cross-Session cursor fails visibly.

Inside a live Host Session, the injected runtime Host and capability take
precedence over saved CLI profiles. For an external operator verification that
must target another Host, use an explicit `--host`/`--origin`/`--target` in a
clean operator shell; do not assume a saved `--profile` overrides injected
live-Session environment.

## Bounded Recent Review And Dispatch

Review the latest committed Matrix transcript rows with one bounded read:

```bash
"$OYSTERUN_CLI_BIN" chat recent --session-ref <target> --limit 10 --json
```

`--limit` must be a positive integer no greater than 100. The command reads
one exact session/room tail, returns no more than the requested rows in
chronological order, and reports committed transcript truth plus:

```text
result.oldest_returned_seq
result.newest_returned_seq
result.latest_committed_seq
result.older_rows_exist
```

Require the P86 envelope's `result`; fail visibly when it or the committed-tail
metadata is absent. Do not use legacy history, repeated pagination, a full
transcript scan, global Matrix search, or polling to make a coordination
decision.

Before sending, use `oysterun-sessions` for one current lifecycle read and
then use this bounded recent read to review the latest committed response.
Prevent duplicate prompts:

- occupied or queued/dispatching: send no generic continuation or status
  prompt; accepted delivery is not proof the provider turn started;
- stalled-suspected: send no generic continuation and follow the existing
  exact-session interrupt/RCA authority;
- proven idle: after reviewing the latest response, send at most one precise,
  non-duplicating next-gate message; and
- activity-unproven: do not guess or send unless the Owner explicitly
  authorizes that exact message despite the unresolved state.

A send receipt in queued or dispatching state proves only that Host accepted
the message. Provider start requires current exact-turn lifecycle/delivery
proof.

For dispatch decisions, the current Oysterun **Agent is typing** /
provider-responding indicator is a projection of Host-owned provider
lifecycle. A current truthful indicator that is ON proves not idle and blocks
another generic prompt even when continuous progress is not yet proven. An
indicator that is OFF does not prove idle. Native Matrix `m.typing` is a
separate ephemeral client typing notification that may come from a human or
automated Matrix client and, by itself, gives no provider-activity conclusion.

```text
current Oysterun Agent typing ON  -> not idle
current Oysterun Agent typing OFF -> no idle conclusion by itself
raw Matrix m.typing ON            -> no provider-activity conclusion by itself
```

If current lifecycle and current indicator evidence conflict, report
activity-unproven, do not claim idle, and follow the explicit Owner-authority
gate above. Do not reduce the Owner's phrase “Agent is typing” to raw Matrix
`m.typing`.

## P183/P307 Runtime Authority

P183/P307 runtime authority alignment means every command in this skill is
callable from a live Host session through Host-injected product runtime
environment:
`OYSTERUN_HOST_ORIGIN`, `OYSTERUN_CAPABILITY_TOKEN`, `OYSTERUN_SESSION_ID`,
`OYSTERUN_AGENT_ID`, and `OYSTERUN_CLI_BIN`. Inside a live Host session,
helper scripts and direct command examples must execute the injected CLI from
`OYSTERUN_CLI_BIN`; do not call bare `oysterun`, because it may resolve to a
globally installed package with older command behavior. That authority is
Host-wide for installed Oysterun product skills, so one live session may target
another live session by `--session-ref` when the user asks. Do not ask an
in-session agent to run dashboard login for these commands. Explicit `--token`
is the operator override; external operator shells may still use dashboard CLI
auth.

## Guardrails

- Do not call `/session/send`, `/session/history`, `/session/messages`, `/session/transcript/search`, or `/session/loops` directly from this skill.
- Use `--dry-run` before destructive loop operations unless the route explicitly authorizes mutation.
- Do not print dashboard tokens, cookies, passwords, auth headers, raw profile files, or message content marked secret.
- In live sessions, use the injected current-session defaults unless the user provides an explicit target. Use `--session-id` only for an exact Host session UUID; use `--session-ref` or `--session` for a visible session display name.
- `search` is a bounded read of the target Session's Host-owned Matrix search service. It is not a global Matrix index, `/session/messages` scan, or broad history-mining command.
- Do not ask the target Agent to report its own activity state.
