// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

// P409: the floating Chat composer's real stylesheet (RoomViewFloatingComposer.css.ts with the Editor card, folds
// tokens and the Oysterun / dark themes) laid out in Chrome. The DOM is a fixture with the same structure as RoomView
// and RoomTimeline; RoomTimeline's bottom space and button expressions are read from its source. Not HP evidence.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webChatRoot = path.join(repoRoot, 'dev/client/web-chat');
const webChatRequire = createRequire(path.join(webChatRoot, 'package.json'));
const importFromWebChat = (name) => import(pathToFileURL(webChatRequire.resolve(name)).href);
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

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
const colors = await compileStyles('src/colors.css.ts');
const typingStyles = await compileStyles('src/app/features/room/RoomViewTyping.css.ts');
const editorClass = floating.css.match(/\.(Editor_Editor__\w+)\s*\{/)[1];
const folds = await importFromWebChat('folds');
const foldsCss = readFileSync(path.join(webChatRoot, 'node_modules/folds/dist/style.css'), 'utf8');
const roomTimelineSource = readFileSync(
  path.join(webChatRoot, 'src/app/features/room/RoomTimeline.tsx'),
  'utf8'
);
const roomViewSource = readFileSync(path.join(webChatRoot, 'src/app/features/room/RoomView.tsx'), 'utf8');

const {
  FLOATING_COMPOSER_HEIGHT_VAR: heightVar,
  FloatingComposerPage,
  FloatingComposerLayer,
  FloatingComposerInset,
  FloatingComposerGap,
} = floating.exports;
const heightExpr = `var(${heightVar}, 0px)`;
const bottomSpace = `calc(${heightExpr} + 24px)`;
const buttonBottom = `calc(${heightExpr} + 12px)`;

test('P409 RoomTimeline uses the layer height for the bottom space (+24 px) and the buttons (+12 px)', () => {
  assert.match(roomTimelineSource, /const FLOATING_COMPOSER_HEIGHT = `var\(\$\{FLOATING_COMPOSER_HEIGHT_VAR\}, 0px\)`;/);
  assert.ok(roomTimelineSource.includes('`${config.space.S600} 0 calc(${FLOATING_COMPOSER_HEIGHT} + 24px)`'));
  assert.ok(roomTimelineSource.includes('{ bottom: `calc(${FLOATING_COMPOSER_HEIGHT} + 12px)` }'));
  assert.ok(roomTimelineSource.includes('<TimelineFloat position="Bottom" style={floatingComposerFloatStyle}>'));
  assert.match(roomTimelineSource, /position="BottomEnd"\s*style=\{floatingComposerFloatStyle\}/);
  // The height is set before the first scroll to the latest message.
  const initialScroll = roomTimelineSource.indexOf('// R1: every Chat entry starts at the latest message');
  assert.ok(initialScroll > 0);
  const initialEffect = roomTimelineSource.slice(initialScroll, initialScroll + 500);
  assert.ok(initialEffect.indexOf('syncFloatingComposerHeight();') < initialEffect.indexOf('scrollToBottom(scrollEl);'));
  // RoomView: typing line / background work panel live in the layer, the composer row has no background.
  assert.ok(roomViewSource.includes('{floatingComposer && backgroundWorkOrTyping}'));
  assert.ok(roomViewSource.includes('{!floatingComposer && backgroundWorkOrTyping}'));
  assert.ok(!roomViewSource.includes('OYSTERUN_COMPOSER_BACKGROUND'));
});

const fixture = ({ theme, typing = false, panel = 0 }) => `<!doctype html>
<meta name="viewport" content="width=device-width, viewport-fit=cover">
<style>${foldsCss}\n${colors.css}\n${typingStyles.css}\n${floating.css}
html, body { margin: 0; height: 100%; }
#page { height: 100vh; display: flex; flex-direction: column; }
#column { flex: 1; display: flex; flex-direction: column; min-height: 0; }
#timeline { position: relative; flex: 1; min-height: 0; }
#scroll { position: absolute; inset: 0; overflow-y: auto; }
#content { display: flex; flex-direction: column; justify-content: flex-end; min-height: 100%; box-sizing: border-box; padding: 24px 0 ${bottomSpace}; }
.msg { height: 60px; margin: 8px 16px 0; background: #ddd; }
#jump { position: absolute; left: 50%; bottom: ${buttonBottom}; height: 30px; width: 120px; }
#editable { min-height: 48px; outline: none; }
</style>
<body class="${folds.configClass} ${folds.varsClass} ${theme.join(' ')}">
<div id="page" class="${FloatingComposerPage}">
  <div id="column"><div id="timeline"><div id="scroll"><div id="content">
    ${Array.from({ length: 30 }, (_, i) => `<div class="msg" id="m${i}">message ${i}</div>`).join('')}
  </div></div><div id="jump">Jump to Latest</div></div></div>
  <div id="layer" class="${FloatingComposerLayer}" data-testid="oysterun-routec-floating-composer">
    ${typing ? `<div style="position:relative"><div id="typing" class="${typingStyles.exports.RoomViewTyping}" style="height:20px">Claude is typing...</div></div>` : ''}
    ${panel ? `<div id="panel" style="height:${panel}px;background:#f3efe7">background work</div>` : ''}
    <div class="${FloatingComposerInset}"><div id="card" class="${editorClass}"><div id="editable" contenteditable="true" data-slate-editor="true"></div></div></div>
    <div id="gap" class="${FloatingComposerGap}" aria-hidden="true"></div>
  </div>
</div>
<script>
  // As RoomTimeline's ResizeObserver: the layer's height becomes the timeline variable; stay at the latest message.
  const layer = document.getElementById('layer'), timeline = document.getElementById('timeline'), scroll = document.getElementById('scroll');
  new ResizeObserver(() => {
    timeline.style.setProperty('${heightVar}', Math.round(layer.getBoundingClientRect().height) + 'px');
    scroll.scrollTop = scroll.scrollHeight;
  }).observe(layer);
</script>`;

const measure = (page) =>
  page.evaluate(() => {
    const rect = (id) => document.getElementById(id).getBoundingClientRect();
    const card = rect('card'), layer = rect('layer'), last = rect('m29'), jump = rect('jump');
    const scroll = document.getElementById('scroll');
    const sideHit = document.elementFromPoint(6, card.top + card.height / 2);
    const belowHit = document.elementFromPoint(innerWidth / 2, innerHeight - 4);
    return {
      gap: Math.round(innerHeight - card.bottom),
      sides: [Math.round(card.left), Math.round(innerWidth - card.right)],
      layerTop: Math.round(layer.top),
      lastAbove: Math.round(layer.top - last.bottom),
      jumpAbove: Math.round(layer.top - jump.bottom),
      atBottom: Math.round(scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop),
      sideThrough: scroll.contains(sideHit),
      belowThrough: scroll.contains(belowHit),
      cardHit: document.getElementById('card').contains(document.elementFromPoint(innerWidth / 2, card.top + 10)),
      shadow: getComputedStyle(document.getElementById('card')).boxShadow,
      layerPosition: getComputedStyle(document.getElementById('layer')).position,
      transition: getComputedStyle(document.getElementById('gap')).transition,
      typingToCard: document.getElementById('typing') ? Math.round(card.top - rect('typing').bottom) : null,
      panelToCard: document.getElementById('panel') ? Math.round(card.top - rect('panel').bottom) : null,
    };
  });

const browser = await chromium.launch({
  headless: true,
  executablePath: existsSync(chromePath) ? chromePath : undefined,
});
const settle = (page) => page.waitForTimeout(600); // longer than the 250 ms gap transition
// After the eased gap change the layout may round 1 px differently (P081 allows 2 px).
const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) <= 1, `${message}: ${actual} vs ${expected}`);

