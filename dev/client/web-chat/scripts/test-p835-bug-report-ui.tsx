import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';

// P835 UI contract & confirmed mock alignment check:
// - Sidebar header has [Bug] [Bell] [Refresh] [Close] only (no Host Preferences button)
// - Warm brown draft dot (#b96335, 8x8px) on Bug icon
// - Modal header: Report a Bug (+ Drafted by Agent pill), Clear (disabled when empty) + ×
// - Footer: quiet ✓ Draft saved + single Submit Report button (NO Save Draft, NO bottom Close)
// - Contact email defaults blank, never auto-filled; NO environment_notes textarea in manual UI
// - Compact click-to-preview rows (NO inline thumbnails, NO redundant Preview buttons)
// - Stacked preview overlay closes cleanly preserving edits

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://p835.test/app/sessions/s1/chat',
});
const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
const uploadRequests: Array<{ method: string; url: string }> = [];
const draftPutBodies: Array<Record<string, unknown>> = [];
let draftGetCount = 0;
let deferredDraftGetQueue: Array<(res: Response) => void> = [];
let holdNextDraftGet = false;
let uploadCounter = 0;

class MockXMLHttpRequest {
  method = 'GET';
  url = '';
  status = 0;
  statusText = '';
  responseText = '';
  response = '';
  responseType = '';
  withCredentials = false;
  upload = {
    onprogress: null as ((ev: { lengthComputable: boolean; loaded: number; total: number }) => void) | null,
    addEventListener: () => undefined,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  onreadystatechange: (() => void) | null = null;
  private listeners = new Map<string, Array<() => void>>();

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader() {}
  getAllResponseHeaders() {
    return 'content-type: application/json\r\n';
  }
  getResponseHeader(name: string) {
    return name.toLowerCase() === 'content-type' ? 'application/json' : null;
  }
  addEventListener(type: string, fn: () => void) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  abort() {
    this.onabort?.();
    for (const fn of this.listeners.get('abort') || []) fn();
  }
  send() {
    if (this.url.includes('/bug-reports/uploads')) {
      uploadRequests.push({ method: this.method, url: this.url });
      uploadCounter += 1;
      const id = `mock-upload-${uploadCounter}`;
      this.status = 201;
      this.statusText = 'Created';
      this.responseText = JSON.stringify({
        status: 'bug_report_upload_saved',
        upload: {
          upload_id: id,
          filename: `file-${uploadCounter}.png`,
          mime_type: 'image/png',
          kind: 'image',
          size_bytes: 20 * 1024 * 1024,
          uploaded_by: 'user',
          uploaded_at: new Date().toISOString(),
        },
      });
      this.response = this.responseText;
    } else {
      this.status = 200;
      this.statusText = 'OK';
      this.responseText = JSON.stringify({ status: 'ok', draft: null });
      this.response = this.responseText;
    }
    queueMicrotask(() => {
      this.onload?.();
      for (const fn of this.listeners.get('load') || []) fn();
    });
  }
}

const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method || 'GET').toUpperCase();
  if (url.includes('/bug-reports/uploads') && method === 'POST') {
    uploadRequests.push({ method, url });
    uploadCounter += 1;
    return new Response(
      JSON.stringify({
        status: 'bug_report_upload_saved',
        upload: {
          upload_id: `mock-upload-${uploadCounter}`,
          filename: `file-${uploadCounter}.png`,
          mime_type: 'image/png',
          kind: 'image',
          size_bytes: 20 * 1024 * 1024,
          uploaded_by: 'user',
          uploaded_at: new Date().toISOString(),
        },
      }),
      { status: 201, headers: { 'Content-Type': 'application/json' } }
    );
  }
  if (url.includes('/bug-reports/draft') && method === 'GET') {
    draftGetCount += 1;
    if (holdNextDraftGet) {
      holdNextDraftGet = false;
      return await new Promise<Response>((resolveResponse) => {
        deferredDraftGetQueue.push(resolveResponse);
      });
    }
    return new Response(JSON.stringify({ status: 'ok', draft: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (url.includes('/bug-reports/draft') && method === 'PUT') {
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    const parsed = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
    draftPutBodies.push(parsed);
    return new Response(
      JSON.stringify({
        status: 'bug_report_draft_saved',
        draft: {
          ...parsed,
          source: 'manual',
          attachments: [],
          updated_at: new Date().toISOString(),
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
  if (url.includes('/bug-reports/diagnostics-preview')) {
    return new Response(
      JSON.stringify({
        status: 'ok',
        diagnostics: { schema: 'oysterun.bug_diagnostics.v1' },
        size_bytes: 128,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
  return new Response(JSON.stringify({ status: 'ok', draft: null }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
(dom.window as unknown as Record<string, unknown>).fetch = mockFetch;
(dom.window as unknown as Record<string, unknown>).XMLHttpRequest = MockXMLHttpRequest;
globals.fetch = mockFetch;
globals.XMLHttpRequest = MockXMLHttpRequest;
globals.window = dom.window;
globals.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { userAgent: dom.window.navigator.userAgent },
});
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (!(key in globalThis)) {
    globals[key] = (dom.window as unknown as Record<string, unknown>)[key];
  }
}
globals.location = dom.window.location;

const srcDir = resolve(import.meta.dirname, '../src');

let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  passed += 1;
  console.log(`PASS ${name}`);
};

await check('1. Sidebar header places Bug icon directly left of notification bell with #b96335 8x8 dot, zero Host Preferences button', () => {
  const switcher = readFileSync(resolve(srcDir, 'oysterun/OysterunSessionSwitcher.tsx'), 'utf8');
  const switcherCss = readFileSync(resolve(srcDir, 'oysterun/OysterunSessionSwitcher.css.ts'), 'utf8');
  const prefs = readFileSync(resolve(srcDir, 'oysterun/surfaces/settings/HostPreferencesSurface.tsx'), 'utf8');

  const bugIdx = switcher.indexOf('data-testid="oysterun-sidebar-bug-report"');
  const bellIdx = switcher.indexOf('data-testid="oysterun-sidebar-notification-bell"');
  assert.ok(bugIdx > 0 && bellIdx > 0 && bugIdx < bellIdx, 'Bug button must precede Bell button');
  assert.match(switcher, /data-testid="oysterun-sidebar-bug-draft-dot"/);
  assert.match(switcher, /document\.visibilityState === 'visible'/);
  assert.match(switcherCss, /background: '#b96335'/);
  assert.match(switcherCss, /width: 8,\s*height: 8/);
  assert.doesNotMatch(prefs, /Report a Bug|OysterunBugReportModal|bug-report/i);
});

await check('2. OysterunOverlay supports optional headerAction & headerBadge without breaking existing callers', () => {
  const overlaySrc = readFileSync(resolve(srcDir, 'oysterun/OysterunOverlay.tsx'), 'utf8');
  const overlayCss = readFileSync(resolve(srcDir, '../../session-data/oysterun-overlay.css'), 'utf8');
  assert.match(overlaySrc, /headerAction\?: React\.ReactNode/);
  assert.match(overlaySrc, /headerBadge\?: React\.ReactNode/);
  assert.match(overlaySrc, /oysterun-overlay-header-controls/);
  assert.match(overlayCss, /\.oysterun-overlay-header-controls/);
});

await check('3. OysterunBugReportModal matches confirmed mock (no Save Draft, no bottom Close, no Preview buttons, no env-notes textarea)', () => {
  const modalSrc = readFileSync(resolve(srcDir, 'oysterun/OysterunBugReportModal.tsx'), 'utf8');
  const modalCss = readFileSync(resolve(srcDir, 'oysterun/OysterunBugReportModal.css'), 'utf8');

  // Required confirmed-mock elements
  assert.match(modalSrc, /title="Report a Bug"/);
  assert.match(modalSrc, /Drafted by Agent/);
  assert.match(modalSrc, /data-testid="oysterun-bug-report-clear"/);
  assert.match(modalSrc, /Optional · only if you want follow-up/);
  assert.match(modalSrc, /up to 25 MiB each \(50 MiB total\)/);
  assert.match(modalSrc, /Click to preview/);
  assert.match(modalSrc, /diagnostics-summary\.json/);
  assert.match(modalSrc, /Draft saved/);
  assert.match(modalSrc, />\s*Submit Report\s*</);
  assert.match(modalSrc, /Back to Bug Report/);

  // Forbidden deviations from confirmed mock
  assert.doesNotMatch(modalSrc, />Save Draft</);
  assert.doesNotMatch(modalSrc, />Uploading…<|>Uploading\.\.\.</);
  assert.doesNotMatch(modalSrc, /Environment notes/);
  assert.doesNotMatch(modalSrc, />Preview</);

  // Stacked preview overlay sits above modal backdrop and mobile footer stacks cleanly at <=520px
  assert.match(modalCss, /\.oysterun-overlay-backdrop\.oysterun-bug-preview-backdrop[\s\S]*z-index:\s*320/);
  assert.match(modalCss, /@media \(max-width: 520px\)[\s\S]*\.oysterun-bug-footer[\s\S]*flex-direction:\s*column/);

  // Checkbox explicitly overrides global index.css appearance:none reset for Chromium & WebKit/Safari
  assert.match(
    modalCss,
    /\.oysterun-bug-diag-toggle input\[type='checkbox'\][\s\S]*-webkit-appearance:\s*auto;[\s\S]*appearance:\s*auto;[\s\S]*border:\s*revert;[\s\S]*background:\s*revert;[\s\S]*accent-color:\s*#a65226;/
  );

  // Action buttons explicitly center labels (overriding global button display:block / text-align:inherit)
  for (const selector of [
    '\\.oysterun-bug-submit-btn',
    '\\.oysterun-bug-back-btn',
    '\\.oysterun-bug-clear-btn',
    '\\.oysterun-bug-add-btn',
    '\\.oysterun-bug-error-btn',
  ]) {
    assert.match(
      modalCss,
      new RegExp(`${selector}\\s*\\{[^}]*display:\\s*inline-flex;[^}]*align-items:\\s*center;[^}]*justify-content:\\s*center;[^}]*text-align:\\s*center;`)
    );
  }
  assert.match(
    modalCss,
    /@media \(max-width: 520px\)[\s\S]*\.oysterun-bug-submit-btn\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*center;[^}]*text-align:\s*center;[^}]*width:\s*100%;/
  );
  assert.match(
    modalCss,
    /@media \(max-width: 520px\)[\s\S]*\.oysterun-bug-back-btn\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*center;[^}]*text-align:\s*center;[^}]*width:\s*100%;/
  );
});

await check('4. Render OysterunBugReportModal in JSDOM: blank Contact email, disabled Clear when empty, single Submit button in footer', async () => {
  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react-dom/test-utils');
  const { OysterunBugReportModal } = await import('../src/oysterun/OysterunBugReportModal');

  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);

  await act(async () => {
    root.render(
      React.createElement(OysterunBugReportModal, {
        open: true,
        syncVersion: 0,
        sidebarOpen: true,
        phone: false,
        onClose: () => undefined,
        onDraftPresenceChange: () => undefined,
      })
    );
  });

  const emailInput = document.body.querySelector<HTMLInputElement>('[data-testid="oysterun-bug-email"]');
  assert.ok(emailInput, 'Contact email input present');
  assert.equal(emailInput.value, '', 'Contact email defaults blank');

  const clearBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="oysterun-bug-report-clear"]');
  assert.ok(clearBtn, 'Clear button present in header');
  assert.equal(clearBtn.disabled, true, 'Clear button disabled when form is empty');

  const footerButtons = [...document.body.querySelectorAll('.oysterun-bug-footer button')];
  assert.equal(footerButtons.length, 1, 'Footer has strictly one button (Submit Report)');
  assert.equal(footerButtons[0].textContent?.trim(), 'Submit Report');
  assert.equal((footerButtons[0] as HTMLButtonElement).disabled, true);

  const diagRow = document.body.querySelector('[data-testid="oysterun-bug-diagnostics-row"]');
  assert.ok(diagRow, 'diagnostics-summary.json clickable row rendered when checked by default');
  assert.match(diagRow.textContent || '', /Click to preview/);

  await act(async () => {
    root.unmount();
  });
  mount.remove();
});

await check('5. Multi-file batch select > 50 MiB (20 + 20 + 11 MiB) rejects 3rd file client-side without firing 3rd upload', async () => {
  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react-dom/test-utils');
  const { OysterunBugReportModal } = await import('../src/oysterun/OysterunBugReportModal');

  uploadRequests.length = 0;
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);

  await act(async () => {
    root.render(
      React.createElement(OysterunBugReportModal, {
        open: true,
        syncVersion: 0,
        sidebarOpen: true,
        phone: false,
        onClose: () => undefined,
        onDraftPresenceChange: () => undefined,
      })
    );
  });

  const makeMockFile = (name: string, sizeBytes: number): File => {
    const file = new File(['x'], name, { type: 'image/png' });
    Object.defineProperty(file, 'size', { value: sizeBytes, configurable: true });
    return file;
  };

  const fileInput = document.body.querySelector<HTMLInputElement>('input[type="file"]');
  assert.ok(fileInput, 'Hidden file input present');

  const batch = [
    makeMockFile('part1.png', 20 * 1024 * 1024),
    makeMockFile('part2.png', 20 * 1024 * 1024),
    makeMockFile('part3.png', 11 * 1024 * 1024),
  ];
  Object.defineProperty(fileInput, 'files', { value: batch, configurable: true });

  await act(async () => {
    fileInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
  });

  assert.equal(
    uploadRequests.length,
    2,
    `Expected strictly 2 upload POSTs (20+20=40 MiB <= 50 MiB) and 3rd (11 MiB -> 51 MiB) blocked client-side; got ${uploadRequests.length}`
  );
  const errorRows = [...document.body.querySelectorAll('.oysterun-bug-file-row.is-error')];
  assert.equal(errorRows.length, 1, '3rd oversized-total file renders inline error row');
  assert.match(errorRows[0].textContent || '', /part3\.png/);
  assert.match(errorRows[0].textContent || '', /50 MiB report limit/);

  await act(async () => {
    root.unmount();
  });
  mount.remove();
});

const setInputValue = (el: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set;
  assert.ok(setter, 'HTMLInputElement value setter');
  setter.call(el, value);
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
};

const setSelectValue = (el: HTMLSelectElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value')?.set;
  assert.ok(setter, 'HTMLSelectElement value setter');
  setter.call(el, value);
  el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
};

await check('6. Slow initial GET /bug-reports/draft (null) race preserves early user Title & Surface and triggers auto-save', async () => {
  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react-dom/test-utils');
  const { OysterunBugReportModal } = await import('../src/oysterun/OysterunBugReportModal');

  draftPutBodies.length = 0;
  deferredDraftGetQueue = [];
  holdNextDraftGet = true;

  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);

  await act(async () => {
    root.render(
      React.createElement(OysterunBugReportModal, {
        open: true,
        syncVersion: 0,
        sidebarOpen: true,
        phone: false,
        onClose: () => undefined,
        onDraftPresenceChange: () => undefined,
      })
    );
  });

  assert.equal(deferredDraftGetQueue.length, 1, 'Initial GET /bug-reports/draft must be in flight');

  const titleInput = document.body.querySelector<HTMLInputElement>('[data-testid="oysterun-bug-title"]');
  const surfaceSelect = document.body.querySelector<HTMLSelectElement>('[data-testid="oysterun-bug-surface"]');
  assert.ok(titleInput && surfaceSelect, 'Title input & Surface select present');

  // User types Title and changes Affected surface BEFORE remote GET resolves
  await act(async () => {
    setInputValue(titleInput, 'Typed before remote GET resolved');
    setSelectValue(surfaceSelect, 'Explorer / Preview');
  });

  assert.equal(titleInput.value, 'Typed before remote GET resolved');
  assert.equal(surfaceSelect.value, 'Explorer / Preview');

  // Now resolve the slow remote GET with draft: null
  await act(async () => {
    const resolver = deferredDraftGetQueue.shift();
    assert.ok(resolver, 'Pending GET resolver present');
    resolver(
      new Response(JSON.stringify({ status: 'ok', draft: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await new Promise((r) => setTimeout(r, 20));
  });

  // Values MUST NOT be wiped back to "" / "Chat"
  assert.equal(titleInput.value, 'Typed before remote GET resolved', 'Title preserved after late null GET');
  assert.equal(surfaceSelect.value, 'Explorer / Preview', 'Affected surface preserved after late null GET');

  // Debounced auto-save (450 ms) must fire PUT /bug-reports/draft with the early-typed values
  await act(async () => {
    await new Promise((r) => setTimeout(r, 550));
  });

  assert.ok(draftPutBodies.length >= 1, 'Auto-save PUT /bug-reports/draft fired after hydration');
  const lastPut = draftPutBodies[draftPutBodies.length - 1];
  assert.equal(lastPut.title, 'Typed before remote GET resolved');
  assert.equal(lastPut.affected_surface, 'Explorer / Preview');

  await act(async () => {
    root.unmount();
  });
  mount.remove();
});

await check('7. Toggling sidebarOpen / phone props while open does NOT re-fetch draft or clobber unsaved Title', async () => {
  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react-dom/test-utils');
  const { OysterunBugReportModal } = await import('../src/oysterun/OysterunBugReportModal');

  draftGetCount = 0;
  draftPutBodies.length = 0;
  holdNextDraftGet = false;

  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);

  await act(async () => {
    root.render(
      React.createElement(OysterunBugReportModal, {
        open: true,
        syncVersion: 0,
        sidebarOpen: true,
        phone: false,
        onClose: () => undefined,
        onDraftPresenceChange: () => undefined,
      })
    );
    await new Promise((r) => setTimeout(r, 20));
  });

  assert.equal(draftGetCount, 1, 'Initial open triggers exactly one GET /bug-reports/draft');

  const titleInput = document.body.querySelector<HTMLInputElement>('[data-testid="oysterun-bug-title"]');
  assert.ok(titleInput, 'Title input present');

  await act(async () => {
    setInputValue(titleInput, 'Unsaved edit during viewport resize');
  });
  assert.equal(titleInput.value, 'Unsaved edit during viewport resize');

  // Toggle sidebarOpen & phone props (and pass a fresh inline callback like parent re-renders do)
  await act(async () => {
    root.render(
      React.createElement(OysterunBugReportModal, {
        open: true,
        syncVersion: 0,
        sidebarOpen: false,
        phone: true,
        onClose: () => undefined,
        onDraftPresenceChange: () => undefined,
      })
    );
    await new Promise((r) => setTimeout(r, 20));
  });

  assert.equal(draftGetCount, 1, 'Toggling sidebarOpen/phone must NOT re-call GET /bug-reports/draft');
  assert.equal(titleInput.value, 'Unsaved edit during viewport resize', 'Unsaved Title preserved across sidebar/phone change');

  await act(async () => {
    root.unmount();
  });
  mount.remove();
});

console.log(`P835 UI contract checks: ${passed} passed`);
