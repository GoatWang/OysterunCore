// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

// R1025-F10 (Owner choice A): while "<agent> is typing" shows above the floating composer, Jump to Latest and the
// message arrows sit 12 px above it, with 0 px overlap: keyboard closed, keyboard open (input focus, P409 Q2 A) and on
// every frame of the 250 ms gap transition between them, at iPhone size. The real stylesheets (floating composer,
// typing line, folds, theme) are laid out in Chrome on a fixture with RoomView's structure; the button expression is
// read from RoomTimeline's source. Not HP evidence.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webChatRoot = path.join(repoRoot, 'dev/client/web-chat');
const webChatRequire = createRequire(path.join(webChatRoot, 'package.json'));
const importFromWebChat = (name) => import(pathToFileURL(webChatRequire.resolve(name)).href);
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const roomTimelinePath = path.join(webChatRoot, 'src/app/features/room/RoomTimeline.tsx');
const roomTimelineSource = readFileSync(roomTimelinePath, 'utf8');

function floatingControlGap(source) {
  const match = source.match(/bottom:\s*`calc\(\$\{FLOATING_COMPOSER_HEIGHT\} \+ (\d+)px\)`/);
  assert.ok(match, 'RoomTimeline must expose the floating-control gap in its bottom expression');
  return Number(match[1]);
}

async function compileStyles(relativePath) {
  const { compile, processVanillaFile } = await importFromWebChat('@vanilla-extract/integration');
  const filePath = path.join(webChatRoot, relativePath);
  const previous = process.cwd();
  process.chdir(webChatRoot);
  try {
    const { source } = await compile({ filePath, cwd: webChatRoot });
    const css = [];
    const js = await processVanillaFile({
      source,
      filePath,
      outputCss: true,
      identOption: 'debug',
      serializeVirtualCssPath: async ({ source: cssSource }) => {
        css.push(cssSource);
        return '';
      },
    });
    const exports = Object.fromEntries(
      [...js.matchAll(/^export var (\w+) = '([^']*)';$/gm)].map((match) => [match[1], match[2]])
    );
    return { exports, css: css.join('\n') };
  } finally {
    process.chdir(previous);
  }
}