async function openPage({ width, height, safeBottom = 0, ...options }) {
  const page = await browser.newPage({ viewport: { width, height } });
  if (safeBottom) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: safeBottom } });
  }
  await page.setContent(fixture({ theme: [colors.exports.oysterunTheme], ...options }));
  await settle(page);
  return page;
}

test.after(() => browser.close());

test('P409 desktop: 10 px below, 16 px transparent sides, last message +24 px, buttons +12 px, shadow', async () => {
  const page = await openPage({ width: 1280, height: 800 });
  const m = await measure(page);
  assert.equal(m.layerPosition, 'absolute');
  assert.equal(m.gap, 10);
  assert.deepEqual(m.sides, [16, 16]);
  assert.equal(m.atBottom, 0);
  assert.equal(m.lastAbove, 24);
  assert.equal(m.jumpAbove, 12);
  assert.ok(m.sideThrough, 'touch beside the card reaches the messages');
  assert.ok(m.belowThrough, 'touch below the card reaches the messages');
  assert.ok(m.cardHit, 'the card itself takes touches');
  assert.match(m.shadow, /rgba\(39, 28, 18, 0\.14\) 0px 6px 18px 0px/);
  assert.match(m.shadow, /rgba\(39, 28, 18, 0\.1\) 0px 1px 3px 0px/);
  // Focus keeps 10 px where the safe area is 0.
  await page.focus('#editable');
  await settle(page);
  assert.equal((await measure(page)).gap, 10);
  await page.close();
});

