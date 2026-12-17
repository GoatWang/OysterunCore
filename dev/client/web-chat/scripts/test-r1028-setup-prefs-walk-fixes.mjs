import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { chromium } from 'playwright';

const setupSource = readFileSync(
  new URL('../src/oysterun/surfaces/sessions/SessionSetupSurface.tsx', import.meta.url),
  'utf8'
);
const switcherSource = readFileSync(
  new URL('../src/oysterun/OysterunSessionSwitcher.tsx', import.meta.url),
  'utf8'
);
const rowActionsSource = readFileSync(
  new URL('../src/oysterun/sessionRowActions.tsx', import.meta.url),
  'utf8'
);
const sharedFrameSource = readFileSync(
  new URL('../src/oysterun/surfaces/shared/SharedHostFrame.tsx', import.meta.url),
  'utf8'
);
const legacyStylesSource = readFileSync(
  new URL('../../web/src/styles.css', import.meta.url),
  'utf8'
);

test('P429 Chat Duplicate Setup starts at the top and returns to the same Chat', () => {
  assert.match(
    rowActionsSource,
    /options:\s*\{\s*returnPath\?: string\s*\}\s*=\s*\{\}/,
    'the shared Setup navigation accepts an explicit return path'
  );
  assert.match(
    rowActionsSource,
    /return_path=\$\{encodeURIComponent\(options\.returnPath\)\}/,
    'the return path is carried in the Setup URL'
  );
  assert.match(
    switcherSource,
    /getOysterunCleanSessionSurfaceFromPathname\(location\.pathname\) === 'chat'[\s\S]*?openSessionSetupForRow\('duplicate',[\s\S]*?\{ returnPath \}/,
    'only Duplicate Setup opened from Chat records that Chat as its return target'
  );
  assert.match(
    setupSource,
    /const duplicateReturnPath = normalizeDuplicateSetupReturnPath\(/,
    'Session Setup validates the requested Chat return path'
  );
  assert.match(
    setupSource,
    /backPath=\{duplicateReturnPath \|\| '\/app\/sessions'\}/,
    'the Setup topbar Back button uses the originating Chat'
  );
  assert.match(
    setupSource,
    /if \(enteredFromPicker \|\| duplicateReturnPath\) \{[\s\S]*?sessionSetupScrollTop = 0;[\s\S]*?scrollTop = 0;/,
    'a Chat Duplicate entry clears both retained and rendered Setup scroll positions'
  );
});

test('Scheduler Session Setup hides the name and its Generate name action', () => {
  assert.match(
    setupSource,
    /data-oysterun-session-setup-scheduler-hide="identity"[\s\S]*?aria-hidden=\{schedulerMode\}[\s\S]*?id="create-session-name"[\s\S]*?Generate name/,
    'the hidden Scheduler identity field has no visible name-update action'
  );
});

test('Host Preferences keeps URL Copy controls inline while other actions stay full-row and 40px', async (t) => {
  const updateConfirmCss = sharedFrameSource.match(
    /const UPDATE_CONFIRM_ACTIONS = `([\s\S]*?)`;/
  )?.[1];
  const css = sharedFrameSource.match(
    /const HOST_PREFERENCES_PRIMARY_ACTIONS = `([\s\S]*?)`;/
  )?.[1];
  assert.ok(updateConfirmCss, 'P442 confirmation-button layout rule is present');
  assert.ok(css, 'Host Preferences has one scoped primary-button layout rule');
  assert.match(css, /#host-preferences-view \.btn-primary/);
  assert.doesNotMatch(
    css,
    /#host-preferences-view \.settings-copy-url-control\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)\s*;/s,
    'the Host Preferences override does not replace the legacy URL-and-Copy columns'
  );

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.setContent(`
    <style>
      :root { --line: #ddd6cc; --ink: #231c15; --ink-soft: #74685c; }
      button { display: block; border: 0; padding: 10px 16px; }
      .action-row { width: calc(100vw - 40px); }
      ${legacyStylesSource}
      ${updateConfirmCss}
      ${css}
    </style>
    <section id="host-preferences-view">
      <div class="action-row settings-copy-url-control">
        <input id="local-url" value="http://127.0.0.1:9584" readonly />
        <button id="local-copy" class="btn-primary btn-compact settings-copy-url-btn">Copy</button>
      </div>
      <div class="action-row settings-copy-url-control">
        <input id="managed-url" value="https://example.tunnel.oysterun.com" readonly />
        <button id="managed-copy" class="btn-primary btn-compact settings-copy-url-btn">Copy</button>
      </div>
      <div class="action-row">
        <button id="voice" class="btn-primary">Test &amp; Save Token</button>
      </div>
      <div class="action-row">
        <button id="update" class="btn-primary p442-primary-row-action">Update &amp; Restart</button>
      </div>
      <div class="action-row host-update-confirmation-button-row">
        <button id="confirm" class="btn-primary">Confirm Update &amp; Restart</button>
        <button id="cancel" class="btn-ghost">Cancel</button>
      </div>
      <div class="action-row">
        <button id="save" class="btn-primary">Save</button>
      </div>
    </section>
  `);

  const actionMetrics = () =>
    page.evaluate(() =>
      ['voice', 'update', 'confirm', 'cancel', 'save'].map((id) => {
        const button = document.getElementById(id);
        const parent = button.parentElement;
        const box = button.getBoundingClientRect();
        return {
          id,
          height: box.height,
          width: box.width,
          parentWidth: parent.getBoundingClientRect().width,
          boxSizing: getComputedStyle(button).boxSizing,
        };
      })
    );

  const copyMetrics = () =>
    page.evaluate(() =>
      [
        ['local-url', 'local-copy'],
        ['managed-url', 'managed-copy'],
      ].map(([inputId, buttonId]) => {
        const input = document.getElementById(inputId);
        const button = document.getElementById(buttonId);
        const parent = button.parentElement;
        const inputBox = input.getBoundingClientRect();
        const buttonBox = button.getBoundingClientRect();
        const parentBox = parent.getBoundingClientRect();
        const style = getComputedStyle(button);
        return {
          buttonId,
          inputCenter: inputBox.top + inputBox.height / 2,
          buttonCenter: buttonBox.top + buttonBox.height / 2,
          inputRight: inputBox.right,
          buttonLeft: buttonBox.left,
          buttonRight: buttonBox.right,
          buttonWidth: buttonBox.width,
          parentRight: parentBox.right,
          parentWidth: parentBox.width,
          backgroundColor: style.backgroundColor,
        };
      })
    );

  for (const [width, label] of [
    [1280, 'desktop'],
    [390, 'phone'],
  ]) {
    await page.setViewportSize({ width, height: 800 });
    for (const metric of await actionMetrics()) {
      assert.equal(
        metric.height,
        40,
        `${label} ${metric.id} height`
      );
      assert.equal(metric.width, metric.parentWidth, `${label} ${metric.id} full row`);
      assert.equal(metric.boxSizing, 'border-box', `${label} ${metric.id} box sizing`);
    }
    for (const metric of await copyMetrics()) {
      assert.ok(
        Math.abs(metric.inputCenter - metric.buttonCenter) <= 0.5,
        `${label} ${metric.buttonId} is vertically aligned with the URL field`
      );
      assert.ok(metric.inputRight <= metric.buttonLeft, `${label} ${metric.buttonId} follows the URL field`);
      assert.ok(
        Math.abs(metric.buttonRight - metric.parentRight) <= 1,
        `${label} ${metric.buttonId} ends at the row edge`
      );
      assert.ok(
        metric.buttonWidth < metric.parentWidth,
        `${label} ${metric.buttonId} is not a full-row action`
      );
      assert.equal(
        metric.backgroundColor,
        'rgb(251, 250, 248)',
        `${label} ${metric.buttonId} keeps the original grey background`
      );
    }
  }
});
