---
title: Schedule reports and Mail notifications
description: Have your agent summarize yesterday's sales and deliver it to your phone inbox.
section: guides
group: automation
order: 13
features: [scheduler, mail]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx
  - skills/oysterun-scheduler/SKILL.md
screens:
  - { screen: "Mail", section: "Inbox", heading: "steps" }
product_version: 1.6.0-beta.42
updated: 2026-12-25
---

Have your agent summarize yesterday's sales and deliver it to your phone inbox.

Want your AI agent to guide you? Paste this prompt into Codex or Claude Code:

```prompt
Open https://oysterun.com/guides/schedule-a-daily-mail-report/en/index.html and help me schedule yesterday's sales report and check it in Oysterun Mail, one step at a time. Ask which project or Session I want. Have me enter private credentials in their own app. If you cannot operate Oysterun, tell me which control to choose and wait for my result. Finish by checking the result described there.
```

## Complete setup {#steps}

On the home computer, [install Oysterun](/getting-started/install/en/index.html), [install and sign in to a provider](/getting-started/install/en/index.html#choose-provider), then [start your first Session](/getting-started/install/en/index.html#first-session).

The scanner only recognizes first-level folders directly under **Default Browse Root** (**Project Root**) that contain `.oysterun` (for example, `Projects/Sales` when the root is `Projects`; deeper folders such as `Projects/Sales/Reports` or folders without `.oysterun` are not recognized by **Scheduler** or **Oysterun Website**). Oysterun creates the hidden `.oysterun` folder automatically once you start a Session in that first-level project folder—if it is missing, open **New Session** and start one Session there first. For **Oysterun Skills**, **Update all** checks both first-level folders and active or historical Session folders under **Default Browse Root** (including nested Session folders), updating only installed, recognized, unmodified, outdated copies.

1. Start a Session in your sales folder. For practice, create an empty first-level folder and save a CSV (comma-separated spreadsheet text file) such as `sales.csv` with two rows dated yesterday in your local time zone (replace the date below with yesterday's `YYYY-MM-DD`):

```text
date,amount,currency
2026-12-24,12,USD
2026-12-24,8,USD
```

Leave the Host awake.
2. Confirm the folder and time zone. Paste the following into your Oysterun Session once. It asks for one daily schedule and one test run. If your agent already created and tested it, proceed to step 3.

```prompt
/oysterun_scheduler_skill Every morning at 9, summarize yesterday's sales and mail me a report. Ask which sales folder and time zone to use. Send the result to Oysterun Mail and test the schedule once. https://oysterun.com/guides/schedule-a-daily-mail-report/en/index.html
```

3. Under **OYSTERUN → Scheduler**, find the enabled 09:00 job. Open its **⋯ → Runs / Logs** and select the test run marked **Log**. Read its log for its result or failure details. If no run appears yet, check the job schedule, time zone, and whether the Agent finished running the test before recreating the job.
4. On your phone, sign in to the same Host (see [iPhone / Android sign-in](/guides/connect-phone-again/en/index.html)) and open **>| → Mail → Inbox**. Open the new report. Verify it covers yesterday—and with the practice CSV above, totals **20** (for your real data, verify against your own CSV).

![Scheduler](media/sched-3-result.webp "Scheduler showing an enabled daily job before its first test run (No runs); after running the test in step 2, open ⋯ → Runs / Logs to inspect the run log.")

[Watch the narrated Mail walkthrough](/getting-started/install/en/index.html#first-mail-report)