test('P409 iPhone safe area 34: 44 px closed, 10 px with focus, 44 px again after blur; eased, no timer', async () => {
  const page = await openPage({ width: 375, height: 812, safeBottom: 34 });
  let m = await measure(page);
  assert.equal(m.gap, 44);
  assert.equal(m.lastAbove, 24);
  assert.equal(m.atBottom, 0);
  assert.match(m.transition, /height 0\.25s ease-out/);
  await page.focus('#editable');
  await settle(page);
  m = await measure(page);
  assert.equal(m.gap, 10, 'input focus: 10 px (right above the keyboard)');
  near(m.lastAbove, 24, 'the last message follows the smaller layer');
  near(m.atBottom, 0, 'still at the latest message');
  await page.evaluate(() => document.getElementById('editable').blur());
  await settle(page);
  m = await measure(page);
  assert.equal(m.gap, 44);
  near(m.lastAbove, 24, 'after blur the last message is above the larger layer');
  near(m.atBottom, 0, 'still at the latest message');
  await page.close();
});

test('P409 / R1025-F10 typing line and background work panel each grow the layer above the card', async () => {
  const plain = await openPage({ width: 375, height: 812 });
  const base = await measure(plain);
  await plain.close();
  const typing = await openPage({ width: 375, height: 812, typing: true });
  const t = await measure(typing);
  assert.equal(t.typingToCard, 0);
  // R1025-F10 (Owner A): the typing line is part of the layer, so the buttons and the last message clear it.
  assert.equal(t.layerTop, base.layerTop - 20, 'the typing line grows the layer by its height');
  assert.equal(t.lastAbove, 24, 'last message stays above the typing line');
  assert.equal(t.jumpAbove, 12, 'Jump to Latest stays 12 px above the typing line');
  await typing.close();
  const panel = await openPage({ width: 375, height: 812, panel: 80 });
  const p = await measure(panel);
  assert.equal(p.panelToCard, 0);
  assert.equal(p.layerTop, base.layerTop - 80);
  assert.equal(p.lastAbove, 24, 'last message stays above the panel');
  assert.equal(p.jumpAbove, 12);
  await panel.close();
});

test('P409 dark theme uses the darker shadow', async () => {
  const page = await openPage({ width: 375, height: 812, theme: [colors.exports.darkTheme, 'prism-dark'] });
  const m = await measure(page);
  assert.match(m.shadow, /rgba\(0, 0, 0, 0\.45\) 0px 6px 18px 0px/);
  assert.equal(m.gap, 10);
  await page.close();
});
