---
name: oysterun-mail
description: Use the Oysterun CLI to send an HTML report to the user's Oysterun Mail inbox and to list, read, archive, update or delete Mail items.
metadata:
  short-description: Manage Oysterun Mail
---

# Oysterun Mail

Oysterun Mail is the user's inbox in the Oysterun app. Agents and scheduled
runs send reports there. Every Mail goes to the Host owner; there is no
recipient option.

Inside a Session, run `"$OYSTERUN_CLI_BIN" mail <action> ... --json`. The
Oysterun index skill (`Oysterun/SKILL.md`) explains running commands,
`--json` output, `--help` and confirmation.

## Commands

| Command | What it does |
|---|---|
| `mail send --title <title> --html-file <path>.html [--summary <text>] [--severity <level>] [--site-url <url>] [--idempotency-key <key>]` | Send a Mail |
| `mail unread-count` | Number of unread Mail |
| `mail list [--filter inbox\|unread\|archived\|all] [--limit <n>]` | List Mail (default `inbox`) |
| `mail get --mail-id <id>` | One Mail with its content |
| `mail read\|unread --mail-id <id>` | Mark read or unread |
| `mail archive\|unarchive --mail-id <id>` | Archive or restore |
| `mail update --mail-id <id> [--title <title>] [--summary <text>] [--html-file <path>.html]` | Change a Mail; only the options you give change, everything else stays as it was |
| `mail delete --mail-id <id> --confirm` | Delete a Mail |

## Send A Mail

The body is always an HTML file. Write the report to a `.html` file first,
then send it:

```bash
"$OYSTERUN_CLI_BIN" mail send --title "Daily digest" \
  --summary "3 builds failed" --html-file reports/digest.html --json
```

- `--text`, `--body`, Markdown and plain text are refused; even a one-line
  note needs a small `.html` file.
- `--summary` is the short line shown in the inbox list. `--severity` is a
  free label (default `info`). `--site-url` links a related page.
- Before putting a Website URL into `--site-url` or your HTML body, query the
  Host's active authorized Website URL (`"$OYSTERUN_CLI_BIN" website status --json`
  or `"$OYSTERUN_CLI_BIN" sessions url --json`) so links always use the Host's
  current active Self-Hosted or Managed address rather than guessing `localhost`
  or a stale domain.
- `--idempotency-key <key>` makes a retried send with the same key create
  only one Mail.
- The new Mail's ID is `result.mail_id`.

From a scheduled run, `mail send` works the same way and the Mail records
which schedule and run sent it.

## Write A Readable Report

The reader is the user, who did not write the report. Use HTML, not plain
text or Markdown pasted into HTML:

- Always pass `--summary`: one short sentence with the conclusion and the key
  number, for example `Normal: 0 outages in 24 hours`. Without it the inbox
  list shows the start of the HTML source instead.
- Open the body with one to three plain sentences: is everything normal or
  does something need attention, and what the user must do (or that no action
  is needed).
- Then a small table of the few numbers that matter, each with its meaning
  and its comparison (yesterday, a baseline or a limit).
- Put details, raw data and identifiers last, under a clear heading. Explain
  any technical term in one short phrase.
- Use inline `style` attributes. A `<style>` or `<title>` block becomes part
  of the inbox preview when no summary is set.

## Notes

- Use these commands, not Host web addresses.
- Do not print tokens, passwords or other secrets.
