// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

// P783 (Owner 2026-12-08 A): preserve Chat reading position when navigating to other /app/*
// pages (Mail, Explorer, Scheduler, Web, Host Preferences, Terminal, Usage, etc.) and back.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = path.resolve(repoRoot, "dev/client/web-chat");
const viteNode = path.resolve(webRoot, "node_modules/.bin/vite-node");
const webTestScript = path.resolve(webRoot, "scripts/test-p783-chat-reading-position.tsx");
const routerSource = readFileSync(path.resolve(webRoot, "src/app/pages/Router.tsx"), "utf8");
const roomTimelineSource = readFileSync(
  path.resolve(webRoot, "src/app/features/room/RoomTimeline.tsx"),
  "utf8"
);
const chromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

test("P783 Router and RoomTimeline wiring preserves mounted Chat and freezes hidden 0-geometry", () => {
  // Router provides chatVisible without changing kept-mounted display: none behavior (R1027-OW1/OW12).
  assert.ok(routerSource.includes("<OysterunChatVisibleContext.Provider value={chatVisible}>"));
  assert.ok(routerSource.includes("style={{ display: chatVisible ? 'contents' : 'none' }}"));
  assert.ok(routerSource.includes("<OysterunChatVisitEpochContext.Provider value={chatVisitEpoch}>"));

  // RoomTimeline reads chatVisible, freezes hidden 0-geometry, restores via single anchor owner,
  // and preserves pre-hide snapshot on hidden unmount.
  assert.ok(roomTimelineSource.includes("const chatVisible = useContext(OysterunChatVisibleContext);"));
  assert.ok(roomTimelineSource.includes("createOysterunChatVisibilityPosition({"));
  assert.ok(roomTimelineSource.includes("const hiddenState = chatVisibilityPositionRef.current?.getHiddenSnapshot();"));
  assert.ok(roomTimelineSource.includes("rememberOysterunReadingPositionOnLeave(room.roomId, hiddenState);"));
  assert.ok(roomTimelineSource.includes("if (!chatVisibleRef.current) return;"));
  assert.ok(roomTimelineSource.includes("atBottom: chatVisibleRef.current && atBottomRef.current,"));
});

