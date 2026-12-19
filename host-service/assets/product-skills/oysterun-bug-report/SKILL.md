---
name: oysterun-bug-report
description: Use the Oysterun CLI to read the Host's single in-app bug report draft, attach screenshots/recordings/sanitized logs, and collaboratively draft or update the report and open the review dialog for the user. Agents never auto-submit.
metadata:
  short-description: Draft and attach evidence to an in-app Oysterun bug report
---

# Oysterun Bug Report

Helps the user prepare a structured bug report in the Host's single auto-saved
bug report draft and open the in-app **Report a Bug** dialog so the user can
review, edit, preview attachments, and click **Submit Report** themselves.

**Human-in-the-Loop rule:** There is intentionally **no** `bug-report submit`
command, and the Host rejects Agent requests to `POST /bug-reports/submit` with
`403`. Always hand the draft to the user with `--open` instead of trying to
submit on their behalf.

Inside a Session, run `"$OYSTERUN_CLI_BIN" bug-report <action> ... --json`. The
Oysterun index skill (`Oysterun/SKILL.md`) explains running commands, `--json`
output, confirmation, and `--help`.

## Commands

| Command | What it does |
|---|---|
| `bug-report get --json` | Read the Host's current single bug report draft (fields + existing attachments) |
| `bug-report upload --file <path> [--replace] --json` | Upload one evidence file to Host staging (returns `upload_id`) |
| `bug-report draft [options] --json` | Create or incrementally update the single draft and optionally open the in-app dialog |
| `bug-report clear --confirm --json` | Clear the single draft and delete its staged attachments (requires `--confirm` or `--dry-run`) |

### `bug-report draft` Options

- `--title <text>` — short summary (1–160 chars required at submit)
- `--surface <surface>` — affected surface enum (default `Chat`): `Chat`, `Sidebar & Sessions`, `Host Preferences`, `Explorer / Preview`, `Scheduler`, `Mail`, `Website`, `Terminal`, `iOS / Android App`, `CLI / Skills`, `Other`
- `--what-happened <text>` — observed problem (1–4000 chars required at submit)
- `--steps <text>` — numbered reproduction steps (optional, 0–4000 chars)
- `--expected <text>` — expected behavior (optional, 0–2000 chars)
- `--email <email>` — optional contact email (0–254 chars; **leave omitted unless the user explicitly gives an email**)
- `--env-notes <text>` — concise sanitized environment notes (optional, 0–1000 chars; no secrets or local file paths)
- `--attach <path>` — repeatable; uploads and appends the file to the draft
- `--upload-id <id>` — repeatable; appends a previously uploaded `upload_id`
- `--input-file <json>` — JSON file containing structured draft fields (`title`, `affected_surface`, `what_happened`, `steps_to_reproduce`, `expected_behavior`, `contact_email`, `environment_notes`, `include_diagnostics`, `attachments`)
- `--include-diagnostics true|false` — whether to include `oysterun.bug_diagnostics.v1` (default `true`)
- `--replace` — overwrite existing draft fields and attachments instead of merging incrementally
- `--open` — immediately pop open the in-app review dialog in an active browser tab; if no tab is open, returns `delivery: "queued_pending_browser"` and lights the sidebar Bug icon dot without interrupting on next open

## Attachment Limits & Allowed Types

User uploads and Agent uploads share the exact same Host validator:
- **Max 5 files** per report, **up to 25 MiB per file**, **50 MiB total**
- Allowed formats (validated by extension and magic bytes):
  - Images: `.png`, `.jpg`, `.jpeg`, `.webp`
  - Recordings: `.mp4`, `.mov`, `.webm`
  - Plain text / logs: `.log`, `.txt`, `.json`, `.md`

## Best Practices & Privacy Rules

1. **Read before writing:** Run `bug-report get --json` first to check if the
   user already started a draft or uploaded screenshots.
2. **Preserve user work by default:** Incremental `bug-report draft` merges only
   the flags you pass and appends `--attach` files without removing the user's
   screenshots. Use `--replace` only when the user asks to start fresh.
3. **Never auto-fill Contact email:** Never scrape or guess the user's email
   from Git config, macOS/Linux accounts, or provider profiles, and never try
   to read Host account email on the user's behalf (`GET /bug-reports/context`
   rejects Agent tokens with `403`). Leave `--email` omitted unless the user
   explicitly provides an override email for this report — on a bound Host, the
   **Report a Bug** review dialog handles follow-up email itself via an
   explicit toggle (**Include account email for follow-up**, checked ON by
   default, with a **Use a different email** override link or unchecked for
   anonymous submission); on a Local only / unbound Host, the dialog shows a
   blank optional Contact email box and registers an anonymous on-demand device
   ID only at submission time without starting a Managed Tunnel.
4. **Sanitize evidence before attaching:** Never attach files containing tokens,
   passwords, cookies, API keys, private chats, or sensitive local file paths.
5. **Hand off clearly:** Run `bug-report draft ... --open --json`, then tell the
   user whether the dialog opened (`opened_in_browser`) or is waiting on the
   sidebar Bug icon dot (`queued_pending_browser`) for them to review and submit.
