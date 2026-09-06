---
name: oysterun-website
description: Use for Oysterun Website lifecycle and inspection through the P86 CLI, including create, build, prepare, publish, expose, enable, repair, update, status, URL, validate, init, access, and password operations for the current Browser Root project.
metadata:
  short-description: Manage Oysterun websites
---

# Oysterun Website

Canonical product skill source lives at `skills/oysterun-website/`. Generated mirrors live at `.codex/skills/Oysterun/modules/oysterun-website/`, `host-service/assets/product-skills/oysterun-website/`, and `host-service/assets/product-skills/Oysterun/modules/oysterun-website/`. Run `node tool_scripts/sync_product_skills_to_codex.mjs` after changing this skill and `node tool_scripts/check_product_skill_mirrors.mjs` before review.

Use this module skill for normal product Website operations. It wraps the P86 product CLI contract:

```text
oysterun website <action> [options]
```

The helper delegates to the same CLI surface:

```bash
node .codex/skills/Oysterun/modules/oysterun-website/scripts/oysterun_website.mjs validate --agent-id <agent_id> --agent-folder /absolute/agent
```

When Host injects this skill into a live session, the helper path is:

```bash
node .claude/skills/Oysterun/modules/oysterun-website/scripts/oysterun_website.mjs status --agent-id <agent_id>
```

## When This Skill Is Required

Use this skill when the user asks to create, build, prepare, publish, expose,
enable, repair, or update the Oysterun Website belonging to the current
Browser Root project or canonical AgentFolder. It also owns Website status,
URL, validation, access, password, initialization, enable, and disable
requests.

A visual-design, HTML-authoring, local-preview, or external-hosting skill may
help author content, but it does not replace the Oysterun Website lifecycle. A
page on an external Sites product or temporary local server does not enable
the Website block in Oysterun Session Profile. When the user asks for external
hosting only, do not silently initialize, enable, or otherwise mutate an
Oysterun Website. When the user asks for the Agent's Oysterun Website, the
lifecycle in this skill is mandatory.

## Commands

- `status`
- `url [--path <relative-deliverable-route>]`
- `validate`
- `init`
- `enable`
- `disable --confirm` or `disable --dry-run`
- `access get`
- `access set --confirm` or `access set --dry-run`
- `password set --confirm` or `password set --dry-run`

## P183/P307 Runtime Authority

P183/P307 runtime authority alignment makes all installed product skill commands
usable from a live Host session through Host-injected product runtime
environment:
`OYSTERUN_HOST_ORIGIN`, `OYSTERUN_CAPABILITY_TOKEN`, `OYSTERUN_SESSION_ID`,
`OYSTERUN_AGENT_ID`, and `OYSTERUN_CLI_BIN`. Inside a live Host session,
helper scripts and direct command examples must execute the injected CLI from
`OYSTERUN_CLI_BIN`; do not call bare `oysterun`, because it may resolve to a
globally installed package with older command behavior. That authority is
Host-wide for installed Oysterun product skills. Website commands still use
typed CLI fields such as `--agent-id` and `--agent-folder`; they must not bypass
website validation or raw Host APIs. Do not ask an in-session agent to run
dashboard login for these commands. Explicit `--token` is the operator override;
external operator shells may still use dashboard CLI auth.

## Resolve Exact Authority Before Mutation

Before authoring or mutating Website state, resolve all four of these:

- the exact Browser Root `project_id`;
- the exact canonical AgentFolder;
- the injected `OYSTERUN_CLI_BIN`; and
- current Website status.

Inside a live Host Session, use the injected runtime authority and exact
AgentFolder. The CLI's `--agent-id` field is compatibility-shaped input that
must resolve the exact Browser Root project and canonical AgentFolder; Session
`agent_id` is not independent Website eligibility or routing authority. A
matching display name, URL slug, cached route, or simple path prefix is not
sufficient authority.

If the folder is outside Browser Root, ambiguous, collided, missing, or does
not match the requested project, fail closed. Do not create `.oysterun`, a site
folder, or Website configuration for an unresolved target.

