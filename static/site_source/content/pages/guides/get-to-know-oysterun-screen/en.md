---
title: Get to know Oysterun
description: Find the sidebar, OYSTERUN tools, running Sessions, phone drawer, and keyboard shortcuts.
section: guides
group: screen
order: 1
features: [sidebar, function-tiles, running-sessions, keyboard-shortcuts]
sources:
  - dev/client/web-chat/src/oysterun/OysterunSidebarFunctionBlock.tsx
  - dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx
  - dev/client/web-chat/src/oysterun/OysterunShortcutReference.tsx
  - dev/client/web-chat/src/oysterun/OysterunShortcutController.tsx
screens:
  - { screen: "Sidebar", section: "Header", heading: "sidebar-header-controls", order: 5 }
  - { screen: "Sidebar", section: "OYSTERUN", heading: "oysterun-tools", order: 10 }
  - { screen: "Sidebar", section: "Running Sessions", heading: "running-sessions", order: 20 }
  - { screen: "Phone drawer", section: "OYSTERUN", heading: "phone-drawer", order: 10 }
  - { screen: "Keyboard Shortcuts", section: "Command palette", heading: "keyboard-shortcuts", order: 10 }
product_version: 1.6.0-beta.55
updated: 2026-12-25
---

Find your way around the Oysterun screen: the sidebar tools, your Sessions, and keyboard shortcuts.

After sign-in, Oysterun opens your last conversation; before any Session exists, it shows **No sessions yet**. On a computer, the sidebar stays open. On a phone, the same sidebar is a drawer opened with the top-left **>|** toggle.

![Oysterun sidebar with Report a Bug, Notifications, Refresh and Close above Running Sessions](media/sessions-screen.webp "Choose a Session in the sidebar to open its conversation in the main panel.")

## Use the sidebar header controls {#sidebar-header-controls}

At the top right of the sidebar (both on a computer and inside the phone drawer), four quick icons sit in a row:

- **Report a Bug** (left of the bell): opens the in-app bug report form with auto-saved single draft support. A warm-brown dot on the icon means you have a saved or Agent-prepared draft ready to review. See [Report a bug from inside Oysterun](/guides/report-a-bug/en/index.html).
- **Notifications** (bell): opens recent Host and submission notifications.
- **Refresh**: refreshes your Session list.
- **Close**: hides the sidebar or phone drawer.

## Open an Oysterun tool {#oysterun-tools}

Under **OYSTERUN**, choose the tile for the job:

| Tile | Opens |
|---|---|
| **New Session** | A new conversation |
| **Explorer** | Folders and files |
| **Full Text Search** | A search of your messages |
| **Scheduler** | Scheduled work |
| **Mail** | Reports in Inbox |
| **Web** | Oysterun Websites |
| **Host Preferences** | Host settings |
| **Terminal** | Host terminals |
| **Usage** | **Plan limit**, **Token Usage Statistics**, **Tunnel Traffic**, and **Machine** stats |

The selected tool opens in the main area without hiding the sidebar.

## Return to a running Session {#running-sessions}

**Running Sessions** in the computer sidebar lists active conversations. On a phone, open the top-left **>|** drawer first.

| To open | Do this |
|---|---|
| A running conversation | Select its row |
| A stopped conversation | Expand **Stopped**, open its **⋯** menu, and choose **Resume Chat** |

## Open the drawer on a phone {#phone-drawer}

1. Tap the top-left **>|** toggle. The drawer contains the same **OYSTERUN** tiles and **Running Sessions** as the computer sidebar.
2. Choose an item; the drawer closes and the page opens.

## Use keyboard shortcuts {#keyboard-shortcuts}

| What you want | Mac | Windows/Linux |
|---|---|---|
| Switch Session: type a few letters, Enter | **⌘P** | **Ctrl+P** |
| Focus the Session list, move with ↑ ↓, open with Enter (**⌘↑ ⌘↓** jumps to first/last on macOS) | **⌘⇧E** | **Ctrl+Shift+E** |
| Open the command palette and search for an action, such as **Open New Session**, **Open Host Preferences**, or **Open Usage** | **⌘⇧P** | **Ctrl+Shift+P** |
| Open Full Text Search | **⌘⇧F** | **Ctrl+Shift+F** |
| Show or hide the Session list | **⌘B** | **Ctrl+B** |
| Focus the messages, move with ↑ ↓, scroll with J K (**⌥↑ ⌥↓** jumps between completed replies on macOS) | **⌘1** | **Ctrl+1** |
| Focus the message box; ⇧Enter adds a new line, Esc leaves it | **⌃&#96;** | **Ctrl+&#96;** |
| Open the complete **Keyboard Shortcuts** reference | **⌘/** | **Ctrl+/** |

You can also choose **Keyboard shortcuts** under the OYSTERUN tiles; the reference shows only shortcuts available on the current screen.

![Narrated walkthrough: keyboard shortcuts](media/shortcuts-en-narrated.mp4 "Narrated walkthrough: keyboard shortcuts")

Each clip below shows one row of the table.

![Switch Session with ⌘P](media/shortcut-switch-session.mp4 "Switch Session with ⌘P")

![Move through the Session list with ⌘⇧E, ↑ ↓ and Enter](media/shortcut-session-list.mp4 "Move through the Session list with ⌘⇧E, ↑ ↓ and Enter")

![Run commands from the command palette with ⌘⇧P](media/shortcut-command-palette.mp4 "Run commands from the command palette with ⌘⇧P")

![Open Full Text Search with ⌘⇧F](media/shortcut-full-text-search.mp4 "Open Full Text Search with ⌘⇧F")

![Hide and show the Session list with ⌘B](media/shortcut-session-list-toggle.mp4 "Hide and show the Session list with ⌘B")

![Move through messages with ⌘1, ↑ ↓, J K and ⌥↑ ⌥↓](media/shortcut-messages.mp4 "Move through messages with ⌘1, ↑ ↓, J K and ⌥↑ ⌥↓")

![Write in the message box with ⌃`, ⇧Enter and Esc](media/shortcut-message-box.mp4 "Write in the message box with ⌃`, ⇧Enter and Esc")

![Open the shortcut list with ⌘/](media/shortcut-shortcut-list.mp4 "Open the shortcut list with ⌘/")
