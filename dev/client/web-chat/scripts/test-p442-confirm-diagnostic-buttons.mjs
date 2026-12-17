import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const sharedFrameSource = readFileSync(
  new URL('../src/oysterun/surfaces/shared/SharedHostFrame.tsx', import.meta.url),
  'utf8'
);
const hostPreferencesSource = readFileSync(
  new URL('../src/oysterun/surfaces/settings/HostPreferencesSurface.tsx', import.meta.url),
  'utf8'
);
const lifecycleOverlaySource = readFileSync(
  new URL('../src/oysterun/OysterunLifecycleOverlay.tsx', import.meta.url),
  'utf8'
);
const schedulerSource = readFileSync(
  new URL('../src/oysterun/surfaces/scheduler/SchedulerSurface.tsx', import.meta.url),
  'utf8'
);

const p442Css = sharedFrameSource.match(/const UPDATE_CONFIRM_ACTIONS = `([\s\S]*?)`;/)?.[1];
assert.ok(p442Css, 'P442 shared button CSS is present');

function expectBefore(source, first, second, label) {
  const firstIndex = source.indexOf(first);
  const secondIndex = source.indexOf(second);
  assert.notEqual(firstIndex, -1, `${label}: first control is present`);
  assert.notEqual(secondIndex, -1, `${label}: second control is present`);
  assert.ok(firstIndex < secondIndex, `${label}: primary action is declared before Cancel`);
}

test('P442 declares primary confirmation actions before Cancel', () => {
  // P450: the update confirmation is the shared lifecycle overlay.
  expectBefore(
    lifecycleOverlaySource,
    "id: 'host-update-confirm-run-btn'",
    "id: 'host-update-confirm-cancel-btn'",
    'Host update confirmation'
  );
  expectBefore(
    schedulerSource,
    // P449 moved the Scheduler confirmation into the shared overlay's buttonProps.
    "'data-scheduler-confirm-action': 'confirm-delete'",
    "'data-scheduler-confirm-action': 'cancel-delete'",
    'Scheduler delete confirmation'
  );
});

test('P442 assigns the accepted row-action styles only to the named controls', () => {
  for (const id of [
    'host-managed-diagnostics-refresh-btn',
    'host-update-check-btn',
    'host-update-run-btn',
    'host-notification-recheck-btn',
    'host-notification-test-btn',
  ]) {
    assert.match(
      hostPreferencesSource,
      new RegExp(`className=(?:"[^"]*p442-primary-row-action[^"]*"|\\{\\x60[^\\x60]*p442-primary-row-action[^\\x60]*\\x60\\})[^>]*id="${id}"`),
      `${id} uses the full-width orange row treatment`
    );
  }

  for (const id of ['host-managed-diagnostics-copy-btn', 'host-notification-copy-debug-btn']) {
    const button = hostPreferencesSource.match(
      new RegExp(`<button[^>]*className=[^>]*p442-diagnostic-row-action[^>]*id="${id}"[^>]*>`)
    )?.[0];
    assert.ok(button, `${id} uses the diagnostic row treatment`);
    assert.match(button, /btn-ghost/);
    assert.match(button, /btn-compact/);
    assert.doesNotMatch(button, /btn-primary/);
  }

  assert.doesNotMatch(
    hostPreferencesSource.match(/<button[^>]*id="host-notification-open-managed-endpoint-btn"[^>]*>/)?.[0] || '',
    /p442-primary-row-action/,
    'unrequested notification actions are unchanged'
  );
});

test('P442 computed sizes match desktop and phone final design', async (t) => {
  const executablePath = process.env.P442_BROWSER_EXECUTABLE_PATH;
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.setContent(`
    <style>
      :root { --line: rgba(62,47,31,.12); --ink: #271c12; }
      button { font: 16px Arial; border: 0; }
      .btn-ghost { border: 1px solid var(--line); }
      .btn-danger { background: #a13c31; }
      .oysterun-shared-host-shell { ${p442Css} }
    </style>
    <main class="oysterun-shared-host-shell">
      <div class="host-update-confirmation-button-row">
        <button id="confirm">Confirm Update &amp; Restart</button>
        <button id="cancel" class="btn-ghost">Cancel</button>
      </div>
      <div class="scheduler-delete-confirm-actions">
        <button id="delete" class="btn-danger">Delete schedule</button>
        <button id="delete-cancel" class="btn-ghost">Cancel</button>
      </div>
      <button id="primary" class="p442-primary-row-action">Refresh</button>
      <button id="diagnostic" class="p442-diagnostic-row-action">Copy Debug Info</button>
    </main>
  `);

  const metrics = () => page.evaluate(() => {
    const rect = (id) => {
      const element = document.getElementById(id);
      const box = element.getBoundingClientRect();
      return { width: box.width, height: box.height, boxSizing: getComputedStyle(element).boxSizing };
    };
    const confirm = document.getElementById('confirm');
    const cancel = document.getElementById('cancel');
    return {
      confirm: rect('confirm'),
      cancel: rect('cancel'),
      delete: rect('delete'),
      deleteCancel: rect('delete-cancel'),
      primary: rect('primary'),
      diagnostic: rect('diagnostic'),
      confirmTop: confirm.offsetTop,
      cancelTop: cancel.offsetTop,
    };
  });

  const desktop = await metrics();
  assert.equal(desktop.confirm.height, 48);
  assert.equal(desktop.cancel.height, 48);
  assert.equal(desktop.confirm.boxSizing, 'border-box');
  assert.equal(desktop.cancel.boxSizing, 'border-box');
  assert.equal(desktop.confirm.width, desktop.cancel.width);
  assert.ok(desktop.confirmTop < desktop.cancelTop);
  assert.equal(desktop.delete.height, 48);
  assert.equal(desktop.deleteCancel.height, 48);
  assert.equal(desktop.delete.boxSizing, 'border-box');
  assert.equal(desktop.deleteCancel.boxSizing, 'border-box');
  assert.equal(desktop.delete.width, desktop.deleteCancel.width);
  assert.equal(desktop.primary.height, 47);
  assert.equal(desktop.diagnostic.height, 37);

  await page.setViewportSize({ width: 390, height: 800 });
  const phone = await metrics();
  assert.equal(phone.confirm.height, 40);
  assert.equal(phone.cancel.height, 40);
  assert.equal(phone.delete.height, 40);
  assert.equal(phone.deleteCancel.height, 40);
  assert.equal(phone.primary.height, 40);
  assert.equal(phone.diagnostic.height, 37);
});
