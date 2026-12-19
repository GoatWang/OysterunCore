---
name: oysterun-website
description: Use the Oysterun CLI to create, build, publish, update, enable, disable and check the Oysterun Website of the current project folder, get the link of a page, and change the Website's access or password.
metadata:
  short-description: Manage Oysterun websites
---

# Oysterun Website

Each project folder can publish its own Website through Oysterun. The files
live in `.oysterun/site/` inside the folder, and Oysterun serves them under
`/sites/<project_id>/` at the Host's websites address, which is separate from
the Oysterun page (for example `https://<name>--sites.tunnel.oysterun.com`), so
a website's scripts cannot use the Owner's Oysterun sign-in.

Use this module whenever the user asks to create, build, publish, update,
enable or fix the Oysterun Website, or asks for its status, link, access or
password. A design or HTML skill may help write the pages, but publishing on
Oysterun always follows this module. If the user wants hosting somewhere
else, do not set up an Oysterun Website.

Inside a Session, run `"$OYSTERUN_CLI_BIN" website <action> ... --json`. The
Oysterun index skill (`Oysterun/SKILL.md`) explains running commands,
`--json` output, `--help` and confirmation.

## Commands

| Command | What it does |
|---|---|
| `website status` | Whether the Website is set up, enabled and available, its `project_id`, access mode and reason |
| `website url [--path <page path>]` | The link of the Website or of one page (`result.canonical_url` when Remote Ready; `result.local_preview_url` with `origin_kind=local_preview_only` when Local only) |
| `website validate` | Check the site files and settings |
| `website init [--access owner_only\|password\|public] [--dry-run]` | Set up a new Website (default access `owner_only`) and enable it |
| `website enable [--dry-run]` | Turn on a Website that is set up |
| `website disable --confirm` | Turn it off; files are kept |
| `website access get` | Current access mode |
| `website access set --access owner_only\|password\|public --confirm` | Change who can open it |
| `website password set --password <password> --confirm` | Set the password for `password` access |

Inside a Session these commands act on the current project folder. In a
terminal outside Oysterun, or for another folder, add
`--agent-id <project_id>` and, if needed, `--agent-folder <absolute path>`.

Access modes: `owner_only` (only the signed-in user), `password` (anyone with
the password), `public` (anyone with the link). Sharing a Website externally
with `password` or `public` access requires Remote Access (bound to a verified
Apple or Google account). On a **Local only** Host, Websites are available for
local preview on this computer (`origin_kind=local_preview_only`,
`canonical_url: null`, `local_preview_url: "http://localhost:<site_port>/..."`).
Unbinding or deleting the account stops external remote sharing immediately; if
the Host is later bound to a different account, shared Websites stay safe at
`owner_only` until explicitly re-shared by the new owner.

## Read-only requests

`status`, `url` and `validate` only read. When the user only asks about the
Website, do not run `init` or `enable`, change access or password, or create
files.

## Build Or Update The Website

```text
website status
  -> not set up (no site folder or no index.html): website init
  -> set up but disabled: keep its content; enable it after editing
  -> set up and enabled: keep its settings; do not run init again
-> look at the existing site: .oysterun/config.json, index.html, posts,
   pages, reports, assets and navigation
-> write or update the pages
-> website enable (only if it is still disabled)
-> website validate
-> website status
-> website url --path <path of the new or changed page>
-> sessions profile get (skip in a scheduled run, which has no Session)
-> reply with the page link
```

```bash
"$OYSTERUN_CLI_BIN" website status --json
"$OYSTERUN_CLI_BIN" website init --access owner_only --json
"$OYSTERUN_CLI_BIN" website validate --json
"$OYSTERUN_CLI_BIN" website url --path posts/my-first-post/ --json
```

- `website init` creates the missing site folder and settings and enables
  the Website. It never overwrites an existing `index.html`; do not run it
  again to get a fresh template.
- `website enable` needs an existing `index.html`.
- The Website belongs to the project folder, not to one Session; it stays
  available while the folder and its files exist.

## Pages And The Index

Assume the site will hold several posts.

- `index.html` is the posts index, not a post. Put each new article or post in
  `posts/<slug>/index.html` and add a link to it in `index.html`.
- Reports go in `reports/<slug>/index.html`, other pages in `pages/`, and CSS,
  JavaScript, images and fonts in `assets/`. A path the user asks for comes
  first.
- Only when the user asks for a homepage, landing page or single-page app
  does `index.html` hold that content itself.
- Editing `index.html` to add links or improve navigation is normal. Do not
  delete or unlink existing posts, pages, reports or assets unless the user
  asks.
- Use relative links and relative asset paths.

## Phone-First Design

- Design for a 375px-wide phone screen first, then improve the desktop
  layout.
- Every HTML page includes:

  ```html
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  ```

- Make buttons and links easy to tap: at least 44x44 CSS pixels.
- Do not depend on hover-only interactions.
- Avoid fixed widths that make the page scroll sideways.
- Put wide tables, charts and code blocks inside their own scrollable area.
- Add mobile metadata such as `theme-color` when useful.
- Do not claim offline support, installability or a service worker unless you
  built it.

## Done Means

After building or changing the Website, check all of these for the same
folder:

- `website status`: `enabled`, `configured` and `available` are `true`, and
  `reason` reports no problem;
- `index.html` exists in the site folder;
- `website validate` reports the project as valid;
- `website url --path <page>` returns either:
  - on a **Remote Ready** Host: a `canonical_url` with
    `origin_kind=registered_oysterun_managed_tunnel`;
  - on a **Local only** Host: `origin_kind=local_preview_only` with
    `canonical_url: null` and `local_preview_url` (for local preview on this
    computer only — never claim it is a remotely shareable URL; tell the user
    to enable Remote Access in Host Preferences if they want a shareable remote
    link);
- `sessions profile get` shows the Website as enabled, configured and
  available (not in a scheduled run).

Then on a Remote Ready Host, reply with only that page's `canonical_url`, not the index link, a local
file path or a preview, unless the user asks for more (on a Local only Host,
reply with `local_preview_url` and clearly note it is local-only until Remote
Access is enabled). Run `website url`
again every time you give a link, also when the page has not changed; do not
reuse a link from an earlier reply, a note or a file, because the Host's
address can change. Never build a link yourself from `OYSTERUN_HOST_ORIGIN`,
an IP address, port or folder name. If a check fails, report
the exact reason and the smallest next step; do not say the Website is done.
A preview or local server that opens is not proof that the Oysterun Website
works.

## Access, Password And Content

- Change access or the password only when the user asks. Do not change them
  just to make a page reachable.
- Change Website settings with this module, not with
  `sessions profile update`.
- Never print, log or commit a Website password.
- Do not use local servers (`vite`, `python -m http.server`, `npx serve`) or
  `file://` links as the result for the user.

Do not print tokens, passwords or other secrets.