## Site Contract

- Shared agent config: `.oysterun/config.json`
- Local private overrides: `.oysterun/local.json`
- Default website root: `.oysterun/site`
- Shared website config keys: `web.root`, `web.access`, and `web.enabled`
- Supported `web.access` values: `owner_only`, `password`, `public`
- Canonical browser route: `/sites/<project_id>/...`
- Required entry page: `.oysterun/site/index.html`
- The Website belongs to the Browser Root project and its derived `project_id`, not to one Session or an independently authoritative Session `agent_id`.
- The Website remains available while the canonical AgentFolder and site files exist.

Use `owner_only` for a newly initialized Website unless the user or an
applicable Agent file explicitly requires `password` or `public`.

## Read-Only Boundary

`status`, `url`, and `validate` requests are read-only. Inspection-only work
must not call `website init` or `website enable`, change access or password,
create config or site files, or turn a disabled Website on. Report the exact
non-secret state without trying to make a read-only query pass.

## Mandatory Initialization State Machine

For an Oysterun Website create, build, prepare, publish, expose, enable,
repair, or update request, use this sequence for one exact target:

```text
resolve exact Browser Root project_id, canonical AgentFolder, and OYSTERUN_CLI_BIN
  -> website status
  -> site root or index is missing or Website is uninitialized
       -> website init before treating it as an initialized authoring target
  -> initialized but disabled
       -> preserve existing content and plan website enable
  -> initialized and enabled
       -> preserve current settings and do not initialize again
  -> inspect existing Website structure and applicable Agent files
  -> author or update the Website
  -> website enable only when the initialized target remains disabled
  -> website validate
  -> website status
  -> website url --path <exact-deliverable-route>
  -> sessions profile get for Session Profile Website projection
  -> report completion only after every terminal check passes
```

Use the injected CLI for direct commands inside a live Session, for example:

```bash
"$OYSTERUN_CLI_BIN" website status --agent-id <project_id> --agent-folder /absolute/agent
"$OYSTERUN_CLI_BIN" website init --agent-id <project_id> --agent-folder /absolute/agent --access owner_only
"$OYSTERUN_CLI_BIN" website validate --agent-id <project_id> --agent-folder /absolute/agent
"$OYSTERUN_CLI_BIN" website status --agent-id <project_id> --agent-folder /absolute/agent
"$OYSTERUN_CLI_BIN" website url --agent-id <project_id> --agent-folder /absolute/agent --path posts/<slug>/
"$OYSTERUN_CLI_BIN" sessions profile get
```

Run `website init` when the site root or required index is missing or the
Website is otherwise uninitialized. Initialization creates missing scaffold
and configuration state and enables the exact Website. It must happen before
the Agent treats that target as an initialized Oysterun Website or authors
against its scaffold.

Initialization is idempotent and non-overwriting for an existing
`index.html`. Do not run `website init` again merely to obtain a fresh
template. An initialized, disabled Website keeps its content and is enabled
after authoring. An initialized, enabled Website keeps its access, password,
content, and other settings while authoring continues.

`website enable` requires an initialized site with an existing `index.html`;
it does not author content or create a fake enabled state. `website disable
--confirm` persists `web.enabled=false` and does not delete Website files.

## Website Authoring And Index Policy

After the required state decision, inspect `.oysterun/config.json`, the
resolved site root, existing posts, pages, reports, assets, navigation, and
applicable Agent files before editing. Then write browser-facing files under
the resolved site root:

   - `index.html` is mandatory.
   - New articles or posts should live under `posts/<slug>/index.html` by
     default and be linked from `index.html`.
   - CSS, JS, images, and fonts should live under `assets/`.
   - Normal pages should live under `pages/` or clear route-owned subfolders.
   - Report pages should live under `reports/` and be linked from `index.html`.

Use relative links and relative asset paths. Keep source preview paths separate
from browser routes: `.oysterun/site/index.html` is a source path, while
`/sites/<project_id>/` is the canonical browser route.

