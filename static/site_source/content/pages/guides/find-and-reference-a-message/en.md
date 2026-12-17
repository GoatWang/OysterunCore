---
title: Find a change and hand it to another agent
description: Jump from a filename or keyword to the original message, then hand another agent the exact context with Copy Reference.
section: guides
group: conversations
order: 12
features: [full-text-search, message-reference]
sources:
  - dev/client/web-chat/src/app/features/room/message/MessageReferenceMenu.tsx
screens:
  - { screen: "Full Text Search", section: "Results", heading: "steps" }
product_version: 1.6.0-beta.42
updated: 2026-12-13
---

Jump from a filename or keyword to the original message, then hand another agent the exact context with **Copy Reference**—no manual copy-pasting of long chat history.

Want your AI agent to guide you? Paste this prompt into Codex or Claude Code:

```prompt
Open https://oysterun.com/guides/find-and-reference-a-message/en/index.html and help me find a message and hand its reference to a second Session, one step at a time. Ask which project or Session I want. Have me enter private credentials in their own app. If you cannot operate Oysterun, tell me which control to choose and wait for my result. Finish by checking the result described there.
```

## Complete setup {#steps}

On the home computer, [install Oysterun](/getting-started/install/en/index.html), [install and sign in to a provider](/getting-started/install/en/index.html#choose-provider), then [start your first Session](/getting-started/install/en/index.html#first-session).

```step-player
{
  "title": "Interactive narrated walkthrough (auto-plays next step)",
  "prevLabel": "← Previous",
  "nextLabel": "Next step →",
  "steps": [
    {
      "label": "1. Search → Open",
      "video": "media/ref-step1-en.mp4",
      "poster": "media/ref-step1-en-poster.webp",
      "caption": "Step 1: Open Full Text Search in the sidebar, type a keyword or filename, find the original message, and click Open."
    },
    {
      "label": "2. ⋯ → Copy Reference",
      "video": "media/ref-step2-en.mp4",
      "poster": "media/ref-step2-en-poster.webp",
      "caption": "Step 2: Open the ⋯ menu on the original message and click Copy Reference to copy the exact link and retrieval instruction."
    },
    {
      "label": "3. Paste in Fixer",
      "video": "media/ref-step3-en.mp4",
      "poster": "media/ref-step3-en-poster.webp",
      "caption": "Step 3: Switch to Fixer, paste the copied reference into the composer, add your question at the bottom, and hit send."
    },
    {
      "label": "4. Auto-fetch & Reply",
      "video": "media/ref-step4-en.mp4",
      "poster": "media/ref-step4-en-poster.webp",
      "caption": "Step 4: Fixer automatically calls messages-around to fetch the original message and replies with the right answer."
    }
  ]
}
```

1. Create an empty practice project folder. Choose **OYSTERUN → New Session**, select your installed provider and that exact folder in **Session Setup**, name the Session **Source**, and choose **Start Session**.
2. In Source send this message: “DEMO-ROBIN: The acceptance color is amber. Reply only OK.” The source message now contains a fact the next agent must retrieve.
3. Choose **New Session** again. Use the same project folder, name the second Session **Fixer**, then **Start Session**. Leave its chat empty.
4. Open **Full Text Search** in the sidebar (phone: open **>|** first). On **Message Search**, type `DEMO-ROBIN` and press **Enter**. In the Source results choose **Open** on the message containing the acceptance color.
5. In the original chat, open that message’s **⋯** menu (or right-click on desktop) and choose **Copy Reference**.
6. Under **Running Sessions**, choose **Fixer**. Paste the reference and add “Read the referenced message. What acceptance color did it specify?” Send. Verify the reply says **amber**, without supplying the color in Fixer. For an actual build issue, add the error and ask the receiving agent to check the change and run the build.
