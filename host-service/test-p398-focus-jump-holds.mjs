// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

// P398: a Chat opened at a message (?focus_event_id from search Open, the CLI open_url, Resume) stays at that
// message when rows grow or arrive after the jump. HP measured the late-loading shape: the timeline became 143 px
// taller after the jump and the bottom follows (content growth R1025-F13, composer and Chat area resizes) pulled
// the reader to the latest message in about half the runs, because bottom-following started on. The real
// OysterunContentBottomFollow module (bundled for Chrome) runs on a fixture laid out like RoomTimeline, with
// RoomTimeline's composer-layer follow; RoomTimeline's wiring is read from its source. Not HP evidence.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webChatRoot = path.join(repoRoot, 'dev/client/web-chat');
const webChatRequire = createRequire(path.join(webChatRoot, 'package.json'));
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const roomTimelineSource = readFileSync(path.join(webChatRoot, 'src/app/features/room/RoomTimeline.tsx'), 'utf8');

test('P398 RoomTimeline: a focus link starts without bottom-following; every jump to a message leaves the bottom', () => {
  assert.match(
    roomTimelineSource,
    /useState<boolean>\(\(\) =>\s*oysterunTimelineStartsAtBottom\(\{\s*focusEventId: eventId,\s*readingPositionRestored: Boolean\(readingPositionRestore\),\s*\}\),?\s*\)/
  );
  // The focus load (cold open with ?focus_event_id, or a target outside the loaded range).
  const load = roomTimelineSource.slice(roomTimelineSource.indexOf('const loadEventTimeline = useEventTimelineLoader('));
  assert.match(
    load.slice(0, 900),
    /atBottomRef\.current = false;\s*setAtBottom\(false\);\s*reconcileAtBottom\(\);\s*setFocusItem\(\{/
  );
  // The in-place jump to a loaded message (P311 search Open in the retained Chat).
  const open = roomTimelineSource.slice(roomTimelineSource.indexOf('const handleOpenEvent = useCallback('));
  assert.match(open.slice(0, 1300), /atBottomRef\.current = false;\s*setAtBottom\(false\);\s*reconcileAtBottom\(\);\s*const scrolled = scrollToItem\(/);
});

const { build } = await import(pathToFileURL(webChatRequire.resolve('esbuild')).href);
const bundled = await build({
  entryPoints: [path.join(webChatRoot, 'src/oysterun/OysterunContentBottomFollow.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'F',
  target: 'es2020',
});
const moduleScript = bundled.outputFiles[0].text;

// 30 rows; row 12 is the searched message ("anchor-marker-kilo"), row 13 a tall reply (the 80-line answer).
const fixture = () => `<!doctype html><html><head><style>
  * { box-sizing: border-box; margin: 0; }
  #page { position: relative; width: 1440px; height: 900px; overflow: hidden; }
  #scroll { height: 900px; overflow-y: auto; }
  #content { display: flex; flex-direction: column; justify-content: flex-end; min-height: 100%;
    padding: 24px 0 calc(var(--oysterun-floating-composer-height, 0px) + 24px); }
  .row { height: 70px; border-bottom: 1px solid #ccc; }
  #layer { position: absolute; left: 0; right: 0; bottom: 0; }
  #card { height: 48px; }
</style></head><body><div id="page"><div id="root">
  <div id="scroll"><div id="content"></div></div>
</div><div id="layer"><div id="card"></div></div></div>
<script>${moduleScript}</script>
<script>
  const scroll = document.getElementById('scroll'), content = document.getElementById('content');
  const layer = document.getElementById('layer'), root = document.getElementById('root');
  for (let i = 0; i < 30; i += 1) {
    const r = document.createElement('div'); r.className = 'row'; r.id = 'row' + i;
    if (i === 13) r.style.height = '1650px';
    content.appendChild(r);
  }
  window.target = () => document.getElementById('row12');
  window.open = (focusEventId) => {
    // RoomTimeline: the initial follow state, then the composer-layer follow (P409) and the content follow
    // (R1025-F13), both scrolling to the bottom only while bottom-following is on.
    window.state = { atBottom: F.oysterunTimelineStartsAtBottom({ focusEventId, readingPositionRestored: false }),
      touchIdle: true, focusGuardActive: false };
    new ResizeObserver(() => {
      root.style.setProperty('--oysterun-floating-composer-height', Math.round(layer.getBoundingClientRect().height) + 'px');
      if (window.state.atBottom) scroll.scrollTo({ top: scroll.scrollHeight });
    }).observe(layer);
    F.observeOysterunContentBottomFollow(content, () => scroll, () => window.state);
    if (focusEventId) {
      // The focus load: the jump to the message (centered, instant) and, with the fix, leaving the bottom.
      window.state.atBottom = false;
      const t = window.target(), s = scroll.getBoundingClientRect(), r = t.getBoundingClientRect();
      scroll.scrollTop += r.top - s.top - (s.height - r.height) / 2;
    } else {
      scroll.scrollTop = scroll.scrollHeight;
    }
  };
  // The late-loading shape seen in HP: after the jump the timeline grows by 143 px (a row drawn late and a
  // row that grows after it is drawn), then the composer layer settles.
  window.lateLoad = () => {
    const extra = document.createElement('div'); extra.className = 'row'; extra.style.height = '83px'; content.appendChild(extra);
    document.getElementById('row28').style.height = '130px';
    document.getElementById('card').style.height = '56px';
  };
  window.targetTop = () => Math.round(window.target().getBoundingClientRect().top - scroll.getBoundingClientRect().top);
  window.dist = () => Math.round(scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop);
  window.frames = (n) => new Promise((resolve) => {
    const out = [];
    const step = () => setTimeout(() => {
      out.push({ top: window.targetTop(), dist: window.dist() });
      if (out.length < n) requestAnimationFrame(step); else resolve(out);
    }, 0);
    requestAnimationFrame(step);
  });
</script></body></html>`;

const browser = await chromium.launch({ headless: true, executablePath: existsSync(chromePath) ? chromePath : undefined });
test.after(() => browser.close());

const openPage = async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.setContent(fixture());
  await page.waitForTimeout(100);
  return page;
};

test('P398 a Chat opened at a message stays there when rows load or grow after the jump', async () => {
  assert.equal(
    await (await openPage()).evaluate(() => F.oysterunTimelineStartsAtBottom({ focusEventId: '$kilo', readingPositionRestored: false })),
    false
  );
  for (let run = 0; run < 5; run += 1) {
    const page = await openPage();
    await page.evaluate(() => window.open('$kilo'));
    await page.evaluate(() => window.frames(2));
    const jumped = await page.evaluate(() => window.targetTop());
    assert.ok(jumped > 0 && jumped < 900, `the message is in view after the jump (${jumped})`);
    await page.evaluate(() => window.lateLoad());
    const frames = await page.evaluate(() => window.frames(4));
    for (const f of frames) {
      assert.equal(f.top, jumped, `run ${run}: the message stays where the jump put it (${JSON.stringify(frames)})`);
      assert.ok(f.dist > 0, 'not pulled to the bottom');
    }
    await page.close();
  }
});

test('P398 control: with bottom-following on at the jump (before the fix) the same late load pulls to the bottom', async () => {
  const page = await openPage();
  await page.evaluate(() => {
    window.open('$kilo');
    window.state.atBottom = true; // the old start state, never turned off by a downward jump
  });
  await page.evaluate(() => window.frames(2));
  await page.evaluate(() => window.lateLoad());
  const frames = await page.evaluate(() => window.frames(4));
  assert.equal(frames.at(-1).dist, 0, `pulled to the bottom (${JSON.stringify(frames)})`);
  assert.ok(frames.at(-1).top < 0, 'the searched message is above the view');
  await page.close();
});

test('P398 a Chat opened without a message still starts at and follows the bottom', async () => {
  const page = await openPage();
  assert.equal(await page.evaluate(() => F.oysterunTimelineStartsAtBottom({ focusEventId: undefined, readingPositionRestored: false })), true);
  assert.equal(await page.evaluate(() => F.oysterunTimelineStartsAtBottom({ focusEventId: undefined, readingPositionRestored: true })), false);
  await page.evaluate(() => window.open(undefined));
  await page.evaluate(() => window.frames(2));
  await page.evaluate(() => window.lateLoad());
  const frames = await page.evaluate(() => window.frames(4));
  assert.equal(frames.at(-1).dist, 0, `follows the bottom (${JSON.stringify(frames)})`);
  await page.close();
});