For an ordinary request to add a new Website article or post, keep
`index.html` as the durable posts index, add the new relative post link, and
return the new post rather than turning the new post into the homepage. Do not
delete or orphan existing posts, reports, pages, navigation, or assets. Reports
retain their `reports/<slug>/index.html` convention, and a user-specified route
takes precedence over the default post route.

`index.html` is the canonical entry point, not an immutable evidence file. It
may be intentionally updated when adding index entries, improving navigation,
changing the site shell, or implementing the user's requested design. Replacing
it with the new deliverable is appropriate only when the user explicitly asks
for a homepage, landing page, single-page application, or other index-owned
deliverable. For a multi-post or multi-page Website, keep a usable entry point.

An isolated or single-page `index.html` is valid when the user explicitly
requests it, an applicable Agent file requires it, or the Website is an
intentional single-page application or bounded single-page deliverable. Do not
mistake one newly authored preview page for an existing multi-page Website.
This intentional authoring policy does not change `website init`: runtime
initialization still preserves an existing index.

## Terminal Readiness

Writing Website files, passing source validation, or opening any reachable URL
is not completion proof. After authoring, publishing, initialization, enable,
repair, or update work, re-read and verify all of these for the exact target:

- `website.enabled = true`;
- `website.configured = true`;
- `website.available = true`;
- `website.reason` has no disabled or unavailable result;
- the resolved AgentFolder equals the intended Browser Root project folder;
- the required `index.html` exists under the effective `web.root`;
- `website validate` identifies the exact project as valid and available;
- `website url --path <exact-deliverable-route>` returns
  `origin_kind=registered_oysterun_managed_tunnel` and the absolute
  `canonical_url` for that exact existing page; and
- `sessions profile get` projects Website as enabled, configured, and
  available for the same exact Session target.

After creating or updating a page, post, or report, the default user reply
provides only that deliverable's `canonical_url` as the Website link. Do not
default to the Website index URL, Explorer Preview, File Preview, a local
source path, or additional Website metadata. Include the index, status, source
path, route metadata, or other information only when the user explicitly asks
for it. Never guess or construct a Host origin, IP address, port, Tunnel
domain, `project_id`, or route. An external or local preview that remains
reachable while Oysterun Website status or Session Profile is disabled does
not satisfy this contract.

`website url` without `--path` remains a read-only compatibility request for
the Website index. It is not the completion URL for a newly authored post.
When canonical managed-route resolution fails, report the exact non-secret
reason instead of substituting a Direct URL, CLI transport origin, preview, or
index URL.

If a terminal check fails, report the exact non-secret state and the smallest
corrective step. Do not claim that the Oysterun Website is complete.

## Existing Content, Access, And Password Safety

- Do not change existing access mode or password merely to make content
  reachable.
- Use `--dry-run` before access or password changes unless the route explicitly
  authorizes mutation.
- Never print, log, commit, or expose a Website password.
- Do not delete existing posts, pages, reports, assets, configuration, or
  content unless the user explicitly authorizes that exact removal.
- Intentional editing or replacement of `index.html` under the index policy is
  allowed and is not itself deletion of the Website.

## Phone-First Requirements

- Design for a 375px-wide phone viewport first, then enhance desktop.
- Every HTML page should include:

```html
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
```

- Keep controls tap-friendly, generally at least `44x44` CSS pixels.
- Do not depend on hover-only interactions.
- Avoid fixed-width layouts that cause horizontal overflow.
- Put wide tables, charts, code blocks, and dense content inside explicit scrollable regions.
- Include mobile-friendly metadata such as `theme-color` when useful.
- Do not claim offline support, installability, or service-worker behavior unless implemented.

## Guardrails

- Do not require `vite`, `python -m http.server`, `npx serve`, Django, or any localhost server for the final Oysterun user flow.
- Do not tell users to open `file://` URLs or fixed-IP report URLs.
- Do not call website Host endpoints directly from this skill.
- Website enable/disable is persisted agent-folder state, not a
  current-session-only runtime override.
- Do not print tokens, cookies, passwords, auth headers, raw profile files, or raw website passwords.
