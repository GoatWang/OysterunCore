// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

// R1025-F13: a reader at the bottom stays there when the messages themselves get taller. The real
// OysterunContentBottomFollow module (bundled for Chrome) runs on a fixture laid out like RoomTimeline: scroll area,
// message column with the floating-layer bottom space (layer height + 24 px), the floating layer with a typing line,
// and RoomTimeline's existing layer observer (syncFloatingComposerHeight + follow at the bottom). RoomTimeline's
// wiring is read from its source. Not HP evidence.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webChatRoot = path.join(repoRoot, 'dev/client/web-chat');
const webChatRequire = createRequire(path.join(webChatRoot, 'package.json'));
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const roomTimelineSource = readFileSync(path.join(webChatRoot, 'src/app/features/room/RoomTimeline.tsx'), 'utf8');

test('R1025-F13 RoomTimeline observes its message column with the content follow', () => {
  assert.ok(
    roomTimelineSource.includes(
      "import { observeOysterunContentBottomFollow } from '../../../oysterun/OysterunContentBottomFollow';"
    )
  );
  const start = roomTimelineSource.indexOf('// R1025-F13: a reader at the bottom also stays there');
  assert.ok(start > 0, 'RoomTimeline has the R1025-F13 content follow');
  const block = roomTimelineSource.slice(start, start + 900);
  assert.ok(block.includes('const content = scrollContentRef.current;'));
  assert.ok(block.includes('observeOysterunContentBottomFollow(content, getScrollElement, () => ({'));
  // P783: the follow applies only while the Chat is the shown page (a parked Chat keeps its reading position).
  assert.ok(block.includes('atBottom: chatVisibleRef.current && atBottomRef.current,'));
  assert.ok(block.includes('touchIdle: touchGate.isIdle(),'));
  assert.ok(block.includes('focusUntilMs: routeCHostOwnerFocusUntilRef.current,'));
  assert.ok(roomTimelineSource.includes('ref={scrollContentRef}'));
});

