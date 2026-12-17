// P536: a mouse click on a Refer Message link must leave the referenced target
// visible and highlighted instead of scrolling back to the message containing
// the link. The browser executes transpiled product bodies from RoomTimeline
// and OysterunTimelineKeyboard rather than a parallel test implementation.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import ts from 'typescript';

const webChat = path.resolve(import.meta.dirname, '..');
const timelineSource = readFileSync(
  path.join(webChat, 'src/app/features/room/RoomTimeline.tsx'),
  'utf8',
);
const keyboardSource = readFileSync(
  path.join(webChat, 'src/oysterun/OysterunTimelineKeyboard.ts'),
  'utf8',
);
const focusBody = timelineSource.match(
  /const focusOysterunMessage = useCallback\(\(message: HTMLElement \| undefined, ensureVisible = true\) => \{([\s\S]*?)\n  \}, \[\]\);/,
)?.[1];
const pointerHandler = timelineSource.match(
  /const focusPointerClickedMessage = \(event: MouseEvent\) => \{([\s\S]*?)\n    \};/,
)?.[1];
const pointerFocusHelper = keyboardSource.match(
  /export function getOysterunPointerFocusMessage\([\s\S]*?\n\}/,
)?.[0];
const focusSelector = keyboardSource.match(
  /export const OYSTERUN_MESSAGE_FOCUS_SELECTOR = ([^;]+);/,
)?.[1];
const focusAttribute = keyboardSource.match(
  /export const OYSTERUN_MESSAGE_KEYBOARD_FOCUS_ATTRIBUTE = ([^;]+);/,
)?.[1];
assert.ok(focusBody, 'RoomTimeline focusOysterunMessage body is present');
assert.ok(pointerHandler, 'RoomTimeline pointer-click focus handler is present');
assert.ok(pointerFocusHelper, 'real pointer focus helper is present');
assert.ok(focusSelector, 'real focus selector is present');
assert.ok(focusAttribute, 'real focus attribute is present');
assert.match(pointerHandler, /window\.setTimeout\(\(\) => \{/);

const productHarness = ts.transpileModule(`
  const OYSTERUN_MESSAGE_FOCUS_SELECTOR = ${focusSelector};
  const OYSTERUN_MESSAGE_KEYBOARD_FOCUS_ATTRIBUTE = ${focusAttribute};
  ${pointerFocusHelper.replace('export ', '')}
  function focusOysterunMessage(message: HTMLElement | undefined, ensureVisible = true) {
    ${focusBody}
  }
  const messagePointerTypeRef = { current: '' };
  const focusPointerClickedMessage = (event: MouseEvent) => {
    ${pointerHandler}
  };
  document.addEventListener('pointerdown', (event: PointerEvent) => {
    messagePointerTypeRef.current = event.pointerType;
  }, true);
  document.addEventListener('click', focusPointerClickedMessage, true);
`, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None },
}).outputText;

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  await page.setContent(`<!doctype html>
    <style>
      #timeline { height: 240px; overflow: auto; border: 1px solid; }
      article { min-height: 72px; padding: 8px; box-sizing: border-box; }
      #spacer { height: 880px; }
      [data-focused-event='true'] { outline: 3px solid rgb(0, 102, 255); }
    </style>
    <main id="timeline">
      <article id="target" data-event-id="$target">Referenced target</article>
      <div id="spacer"></div>
      <article id="referring" data-oysterun-message-focusable="true" tabindex="-1">
        Later message with
        <a id="refer-link" href="http://oysterun.test/app/sessions/session/chat?focus_event_id=%24target">
          Referenced message
        </a>
      </article>
    </main>`);
  await page.addScriptTag({ content: productHarness });
  await page.evaluate(() => {
    const timeline = document.querySelector('#timeline');
    const target = document.querySelector('#target');
    timeline.scrollTop = timeline.scrollHeight;

    document.querySelector('#refer-link').addEventListener('click', (event) => {
      event.preventDefault();
      window.activatedFocusEventId = new URL(event.currentTarget.href).searchParams.get('focus_event_id');
      target.dataset.focusedEvent = 'true';
      target.scrollIntoView({ block: 'center' });
    });
  });

  await page.locator('#refer-link').click();
  await page.waitForTimeout(1000);
  const result = await page.evaluate(() => {
    const viewport = document.querySelector('#timeline').getBoundingClientRect();
    const target = document.querySelector('#target').getBoundingClientRect();
    const referring = document.querySelector('#referring').getBoundingClientRect();
    const visible = (rect) => rect.bottom > viewport.top && rect.top < viewport.bottom;
    return {
      targetVisible: visible(target),
      referringVisible: visible(referring),
      targetHighlighted: document.querySelector('#target').dataset.focusedEvent === 'true',
      focusEventId: window.activatedFocusEventId,
    };
  });
  assert.deepEqual(result, {
    targetVisible: true,
    referringVisible: false,
    targetHighlighted: true,
    focusEventId: '$target',
  });
} finally {
  await browser.close();
}

console.log('P536 Refer Message mouse-click target regression passed.');
