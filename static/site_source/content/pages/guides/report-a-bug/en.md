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
product_version: 1.6.0-beta.62
updated: 2026-12-27
---

Report bugs directly from the Oysterun sidebar to Oysterun Cloud, attach screenshots, recordings, or logs, or ask an AI Agent to prepare a draft for you to review and submit yourself.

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

1. *(Optional)* Open the **Report a Bug** icon next to the notification bell in the sidebar (on a phone, tap top-left **>|** first), attach any screenshot you want to keep, and close the dialog (**×** or **Esc**) to save it in your single draft.
2. Open the sidebar (on a phone, tap top-left **>|**). If the **Session** (working conversation in Oysterun) where the problem happened is still running, select it under **Running Sessions**. If you ask from another Session, include the screen you were on, what you did, and any visible error message.
3. Paste the request below into the **Send a message...** input box at the bottom of that conversation and select the send icon (**Send message**). Type `/` to see built-in shortcuts including `/oysterun_bug_report_skill` (you can also write `oysterun-bug-report` by name). Sending this message only sends your **request** to the Agent—it does **not** submit a bug report; you still review it in **Report a Bug** and click **Submit Report** yourself.

```prompt
/oysterun_bug_report_skill Help me draft a bug report for the issue in this conversation (if I am asking from a different conversation, use the details I add below). Read my current bug report draft first so you keep any screenshot I attached, add clear reproduction steps, expected behavior, and sanitized logs if available, then open the Report a Bug dialog so I can review and click Submit Report myself. Full guide: https://oysterun.com/guides/report-a-bug/en/index.html
```

4. Using `/oysterun_bug_report_skill` (the built-in `oysterun-bug-report` Skill), the Agent reads your single draft, keeps any screenshot you already attached, adds its own draft fields and any available sanitized evidence (labeled **Agent**), and tries to open **Report a Bug** in an active browser tab. Agents can **never** auto-submit a bug report—only you can submit it by clicking **Submit Report**.
5. If **Report a Bug** does not open automatically after the Agent replies, open the sidebar (on a phone, tap **>|**) and choose the **Report a Bug** icon left of the notification bell (look for the warm-brown saved-draft dot) to inspect the draft. If the draft is still empty or unchanged, check the Agent's last reply in that conversation for an error or follow-up question, or finish filling in **Report a Bug** and click **Submit Report** yourself.

![Close-up of the Report a Bug dialog showing the Drafted by Agent badge, Agent-labeled attachments alongside a user screenshot, checked sanitized diagnostic report, Draft saved status, and Submit Report button.](media/report-bug-dialog-review.png "Review the Agent's draft, check the Agent badges on attachments, click any file or diagnostics-summary.json to preview, and choose Submit Report yourself when ready. Tap or click the image to open the full-size image, then zoom if needed.")

<details>
<summary>View the full desktop screen</summary>

![Full desktop view of the Report a Bug dialog open over the Oysterun sidebar.](media/report-bug-dialog.webp "Full desktop view showing the sidebar Bug icon with its saved-draft dot alongside the open Report a Bug dialog. Tap or click the image to open the full-size image, then zoom if needed.")

</details>

## When you cannot open the app {#when-app-cannot-open}

If installation or startup fails before you can reach the Oysterun screen, report the error and your Oysterun version on [GitHub Issues](https://github.com/GoatWang/OysterunCore/issues) without passwords or login tokens.
