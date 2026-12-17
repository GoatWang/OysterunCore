---
name: oysterun-usage
description: Use the Oysterun CLI to read this Host's AI token usage, each AI plan's remaining limit and reset time, and the Managed Tunnel traffic used this month. Read only.
metadata:
  short-description: Read Oysterun token, plan-limit and tunnel usage
---

# Oysterun Usage

Reads the same numbers as the Host's Usage page: token usage, AI plan
limits and Tunnel traffic. These commands only read; they cannot change a
limit, a plan or any setting.

Inside a Session, run `"$OYSTERUN_CLI_BIN" ... --json`. The Oysterun index
skill (`Oysterun/SKILL.md`) explains running commands, targets, `--json`
output and `--help`.

## Commands

| Command | What it reads |
|---|---|
| `usage tokens [--range today\|week\|month\|year] [--provider <id>] [--session-id <id>] [--group work\|folder]` | Token usage per AI provider and model (Usage page, Token Usage Statistics) |
| `usage limits [--provider <id>]` | Each AI plan's used percentage and reset time (Usage page, Plan limit) |
| `usage tunnel [--days 1..30]` | Managed Tunnel traffic this month against the monthly limit, and per day (Usage page, Tunnel Traffic) |

Provider IDs: `claude`, `codex`, `xai` (Grok), `agy` (Antigravity),
`opencode`. Default `--range` is `today`; `week` is the last 7 days and
`month` the last 30 days, in the Host's time zone (`timezone` in the result).

## Reading The Results

- `usage tokens`: `providers[]` has one row per provider with
  `input_uncached`, `output`, `cache_read`, `cache_write` (`null` when the
  provider does not report it), `total` and `turns`, a `models[]`
  breakdown and `top[]`, the five Sessions or schedules (or folders with
  `--group folder`) that used the most. `totals` sums every provider;
  `buckets[]` is the time series. `recorded_since` is when the Host started
  recording; earlier days have no data, not zero usage. `--session-id` counts
  only that Session. With `--provider`, the result has no `totals`: read that
  provider's row in `providers[]`.
- `usage limits`: `providers[]` has one row per provider. `windows[]` lists
  its limits (for example `5-hour` and `Weekly`), each with `label`,
  `used_percent` and `resets_at`; `fetched_at` is when the Host last read the
  provider. A provider without plan data has `status: "no_data"` and a
  `reason` instead of windows.
- `usage tunnel`: `month` has `counted_bytes` (Relay traffic counted against
  the plan), `limit_bytes`, `percent`, `state` and `resets_at`. `days[]` has
  `bootstrap_bytes`, `turn_bytes` and `direct_bytes` per UTC day; `null` means
  not reported yet, not zero. A Host without Managed Tunnel returns a
  `not_managed` status.

Report the numbers with the time they were read (`generated_at`,
`fetched_at` or `end_day`). When a field is `null` or the command returns a
status or error instead of numbers, say that the value is not available and
why; never estimate it.

## Example Questions

| The user asks | Run |
|---|---|
| "How many tokens did I use today?" | `usage tokens --json` |
| "How much Claude did I use this week?" | `usage tokens --range week --provider claude --json` |
| "How much of my Claude plan is left this week?" | `usage limits --provider claude --json` |
| "How many tokens has this Session used?" | `usage tokens --range month --session-id <this Session's ID> --json` |
| "Is the tunnel traffic close to the limit this month?" | `usage tunnel --json` |
