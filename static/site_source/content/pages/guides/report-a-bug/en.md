---
title: Report a bug from inside Oysterun
description: Use the sidebar Bug icon, single auto-saved draft, attachments up to 25 MiB each, sanitized diagnostics, or ask an Agent to draft a bug report for your review.
section: guides
group: troubleshooting
order: 1
features: [bug-report, single-draft, agent-bug-report-skill]
sources:
  - dev/client/web-chat/src/oysterun/OysterunBugReportModal.tsx
  - dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx
  - host-service/bug-report-store.mjs
screens:
  - { screen: "Sidebar", section: "Header", heading: "open-report-form", order: 10 }
  - { screen: "Report a Bug", section: "Single draft", heading: "auto-saved-draft", order: 20 }
  - { screen: "Report a Bug", section: "Attachments", heading: "attach-and-preview", order: 30 }
  - { screen: "Report a Bug", section: "Sanitized diagnostics", heading: "sanitized-diagnostics", order: 40 }
product_version: 1.6.0-beta.61
updated: 2026-12-19
---

Report bugs directly from the Oysterun sidebar to Oysterun Cloud, attach screenshots, recordings, or logs, or let an Agent prepare a draft for you to review and submit.

## Open the Report a Bug dialog {#open-report-form}

1. In the sidebar header (on a phone, open the top-left **>|** drawer first), choose the **Report a Bug** icon directly to the left of the notification bell. This works on both **Remote Ready** and **Local only** Hosts (on a Local only Host, submitting registers a minimal local Cloud device ID on demand without enabling Managed Tunnel).
2. Fill in **Title**, **Affected surface**, and **What happened**.
3. Optionally add **Steps to reproduce**, **Expected behavior**, and follow-up contact email:
   - **Bound Host with an account email:** Oysterun shows a toggle **Include account email for follow-up (`<email>`)** checked by default. Uncheck it to submit anonymously (no email sent), or click **Use a different email** beneath the toggle to enter another address for that report.
   - **Local only / unbound Host (or bound account without an email):** Oysterun shows the blank optional **Contact email** input; leave it empty to stay anonymous.
4. Choose **Submit Report**. Oysterun shows a confirmation notice with your reference ID (`BR-YYYYMMDD-XXXX`) and records it in your sidebar notification bell history.

![Oysterun sidebar header showing the Bug icon with its warm-brown saved-draft dot directly left of the notification bell.](media/sidebar-bug-icon.webp "The Bug icon sits next to the notification bell; a warm-brown dot indicates a saved draft is waiting.")

## Single auto-saved draft and Clear {#auto-saved-draft}

Your Host keeps one auto-saved bug report draft shared across tabs and Agents:

- Every text edit and uploaded attachment auto-saves to your Host and shows **✓ Draft saved** in the footer.
- Closing the dialog with **×**, **Esc**, or clicking outside quietly preserves your draft and lights a warm-brown dot on the sidebar Bug icon so you can take more screenshots and return without losing anything.
- Your draft stays saved until you submit it or choose **Clear** in the top-right corner of the dialog.

## Attach files and click to preview {#attach-and-preview}

- You can attach up to **5 files**, up to **25 MiB per file**, and **50 MiB total** per report.
- Supported formats: images (`.png`, `.jpg`, `.webp`), screen recordings (`.mp4`, `.mov`, `.webm`), and plain text or logs (`.log`, `.txt`, `.json`, `.md`).
- Upload progress appears directly on the uploading file row so you can cancel it individually with **×** while **Submit Report** stays disabled until uploads finish.
- Click any uploaded file row (or `diagnostics-summary.json`) to open the preview overlay, then press **Esc**, **×**, or **Back to Bug Report** to return with all edits intact.

## Review sanitized diagnostics {#sanitized-diagnostics}

When **Include sanitized diagnostic report** is checked, Oysterun attaches a whitelist-only `diagnostics-summary.json` containing Host version, OS/arch, Node major version, connection path type, anonymized route template, viewport/browser family, and recent sanitized error codes.

It never includes chat messages, prompts, local file paths, source code, credentials, tokens, or auto-filled emails. Click `diagnostics-summary.json` before submitting to inspect every line.

## Draft together with an Agent {#draft-with-an-agent}

Typing or pasting `/oysterun_bug_report_skill` into any Session composer activates the `oysterun-bug-report` skill automatically. For example, attach a screenshot in the form first, close it to keep your draft, and paste this prompt into your Session:

```prompt
/oysterun_bug_report_skill Help me file a bug report for the issue we just hit. Read my current bug report draft first so you keep any screenshot I attached, add clear reproduction steps, expected behavior, and sanitized logs, then open the Report a Bug dialog so I can review and submit it. Full guide: https://oysterun.com/guides/report-a-bug/en/index.html
```

The Agent reads your single draft, preserves your existing screenshot, appends its evidence (labeled **Agent**), and opens the dialog in an active browser tab (or lights the sidebar Bug dot if no browser tab is open). Agents can never auto-submit a bug report.

![Report a Bug dialog showing the Drafted by Agent badge, mixed user and Agent attachments, checked sanitized diagnostics summary, Draft saved status, and Submit Report button.](media/report-bug-dialog.webp "Review the Agent's draft, click any attachment or diagnostics-summary.json to preview, and choose Submit Report when ready.")

## When you cannot open the app {#when-app-cannot-open}

If installation or startup fails before you can reach the Oysterun screen, report the error and your Oysterun version on [GitHub Issues](https://github.com/GoatWang/OysterunCore/issues) without passwords or login tokens.