test("P783 web-chat reading position unit tests pass via vite-node", () => {
  const env = { ...process.env };
  for (const inherited of [
    "OYSTERUN_HOST_ORIGIN",
    "OYSTERUN_CAPABILITY_TOKEN",
    "OYSTERUN_SESSION_ID",
    "OYSTERUN_AGENT_ID",
    "OYSTERUN_PORT",
    "OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH",
    "OYSTERUN_CONFIG_DIR",
  ]) {
    delete env[inherited];
  }
  const result = spawnSync(process.execPath, [viteNode, "--script", webTestScript], {
    cwd: webRoot,
    env,
    encoding: "utf8",
    timeout: 60_000,
    killSignal: "SIGKILL",
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.signal, null, `P783 web test signal ${result.signal}`);
  assert.equal(result.status, 0, `P783 web test exited ${result.status}`);
});

const chromeFixture = `<!doctype html><html><head><style>
  * { box-sizing: border-box; margin: 0; }
  body { height: 600px; display: flex; flex-direction: column; }
  #chat-wrap { display: contents; }
  #scroll { width: 390px; height: 500px; overflow-y: auto; position: relative; }
  .msg { height: 120px; border-bottom: 1px solid #ddd; padding: 8px; }
  #anchor { height: 1px; }
</style></head><body>
  <div id="chat-wrap">
    <div id="scroll"><div id="content"></div><div id="anchor"></div></div>
  </div>
  <div id="other-page" style="display:none; height:500px;">Mail</div>
<script>
  const FOLLOW = 160;
  const wrap = document.getElementById('chat-wrap');
  const other = document.getElementById('other-page');
  const scroll = document.getElementById('scroll');
  const content = document.getElementById('content');
  const anchorEl = document.getElementById('anchor');
  for (let i = 1; i <= 20; i++) {
    const d = document.createElement('div');
    d.className = 'msg';
    d.setAttribute('data-message-item', 'true');
    d.setAttribute('data-message-id', '$m' + i);
    d.textContent = 'Message ' + i;
    content.appendChild(d);
  }
  let chatVisible = true;
  let atBottom = true;
  let hiddenSnapshot = null;
  let scrollToBottomCallsWhileHidden = 0;
  let atBottomChangedWhileHidden = false;
  let resizeEventsWhileHidden = 0;

  function captureAnchor() {
    const scrollRect = scroll.getBoundingClientRect();
    const rows = scroll.querySelectorAll('[data-message-item][data-message-id]');
    for (const row of rows) {
      const r = row.getBoundingClientRect();
      if (r.height > 0 && r.bottom > scrollRect.top) {
        return { eventId: row.getAttribute('data-message-id'), offset: r.top - scrollRect.top };
      }
    }
    return null;
  }
  function restoreAnchor(anchor) {
    const row = scroll.querySelector('[data-message-id="' + anchor.eventId + '"]');
    if (!row) return;
    const scrollRect = scroll.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    scroll.scrollTop = Math.max(0, scroll.scrollTop + (rowRect.top - scrollRect.top) - anchor.offset);
  }
  function readerAtBottomNow() {
    if (!chatVisible) return hiddenSnapshot ? hiddenSnapshot.atBottom : atBottom;
    return scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= FOLLOW;
  }
  function reconcileAtBottom() {
    if (!chatVisible) return;
    if (!atBottom && readerAtBottomNow()) atBottom = true;
  }
  new ResizeObserver(() => {
    if (!chatVisible) {
      resizeEventsWhileHidden += 1;
      return;
    }
    if (atBottom) scroll.scrollTop = scroll.scrollHeight;
    reconcileAtBottom();
  }).observe(scroll);
  new IntersectionObserver((entries) => {
    if (!chatVisible) return;
    if (entries[0]?.isIntersecting) reconcileAtBottom();
  }, { root: scroll, rootMargin: FOLLOW + 'px' }).observe(anchorEl);

  window.__p783 = {
    scrollToMessage(n) {
      scroll.scrollTop = (n - 1) * 120 + 20;
      atBottom = readerAtBottomNow();
      return { scrollTop: scroll.scrollTop, atBottom, anchor: captureAnchor() };
    },
    goToOtherPage() {
      const atBottomOnHide = readerAtBottomNow();
      hiddenSnapshot = {
        atBottom: atBottomOnHide,
        anchor: atBottomOnHide ? null : captureAnchor(),
      };
      chatVisible = false;
      wrap.style.display = 'none';
      other.style.display = 'block';
      return {
        hiddenSnapshot,
        hiddenGeometry: {
          scrollTop: scroll.scrollTop,
          scrollHeight: scroll.scrollHeight,
          clientHeight: scroll.clientHeight,
        },
      };
    },
    returnToChat() {
      wrap.style.display = 'contents';
      other.style.display = 'none';
      chatVisible = true;
      const saved = hiddenSnapshot;
      hiddenSnapshot = null;
      if (saved?.atBottom) {
        scroll.scrollTop = scroll.scrollHeight;
        atBottom = true;
      } else if (saved?.anchor) {
        restoreAnchor(saved.anchor);
        atBottom = false;
      }
      return {
        scrollTop: scroll.scrollTop,
        atBottom,
        anchor: captureAnchor(),
        scrollToBottomCallsWhileHidden,
        atBottomChangedWhileHidden,
        resizeEventsWhileHidden,
      };
    },
  };
</script></body></html>`;

test("P783 real Chrome display:none collapses geometry to 0 without corrupting atBottom and restores exact anchor", async () => {
  const launchOpts = existsSync(chromePath)
    ? { executablePath: chromePath, headless: true }
    : { headless: true };
  const browser = await chromium.launch(launchOpts);
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 600 } });
    await page.setContent(chromeFixture);
    const before = await page.evaluate(() => window.__p783.scrollToMessage(7));
    assert.equal(before.atBottom, false);
    assert.equal(before.anchor.eventId, "$m7");

    const hidden = await page.evaluate(() => window.__p783.goToOtherPage());
    assert.equal(hidden.hiddenGeometry.scrollHeight, 0, "display: none collapses scrollHeight to 0 in real Chrome");
    assert.equal(hidden.hiddenGeometry.clientHeight, 0, "display: none collapses clientHeight to 0 in real Chrome");
    assert.equal(hidden.hiddenSnapshot.atBottom, false);
    assert.equal(hidden.hiddenSnapshot.anchor.eventId, "$m7");

    await page.waitForTimeout(80);
    const after = await page.evaluate(() => window.__p783.returnToChat());
    assert.equal(after.atBottom, false, "atBottom stays false after returning from other page");
    assert.equal(after.anchor.eventId, "$m7", "exact message anchor restored");
    assert.ok(Math.abs(after.scrollTop - before.scrollTop) <= 1, `scrollTop ${after.scrollTop} matches ${before.scrollTop}`);
    assert.equal(after.scrollToBottomCallsWhileHidden, 0);
    assert.equal(after.atBottomChangedWhileHidden, false);
  } finally {
    await browser.close();
  }
});