const floating = await compileStyles('src/app/features/room/RoomViewFloatingComposer.css.ts');
const typingStyles = await compileStyles('src/app/features/room/RoomViewTyping.css.ts');
const colors = await compileStyles('src/colors.css.ts');
const editorClass = floating.css.match(/\.(Editor_Editor__\w+)\s*\{/)[1];
const folds = await importFromWebChat('folds');
const foldsCss = readFileSync(path.join(webChatRoot, 'node_modules/folds/dist/style.css'), 'utf8');
const { FLOATING_COMPOSER_HEIGHT_VAR: heightVar, FloatingComposerPage, FloatingComposerLayer, FloatingComposerInset, FloatingComposerGap } =
  floating.exports;
const heightExpr = `var(${heightVar}, 0px)`;

const fixture = (timelineSource = roomTimelineSource) => {
  const controlGap = floatingControlGap(timelineSource);
  return `<!doctype html>
<meta name="viewport" content="width=device-width, viewport-fit=cover">
<style>${foldsCss}\n${colors.css}\n${typingStyles.css}\n${floating.css}
html, body { margin: 0; height: 100%; }
#page { height: 100vh; display: flex; flex-direction: column; }
#column { flex: 1; display: flex; flex-direction: column; min-height: 0; }
#timeline { position: relative; flex: 1; min-height: 0; }
#scroll { position: absolute; inset: 0; overflow-y: auto; }
#content { padding: 24px 0 calc(${heightExpr} + 24px); }
.msg { height: 60px; margin: 8px 16px 0; background: #ddd; }
#jump { position: absolute; left: 50%; transform: translateX(-50%); bottom: calc(${heightExpr} + ${controlGap}px); height: 24px; width: 120px; }
#arrow { position: absolute; right: 16px; bottom: calc(${heightExpr} + ${controlGap}px); height: 40px; width: 40px; }
#editable { min-height: 48px; outline: none; }
</style>
<body class="${folds.configClass} ${folds.varsClass} ${colors.exports.oysterunTheme}">
<div id="page" class="${FloatingComposerPage}">
  <div id="column"><div id="timeline"><div id="scroll"><div id="content">
    ${Array.from({ length: 30 }, (_, i) => `<div class="msg">message ${i}</div>`).join('')}
  </div></div><div id="jump">Jump to Latest</div><div id="arrow">v</div></div></div>
  <div id="layer" class="${FloatingComposerLayer}">
    <div style="position:relative"><div id="typing" class="${typingStyles.exports.RoomViewTyping}" style="height:20px">Claude is typing...</div></div>
    <div class="${FloatingComposerInset}"><div id="card" class="${editorClass}"><div id="editable" contenteditable="true" data-slate-editor="true"></div></div></div>
    <div class="${FloatingComposerGap}" aria-hidden="true"></div>
  </div>
</div>
<script>
  // As RoomTimeline.syncFloatingComposerHeight (called from its ResizeObserver on the layer). A painted frame shows
  // the layout after this callback, so during a transition each frame is measured here, after the variable is set.
  const layer = document.getElementById('layer'), timeline = document.getElementById('timeline');
  const measure = () => {
    const typing = document.getElementById('typing').getBoundingClientRect();
    const jump = document.getElementById('jump').getBoundingClientRect();
    const arrow = document.getElementById('arrow').getBoundingClientRect();
    return { jumpGap: Math.round(typing.top - jump.bottom), arrowGap: Math.round(typing.top - arrow.bottom), typingTop: Math.round(typing.top) };
  };
  window.__recording = null;
  new ResizeObserver(() => {
    timeline.style.setProperty('${heightVar}', Math.round(layer.getBoundingClientRect().height) + 'px');
    if (window.__recording) window.__recording.push(measure());
  }).observe(layer);
  // The reader is scrolled up, so Jump to Latest shows.
  document.getElementById('scroll').scrollTop = 200;
  // A steady state: measured on a few frames.
  window.__steady = () => new Promise((resolve) => {
    const frames = []; const step = () => { frames.push(measure()); if (frames.length < 5) requestAnimationFrame(step); else resolve(frames); };
    requestAnimationFrame(step);
  });
  window.__record = (ms) => new Promise((resolve) => {
    const frames = []; const started = performance.now();
    const step = (now) => { frames.push(measure()); if (now - started < ms) requestAnimationFrame(step); else resolve(frames); };
    requestAnimationFrame(step);
  });
</script>`;
};

const browser = await chromium.launch({ headless: true, executablePath: existsSync(chromePath) ? chromePath : undefined });
test.after(() => browser.close());

const checkFrames = (frames, label) => {
  for (const f of frames) {
    assert.ok(f.jumpGap >= 11 && f.jumpGap <= 13, `${label}: Jump to Latest ${f.jumpGap} px above the typing line (top ${f.typingTop})`);
    assert.ok(f.arrowGap >= 11 && f.arrowGap <= 13, `${label}: arrow ${f.arrowGap} px above the typing line`);
  }
};

test('R1025-F10 iPhone (402 x 874, safe area 34): buttons remain 12 px above the typing line with the keyboard closed and open', async () => {
  const page = await browser.newPage({ viewport: { width: 402, height: 874 } });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 34 } });
  await page.setContent(fixture());
  await page.waitForTimeout(600);
  const stableGeometry = async (label, differentFromTop = null) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const frames = await page.evaluate(() => window.__steady());
      const signatures = new Set(frames.map((frame) => `${frame.jumpGap}:${frame.arrowGap}:${frame.typingTop}`));
      if (signatures.size === 1 && (differentFromTop === null || frames[0].typingTop !== differentFromTop)) return frames;
    }
    assert.fail(`${label}: geometry did not stabilize`);
  };
  const closedFrames = await stableGeometry('keyboard closed');
  checkFrames(closedFrames, 'keyboard closed');
  await page.focus('#editable');
  checkFrames(await stableGeometry('keyboard open', closedFrames[0].typingTop), 'keyboard open');
  await page.close();
});

test('R1025-F10 rejects a product offset changed to 40 px', async () => {
  const changedSource = roomTimelineSource.replace(
    /bottom:\s*`calc\(\$\{FLOATING_COMPOSER_HEIGHT\} \+ 12px\)`/,
    'bottom: `calc(${FLOATING_COMPOSER_HEIGHT} + 40px)`'
  );
  assert.notEqual(changedSource, roomTimelineSource, 'mutation must change the product expression');
  const page = await browser.newPage({ viewport: { width: 402, height: 874 } });
  await page.setContent(fixture(changedSource));
  await page.waitForTimeout(600);
  const frames = await page.evaluate(() => window.__steady());
  assert.throws(() => checkFrames(frames, '40 px mutation'), /40 px above the typing line/);
  await page.close();
});