const { build } = await import(pathToFileURL(webChatRequire.resolve('esbuild')).href);
const bundled = await build({
  entryPoints: [path.join(webChatRoot, 'src/oysterun/OysterunContentBottomFollow.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'F13',
  target: 'es2020',
});
const moduleScript = bundled.outputFiles[0].text;

const fixture = () => `<!doctype html><html><head><style>
  * { box-sizing: border-box; margin: 0; }
  #page { position: relative; width: 375px; height: 812px; overflow: hidden; }
  #scroll { height: 812px; overflow-y: auto; overscroll-behavior-y: contain; }
  #content { display: flex; flex-direction: column; justify-content: flex-end; min-height: 100%;
    padding: 24px 0 calc(var(--oysterun-floating-composer-height, 0px) + 24px); }
  .row { height: 120px; border-bottom: 1px solid #ccc; }
  #layer { position: absolute; left: 0; right: 0; bottom: 0; }
  #typing { height: 20px; display: none; }
  #card { height: 48px; }
  #gap { height: 44px; }
</style></head><body><div id="page"><div id="root">
  <div id="scroll"><div id="content"></div></div>
</div>
  <div id="layer"><div id="typing">Claude is typing...</div><div id="card"></div><div id="gap"></div></div>
</div>
<script>${moduleScript}</script>
<script>
  const scroll = document.getElementById('scroll'), content = document.getElementById('content');
  const layer = document.getElementById('layer'), root = document.getElementById('root');
  for (let i = 0; i < 30; i += 1) { const r = document.createElement('div'); r.className = 'row'; content.appendChild(r); }
  window.state = { atBottom: true, touchIdle: true, focusGuardActive: false };
  window.scrollWrites = 0;
  // RoomTimeline's floating-layer observer (P409, unchanged): the layer height variable, then the bottom follow.
  new ResizeObserver(() => {
    root.style.setProperty('--oysterun-floating-composer-height', Math.round(layer.getBoundingClientRect().height) + 'px');
    if (window.state.atBottom) scroll.scrollTo({ top: Math.round(scroll.scrollHeight - scroll.offsetHeight) });
  }).observe(layer);
  window.attachContentFollow = () => F13.observeOysterunContentBottomFollow(content, () => scroll, () => window.state);
  window.dist = () => Math.round(scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop);
  window.lastRow = () => content.lastElementChild;
  // Space between the last message and the floating layer (24 px when the message column ends at the bottom).
  window.clearance = () => Math.round(layer.getBoundingClientRect().top - window.lastRow().getBoundingClientRect().bottom);
  window.toBottom = () => { scroll.scrollTop = scroll.scrollHeight; };
  // Per painted frame: the clearance and scrollTop for the given number of frames. Animation frame callbacks run
  // before layout and the ResizeObservers of the same frame, so each sample is taken right after its frame (a task
  // queued from the frame callback), which is the state that frame painted.
  window.frames = (n) => new Promise((resolve) => {
    const out = [];
    const step = () => setTimeout(() => {
      out.push({ clearance: window.clearance(), st: Math.round(scroll.scrollTop), dist: window.dist() });
      if (out.length < n) requestAnimationFrame(step); else resolve(out);
    }, 0);
    requestAnimationFrame(step);
  });
  scroll.addEventListener('scroll', () => { window.scrollWrites += 1; }, { passive: true });
</script></body></html>`;

const browser = await chromium.launch({ headless: true, executablePath: existsSync(chromePath) ? chromePath : undefined });
test.after(() => browser.close());

const open = async (attach) => {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  await page.setContent(fixture());
  await page.waitForTimeout(200);
  await page.evaluate(() => window.toBottom());
  if (attach) await page.evaluate(() => window.attachContentFollow());
  await page.evaluate(() => window.frames(3));
  assert.equal(await page.evaluate(() => window.dist()), 0, 'starts at the bottom');
  return page;
};

test('R1025-F13 at the bottom, the own message grows by 40 px (Cancel control): followed in the same frame', async () => {
  for (const attach of [false, true]) {
    const page = await open(attach);
    await page.evaluate(() => { window.lastRow().style.height = '160px'; });
    const frames = await page.evaluate(() => window.frames(4));
    if (attach) {
      for (const f of frames) assert.equal(f.dist, 0, `followed on every painted frame: ${JSON.stringify(frames)}`);
      assert.equal(frames[0].clearance, 24);
    } else {
      // Without the content follow (Beta dea7ee528): 40 px from the bottom, the message's last 40 px behind the layer.
      assert.equal(frames.at(-1).dist, 40, `control without the content follow: ${JSON.stringify(frames)}`);
    }
    await page.close();
  }
});

test('R1025-F13 a reply whose one-frame bottom follow did not run is followed by the content follow', async () => {
  const page = await open(true);
  // The reply row is added and nothing else scrolls (the live bottom transaction was dropped or stays pending).
  await page.evaluate(() => { const r = document.createElement('div'); r.className = 'row'; r.style.height = '600px'; document.getElementById('content').appendChild(r); });
  const frames = await page.evaluate(() => window.frames(3));
  for (const f of frames) assert.equal(f.dist, 0, `the reply is shown at the bottom on the first painted frame: ${JSON.stringify(frames)}`);
  assert.equal(frames[0].clearance, 24);
  await page.close();
});

test('R1025-F13 a reader 200 px up is not pulled down; neither a finger on the screen nor a message focus', async () => {
  const cases = [
    { label: 'reader 200 px up (atBottom false)', state: { atBottom: false, touchIdle: true, focusGuardActive: false }, up: 200 },
    { label: 'finger on the screen', state: { atBottom: true, touchIdle: false, focusGuardActive: false }, up: 0 },
    { label: 'message focus guard', state: { atBottom: true, touchIdle: true, focusGuardActive: true }, up: 0 },
  ];
  for (const c of cases) {
    const page = await open(true);
    await page.evaluate(({ state, up }) => {
      window.state = state;
      const s = document.getElementById('scroll'); s.scrollTop -= up;
    }, c);
    await page.evaluate(() => window.frames(2));
    const before = await page.evaluate(() => document.getElementById('scroll').scrollTop);
    await page.evaluate(() => {
      window.lastRow().style.height = '160px';
      const r = document.createElement('div'); r.className = 'row'; r.style.height = '600px'; document.getElementById('content').appendChild(r);
    });
    const frames = await page.evaluate(() => window.frames(4));
    for (const f of frames) assert.equal(f.st, Math.round(before), `${c.label}: not moved (${JSON.stringify(frames)})`);
    await page.close();
  }
});

test('R1025-F13 + R1025-F10: the typing line appearing and disappearing moves nothing by more than 2 px', async () => {
  const page = await open(true);
  for (const show of [true, false, true, false]) {
    const writesBefore = await page.evaluate(() => window.scrollWrites);
    await page.evaluate((s) => { document.getElementById('typing').style.display = s ? 'block' : 'none'; }, show);
    const frames = await page.evaluate(() => window.frames(4));
    for (const f of frames) {
      assert.ok(Math.abs(f.clearance - 24) <= 2, `typing ${show ? 'on' : 'off'}: last message ${f.clearance} px above the layer (${JSON.stringify(frames)})`);
      assert.equal(f.dist, 0);
    }
    const writes = (await page.evaluate(() => window.scrollWrites)) - writesBefore;
    assert.ok(writes <= 1, `typing ${show ? 'on' : 'off'}: one scroll position change at most (got ${writes})`);
  }
  await page.close();
});
