---
name: oysterun-notifications
description: Use the Oysterun CLI to send a push notification to the user's phone through Oysterun, or to check whether notifications are set up.
metadata:
  short-description: Send Oysterun notifications
---

# Oysterun Notifications

Sends a push notification to the Oysterun app on the user's phone.

Inside a Session, run `"$OYSTERUN_CLI_BIN" notifications <action> ... --json`.
The Oysterun index skill (`Oysterun/SKILL.md`) explains running commands,
`--json` output and `--help`.

## Commands

| Command | What it does |
|---|---|
| `notifications status` | Whether the Host can send pushes (`result.cloud_configured`) and the push setup |
| `notifications send --text <text> [--title <title>] [--url <app path>] [--dry-run]` | Send a push notification |

## Send

```bash
"$OYSTERUN_CLI_BIN" notifications send --title "Build finished" \
  --text "All tests passed." --url /app --json
```

- `--title` defaults to `Oysterun`. `--url` is the app page opened when the
  user taps it (default `/app`).
- Recipients are controlled by this Host's **Host Preferences → Notification →
  Push Devices** list. `notifications send` does not accept recipient or device
  override flags.
- When the user asks for a notification, send it. `--dry-run` only shows what
  would be sent without sending or revealing device IDs; use it when the user
  asks for a preview.
- If all phones are turned off in **Push Devices**, the command still delivers
  to open web pages and returns `status: "notification_skipped"`
  (`reason: "no_targets"`, `push_targets: "none"`).
- If the Host has no push setup (`notification_delivery_target_unavailable`),
  needs a Cloud update (`update_required`), or is rate-limited (`429`), report
  that and point the user to `notifications status`; do not retry in a loop.

Do not print tokens, passwords or other secrets.
