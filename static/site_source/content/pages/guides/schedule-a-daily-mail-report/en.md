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

Choose a first-level project folder directly inside **Default Browse Root** (**Project Root**) that contains a `.oysterun` folder (for example, `Projects/Sales` when the root is `Projects`). **Scheduler** and **Oysterun Website** do not use deeper folders such as `Projects/Sales/Reports` (and **Scheduler** requires `.oysterun` inside that project). For **Oysterun Skills**, **Update all** checks both first-level folders and active or historical Session folders under **Default Browse Root** (including nested Session folders), updating only installed, recognized, unmodified, outdated copies.

1. Start a Session in your sales folder. For practice, use an empty folder with a CSV containing two sales in the same currency dated yesterday in your local time zone, with amounts `12` and `8`. Leave the Host awake.
2. Confirm the folder and time zone. Paste the following into your Oysterun Session once. It asks for one daily schedule and one test run. If your agent already created and tested it, proceed to step 3.

```prompt
/oysterun_scheduler_skill Every morning at 9, summarize yesterday's sales and mail me a report. Ask which sales folder and time zone to use. Send the result to Oysterun Mail and test the schedule once. https://oysterun.com/guides/schedule-a-daily-mail-report/en/index.html
```

3. Under **OYSTERUN → Scheduler**, find the enabled 09:00 job. Open its **⋯ → Runs / Logs** and select the test run marked **Log**. Read its log for its result or failure details.
4. On your phone, sign in to the same Host and open **>| → Mail → Inbox**. Open the new report. Verify it covers yesterday and totals **20**.

![Scheduler](media/sched-3-result.webp "Scheduler shows the enabled daily job.")

[Watch the narrated Mail walkthrough](/getting-started/install/en/index.html#first-mail-report)
