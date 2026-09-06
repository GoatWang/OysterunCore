---
name: oysterun-sessions
description: Use for Oysterun product session commands through the P86 CLI, including listing, starting, status, URL, profile get/update, rename, stop, interrupt, restart, resume, and branch-resume without calling Host APIs directly or editing SQLite.
metadata:
  short-description: Manage Oysterun sessions
---

# Oysterun Sessions

Canonical product skill source lives at `skills/oysterun-sessions/`. The repo-local Codex mirror at `.codex/skills/Oysterun/modules/oysterun-sessions/` and Host packaged assets at `host-service/assets/product-skills/oysterun-sessions/` and `host-service/assets/product-skills/Oysterun/modules/oysterun-sessions/` are generated mirrors. Run `node tool_scripts/sync_product_skills_to_codex.mjs` after changing this skill and `node tool_scripts/check_product_skill_mirrors.mjs` before review.

Use this module skill for normal product session operations. It wraps the P86 product CLI contract:

```text
oysterun sessions <action> [options]
```

The helper delegates to the same CLI surface:

```bash
node .codex/skills/Oysterun/modules/oysterun-sessions/scripts/oysterun_sessions.mjs list --host http://localhost:2322
```

When Host injects this skill into a live session, the helper path is:

```bash
node .claude/skills/Oysterun/modules/oysterun-sessions/scripts/oysterun_sessions.mjs list
```

Inside a live Host session, current-session commands should omit the session
target unless the user explicitly asks for another session. The CLI will use
Host-injected runtime environment before saved dashboard profiles. If the user
provides a visible session display name, pass it with `--session-ref` or
`--session`, not `--session-id`. `--session-id` is exact Host session UUID only.
For live targets, `--session-ref` resolves through session status. For
`resume`/`branch-resume`, exact history session id or display name can be used;
ambiguous history display names fail closed. Resume commands preserve the
persisted history provider, model, and agent folder and send the matching
provider permission proof to the Host. Explicit provider/model/permission
options remain operator overrides; missing required history setup fields fail
closed instead of silently using an unrelated default.

## Provider Selection Authority

This skill does not choose a team provider. For Oysterun team work, read the
single provider policy in `AGENTS.md` under **Team Provider Selection**. Pass
the assigned provider explicitly when starting a Session, retain the matching
AgentFolder and permission proof, and verify the created provider with current
Session status before dispatching work. A provider/AgentFolder mismatch,
start failure, subscription limit, or missing capability must fail visibly; it
does not authorize a substitute provider unless the Owner's exact current
exception satisfies that policy.

Team provider-Session handover and garbage collection are also owned only by
`AGENTS.md` under **Team Session Handover And GC**. This product skill supplies
lifecycle commands; it does not invent a second retention policy. Its current
command surface has no delete or archive action. A stopped historical Session
may therefore remain visible in the Host UI as `history_only`; do not treat
that card as a running subscription consumer and do not emulate deletion by
editing Host storage. Use exact `stop --confirm` only when the owning contract
authorizes that target and the Session has no unfinished turn or pending
control.

## Commands

- `list`
- `start`
- `status`
- `url`
- `profile get`
- `profile update`
- `rename`
- `stop --confirm` or `stop --dry-run`
- `interrupt --confirm` or `interrupt --dry-run`
- `restart --confirm` or `restart --dry-run`
- `resume`
- `branch-resume`

## Current Session Activity

Use one current status read when deciding whether a session is available,
occupied, working, idle, stalled-suspected, or activity-unproven:

```bash
"$OYSTERUN_CLI_BIN" sessions status --session-ref <target> --json
```

The JSON result uses the P86 command envelope. Require these exact paths:

```text
result.provider_lifecycle
result.status_observed_at
```

Fail visibly if `result` or `result.provider_lifecycle` is absent. Do not read
activity fields from the envelope's top level, and do not coerce a missing
field to `false`, idle, or busy. `status_observed_at` is when Host observed the
status; it is not provider progress time.

`active`, `alive`, and `ready` mean runtime available. They do not prove that
Claude or Codex is currently executing a turn. Use only the current canonical
`routec.provider_lifecycle.v1` object for provider activity:

- **occupied**: lifecycle `active=true`, state `queued`, `dispatching`,
  `running`, or `pending_control`, an active outbox message, or a pending
  control request;
- **provider turn started**: current lifecycle or delivery proof names the
  exact active message/turn and reports current `agent_turn_started=true`;
- **working**: the exact turn is currently occupied and has current-turn
  start or later progress evidence whose identity and timestamp can be named;
- **idle**: lifecycle is inactive or terminal, with no active outbox message
  or pending control, and a bounded committed recent read does not show an
  unfinished current turn;
- **stalled suspected**: the exact lifecycle remains active but current-turn
  progress is older than an existing phase- or Host-defined expectation;
  report the last evidence time and elapsed time without inventing a timeout;
  and
- **activity unproven**: lifecycle is missing, the read fails, the target is
  ambiguous, or current evidence conflicts.

Queued or dispatching work proves accepted occupancy, not provider start.
Provider start proves a turn began, not continuous progress. A historical
`provider_busy=true`, old `agent_turn_started`, elapsed time, process liveness,
or quiet files cannot override the current lifecycle.

The current Oysterun **Agent is typing** / provider-responding indicator is a
UI projection of the Host-owned provider lifecycle. When that current
indicator is truthfully ON, it is positive proof that the Session is occupied
and therefore not idle. It may represent queued, dispatching, running, tool
work, pending control, or stalled-suspected state; it does not by itself prove
continuous forward progress. Its absence does not prove idle.

Native Matrix `m.typing` is a separate ephemeral client typing notification.
It may be emitted for a human or automated Matrix client and, by itself, gives
no provider-activity conclusion. Apply this truth table:

```text
current Oysterun Agent typing ON  -> not idle
current Oysterun Agent typing OFF -> no idle conclusion by itself
raw Matrix m.typing ON            -> no provider-activity conclusion by itself
```

If current lifecycle and current indicator evidence conflict, classify the
result as activity-unproven and do not claim idle. Do not reduce the Owner's
phrase “Agent is typing” to raw Matrix `m.typing`.

Read status once for the decision. Do not poll, continuously monitor, scan
history, or ask the target Agent to report whether it is working. If activity
is unproven, say so and keep runtime availability separate.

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

- Use `--dry-run` for dangerous commands until the route explicitly authorizes mutation.
- Do not call `/session/start`, `/session/stop`, `/session/restart`, or other Host endpoints directly from this skill.
- Do not expose raw config editing, provider auth, credential, provider skill install/update/remove, or runtime capability toggle endpoints through this skill.
- Do not print tokens, cookies, passwords, auth headers, raw profile files, or dashboard credentials.
- External operator shells use `OYSTERUN_DASHBOARD_TOKEN` or `OYSTERUN_CLI_PROFILE_PATH`; live Host sessions use Host-injected product runtime env for product commands.
- In live sessions, use the injected current-session defaults unless the user provides an explicit target. Use `--session-id` only for an exact Host session UUID; use `--session-ref` or `--session` for a visible session display name.
- `sessions url` is a read-only status-backed formatting command; it must resolve
  the requested Session through Host status and must not start a provider session.
- Never label runtime availability as provider activity or use a historical
  intake proof as current status.
