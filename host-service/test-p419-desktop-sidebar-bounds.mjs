// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deriveSessionSwitcherViewportBounds } from "../dev/client/connectivity/session-switcher-state.mjs";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const component = readFileSync(
  join(root, "dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx"),
  "utf8"
);

const tabletBounds = deriveSessionSwitcherViewportBounds({
  viewport: { offsetTop: 0, height: 800 },
  innerHeight: 800,
});
assert.deepEqual(tabletBounds, { top: 56, height: 744, bottomInset: 0 });

assert.match(
  component,
  /if \(!open \|\| desktop\) \{\s*setViewportBounds\(undefined\);\s*return undefined;\s*\}/,
  "switching to desktop must clear tablet drawer bounds"
);
assert.match(
  component,
  /viewportBounds && !desktop\s*\? \(\{[\s\S]{0,260}?\.\.\.\(phone \? \{\} : \{ top: viewportBounds\.top, height: viewportBounds\.height \}\),/,
  "desktop rendering must not apply stale tablet top or height (P535: a phone is pinned by its own style)"
);

const inlineStyleForPresentation = (desktop, viewportBounds, phone = false) =>
  viewportBounds && !desktop
    ? (phone ? {} : { top: viewportBounds.top, height: viewportBounds.height })
    : {};
assert.deepEqual(inlineStyleForPresentation(false, tabletBounds), { top: 56, height: 744 });
assert.deepEqual(
  inlineStyleForPresentation(true, tabletBounds),
  {},
  "a stale tablet bound carried into desktop produces no inline top or height"
);

process.stdout.write("P419 desktop sidebar stale overlay bounds checks passed\n");
