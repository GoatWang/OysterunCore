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
let nextDraftGetPayload: { draft: Record<string, unknown> | null; revision?: number } = { draft: null, revision: 0 };
let holdNextDraftPut = false;
let deferredDraftPutQueue: Array<(res: Response) => void> = [];
let failNextDraftPutCount = 0;
let inFlightDraftPutCount = 0;
let maxConcurrentDraftPuts = 0;
let serverRevision = 0;
let serverDraftState: Record<string, unknown> | null = null;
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
  if (url.includes('/bug-reports/uploads/') && method === 'DELETE') {
    serverRevision += 1;
    serverDraftState = null;
    return new Response(
      JSON.stringify({
        status: 'bug_report_upload_deleted',
        deleted: true,
        draft: null,
        revision: serverRevision,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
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
    return new Response(
      JSON.stringify({
        status: 'ok',
        draft: nextDraftGetPayload.draft,
        revision: nextDraftGetPayload.revision ?? serverRevision,
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
  if (url.includes('/bug-reports/draft') && method === 'PUT') {
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    const parsed = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
    draftPutBodies.push(parsed);
    inFlightDraftPutCount += 1;
    maxConcurrentDraftPuts = Math.max(maxConcurrentDraftPuts, inFlightDraftPutCount);
    try {
      if (failNextDraftPutCount > 0) {
        failNextDraftPutCount -= 1;
        return new Response(JSON.stringify({ error: 'transient tunnel error' }), {
          status: 502,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (holdNextDraftPut) {
        holdNextDraftPut = false;
        return await new Promise<Response>((resolveResponse) => {
          deferredDraftPutQueue.push(resolveResponse);
        });
      }
      serverRevision += 1;
      const isEmpty =
        !String(parsed.title || '').trim() &&
        !String(parsed.what_happened || '').trim() &&
        !String(parsed.steps_to_reproduce || '').trim() &&
        !String(parsed.expected_behavior || '').trim() &&
        !String(parsed.contact_email || '').trim() &&
        (!Array.isArray(parsed.attachments) || parsed.attachments.length === 0);
      serverDraftState = isEmpty
        ? null
        : {
            ...parsed,
            source: 'manual',
            attachments: [],
            revision: serverRevision,
            updated_at: new Date().toISOString(),
          };
      return new Response(
        JSON.stringify({
          status: 'bug_report_draft_saved',
          stale: false,
          revision: serverRevision,
          draft: serverDraftState,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    } finally {
      inFlightDraftPutCount -= 1;
    }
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

const insertAtCaret = (el: HTMLInputElement, insertText: string) => {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  const next = el.value.slice(0, start) + insertText + el.value.slice(end);
  const nextCaret = start + insertText.length;
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set;
  assert.ok(setter, 'HTMLInputElement value setter');
  setter.call(el, next);
  el.setSelectionRange(nextCaret, nextCaret);
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
};

await check('8. Mid-string Title typing + 1000ms RTT PUT + self WS echo preserves caret & coalesces PUT #2 (case2 regression)', async () => {
  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react-dom/test-utils');
  const { OysterunBugReportModal } = await import('../src/oysterun/OysterunBugReportModal');
  const { parseOysterunBugReportDraftEvent } = await import('../src/oysterun/OysterunHostClient');
  const { getOysterunTabClientId } = await import('../src/oysterun/oysterunHostDraftSync');

  draftGetCount = 0;
  draftPutBodies.length = 0;
  deferredDraftPutQueue = [];
  maxConcurrentDraftPuts = 0;
  serverRevision = 10;
  nextDraftGetPayload = {
    draft: {
      title: 'hello world',
      affected_surface: 'Chat',
      what_happened: '',
      steps_to_reproduce: '',
      expected_behavior: '',
      contact_email: '',
      environment_notes: '',
      include_diagnostics: true,
      attachments: [],
      source: 'manual',
      drafted_by_session_name: null,
      drafted_by_session_id: null,
      revision: 10,
      updated_at: new Date().toISOString(),
    },
    revision: 10,
  };

  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);

  const renderModal = (externalEvent: ReturnType<typeof parseOysterunBugReportDraftEvent> = null) =>
    React.createElement(OysterunBugReportModal, {
      open: true,
      externalEvent,
      sidebarOpen: true,
      phone: true,
      onClose: () => undefined,
      onDraftPresenceChange: () => undefined,
    });

  await act(async () => {
    root.render(renderModal(null));
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.equal(draftGetCount, 1, 'Initial open fires exactly 1 GET');

  const titleInput = document.body.querySelector<HTMLInputElement>('[data-testid="oysterun-bug-title"]');
  assert.ok(titleInput, 'Title input present');
  assert.equal(titleInput.value, 'hello world');

  // Focus Title and place cursor in the middle (index 5, right after "hello")
  titleInput.focus();
  titleInput.setSelectionRange(5, 5);

  // Hold PUT #1 to simulate 1000ms remote tunnel RTT
  holdNextDraftPut = true;
  await act(async () => {
    insertAtCaret(titleInput, ' X');
  });
  assert.equal(titleInput.value, 'hello X world');
  assert.equal(titleInput.selectionStart, 7);

  // Wait past 450ms debounce so PUT #1 starts and is held in flight
  await act(async () => {
    await new Promise((r) => setTimeout(r, 500));
  });
  assert.equal(draftPutBodies.length, 1, 'PUT #1 started');
  assert.equal(draftPutBodies[0].title, 'hello X world');
  assert.equal(draftPutBodies[0].client_id, getOysterunTabClientId());
  assert.equal(deferredDraftPutQueue.length, 1, 'PUT #1 held in flight');

  // While PUT #1 is still in flight, continue typing mid-string at caret index 7
  await act(async () => {
    insertAtCaret(titleInput, 'Y');
    await new Promise((r) => setTimeout(r, 500));
  });
  assert.equal(titleInput.value, 'hello XY world');
  assert.equal(titleInput.selectionStart, 8);
  assert.equal(draftPutBodies.length, 1, 'Single-flight queue prevents concurrent PUT #2 while PUT #1 is in flight');

  // Resolve PUT #1 AND deliver Host's self-originated WS echo (older snapshot "hello X world")
  const selfWsEvent = parseOysterunBugReportDraftEvent({
    change_kinds: ['bug_report.draft_ready'],
    open: false,
    has_draft: true,
    draft_source: 'manual',
    actor: 'user',
    revision: 11,
    origin_client_id: getOysterunTabClientId(),
    updated_fields: ['title'],
  });
  assert.ok(selfWsEvent && selfWsEvent.is_self === true, 'WS parser identifies self-originated echo');

  await act(async () => {
    const resolvePut1 = deferredDraftPutQueue.shift();
    assert.ok(resolvePut1);
    serverRevision = 11;
    resolvePut1(
      new Response(
        JSON.stringify({
          status: 'bug_report_draft_saved',
          stale: false,
          revision: 11,
          draft: { ...nextDraftGetPayload.draft, title: 'hello X world', revision: 11 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    root.render(renderModal(selfWsEvent));
    await new Promise((r) => setTimeout(r, 100));
  });

  // CRITICAL ASSERTIONS: zero redundant GET, zero reverted characters, caret STILL at index 8!
  assert.equal(draftGetCount, 1, 'Self WS echo MUST NOT trigger redundant GET /bug-reports/draft');
  assert.equal(titleInput.value, 'hello XY world', 'Mid-string edit MUST NOT be reverted');
  assert.equal(titleInput.selectionStart, 8, 'Caret selectionStart MUST stay at mid-string index 8 (no jump to end)');
  assert.equal(titleInput.selectionEnd, 8, 'Caret selectionEnd MUST stay at mid-string index 8');
  assert.equal(draftPutBodies.length, 2, 'Coalesced follow-up PUT #2 fired automatically');
  assert.equal(draftPutBodies[1].title, 'hello XY world');
  assert.equal(maxConcurrentDraftPuts, 1, 'Strictly at most 1 PUT in flight at any time');

  await act(async () => {
    root.unmount();
  });
  mount.remove();
});

await check('9. Removing uploaded attachment while typing unsaved Title preserves Title & caret across self draft_cleared echo', async () => {
  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react-dom/test-utils');
  const { OysterunBugReportModal } = await import('../src/oysterun/OysterunBugReportModal');
  const { parseOysterunBugReportDraftEvent } = await import('../src/oysterun/OysterunHostClient');
  const { getOysterunTabClientId } = await import('../src/oysterun/oysterunHostDraftSync');

  draftGetCount = 0;
  draftPutBodies.length = 0;
  serverRevision = 20;
  nextDraftGetPayload = {
    draft: {
      title: '',
      affected_surface: 'Chat',
      what_happened: '',
      steps_to_reproduce: '',
      expected_behavior: '',
      contact_email: '',
      environment_notes: '',
      include_diagnostics: true,
      attachments: [
        {
          upload_id: '11111111-1111-1111-1111-111111111111',
          filename: 'old.png',
          mime_type: 'image/png',
          kind: 'image',
          size_bytes: 1024,
          sha256: 'abc',
          uploaded_by: 'user',
          created_at: new Date().toISOString(),
        },
      ],
      source: 'manual',
      drafted_by_session_name: null,
      drafted_by_session_id: null,
      revision: 20,
      updated_at: new Date().toISOString(),
    },
    revision: 20,
  };

  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);

  await act(async () => {
    root.render(
      React.createElement(OysterunBugReportModal, {
        open: true,
        externalEvent: null,
        sidebarOpen: true,
        phone: false,
        onClose: () => undefined,
        onDraftPresenceChange: () => undefined,
      })
    );
    await new Promise((r) => setTimeout(r, 30));
  });

  const titleInput = document.body.querySelector<HTMLInputElement>('[data-testid="oysterun-bug-title"]');
  const removeBtn = document.body.querySelector<HTMLButtonElement>('.oysterun-bug-file-remove');
  assert.ok(titleInput && removeBtn, 'Title input & attachment remove button present');

  await act(async () => {
    setInputValue(titleInput, 'Unsaved title before deleting attachment');
    removeBtn.click();
    const selfCleared = parseOysterunBugReportDraftEvent({
      change_kinds: ['bug_report.draft_cleared'],
      has_draft: false,
      revision: 21,
      origin_client_id: getOysterunTabClientId(),
      actor: 'user',
    });
    root.render(
      React.createElement(OysterunBugReportModal, {
        open: true,
        externalEvent: selfCleared,
        sidebarOpen: true,
        phone: false,
        onClose: () => undefined,
        onDraftPresenceChange: () => undefined,
      })
    );
    await new Promise((r) => setTimeout(r, 520));
  });

  assert.equal(titleInput.value, 'Unsaved title before deleting attachment', 'Unsaved Title preserved after attachment delete');
  assert.ok(draftPutBodies.length >= 1, 'Debounced PUT persisted unsaved Title with empty attachments');
  assert.equal(draftPutBodies[draftPutBodies.length - 1].title, 'Unsaved title before deleting attachment');
  assert.deepEqual(draftPutBodies[draftPutBodies.length - 1].attachments, []);

  await act(async () => {
    root.unmount();
  });
  mount.remove();
});

await check('10. Empty-text self-echo does NOT reset Affected surface or Include diagnostics', async () => {
  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react-dom/test-utils');
  const { OysterunBugReportModal } = await import('../src/oysterun/OysterunBugReportModal');
  const { parseOysterunBugReportDraftEvent } = await import('../src/oysterun/OysterunHostClient');
  const { getOysterunTabClientId } = await import('../src/oysterun/oysterunHostDraftSync');

  draftPutBodies.length = 0;
  serverRevision = 30;
  nextDraftGetPayload = { draft: null, revision: 30 };

  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);

  await act(async () => {
    root.render(
      React.createElement(OysterunBugReportModal, {
        open: true,
        externalEvent: null,
        sidebarOpen: true,
        phone: false,
        onClose: () => undefined,
        onDraftPresenceChange: () => undefined,
      })
    );
    await new Promise((r) => setTimeout(r, 25));
  });

  const titleInput = document.body.querySelector<HTMLInputElement>('[data-testid="oysterun-bug-title"]');
  const surfaceSelect = document.body.querySelector<HTMLSelectElement>('[data-testid="oysterun-bug-surface"]');
  const diagCheckbox = document.body.querySelector<HTMLInputElement>('[data-testid="oysterun-bug-include-diagnostics"]');
  assert.ok(titleInput && surfaceSelect && diagCheckbox);

  await act(async () => {
    setSelectValue(surfaceSelect, 'Scheduler');
    diagCheckbox.click();
    setInputValue(titleInput, 'temp');
    setInputValue(titleInput, '');
    await new Promise((r) => setTimeout(r, 520));
    const selfCleared = parseOysterunBugReportDraftEvent({
      change_kinds: ['bug_report.draft_cleared'],
      has_draft: false,
      revision: serverRevision,
      origin_client_id: getOysterunTabClientId(),
      actor: 'user',
    });
    root.render(
      React.createElement(OysterunBugReportModal, {
        open: true,
        externalEvent: selfCleared,
        sidebarOpen: true,
        phone: false,
        onClose: () => undefined,
        onDraftPresenceChange: () => undefined,
      })
    );
    await new Promise((r) => setTimeout(r, 30));
  });

  assert.equal(surfaceSelect.value, 'Scheduler', 'Affected surface must NOT reset to Chat');
  assert.equal(diagCheckbox.checked, false, 'Include diagnostics must NOT reset to true');

  await act(async () => {
    root.unmount();
  });
  mount.remove();
});

await check('11. Rapid close -> reopen waits for closing flush PUT before firing reopen GET', async () => {
  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react-dom/test-utils');
  const { OysterunBugReportModal } = await import('../src/oysterun/OysterunBugReportModal');

  draftGetCount = 0;
  draftPutBodies.length = 0;
  deferredDraftPutQueue = [];
  serverRevision = 40;
  nextDraftGetPayload = { draft: null, revision: 40 };

  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);

  let isOpen = true;
  const renderCurrent = () =>
    React.createElement(OysterunBugReportModal, {
      open: isOpen,
      externalEvent: null,
      sidebarOpen: true,
      phone: false,
      onClose: () => {
        isOpen = false;
      },
      onDraftPresenceChange: () => undefined,
    });

  await act(async () => {
    root.render(renderCurrent());
    await new Promise((r) => setTimeout(r, 25));
  });
  assert.equal(draftGetCount, 1);

  const titleInput = document.body.querySelector<HTMLInputElement>('[data-testid="oysterun-bug-title"]');
  const closeBtn = document.body.querySelector<HTMLButtonElement>('.oysterun-overlay-close');
  assert.ok(titleInput && closeBtn);

  // Hold the close-flush PUT in flight, then immediately close & reopen modal
  holdNextDraftPut = true;
  await act(async () => {
    setInputValue(titleInput, 'Typed right before close');
    closeBtn.click();
    root.render(renderCurrent());
  });
  assert.equal(deferredDraftPutQueue.length, 1, 'Close flush PUT is in flight');

  // Reopen immediately while close flush PUT is still pending
  isOpen = true;
  await act(async () => {
    root.render(renderCurrent());
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.equal(draftGetCount, 1, 'Reopen GET MUST wait for pending close PUT before firing');

  // Now resolve close flush PUT -> reopen GET runs and reads updated draft
  nextDraftGetPayload = {
    draft: {
      title: 'Typed right before close',
      affected_surface: 'Chat',
      what_happened: '',
      steps_to_reproduce: '',
      expected_behavior: '',
      contact_email: '',
      environment_notes: '',
      include_diagnostics: true,
      attachments: [],
      source: 'manual',
      drafted_by_session_name: null,
      drafted_by_session_id: null,
      revision: 41,
      updated_at: new Date().toISOString(),
    },
    revision: 41,
  };
  await act(async () => {
    const resolveClosePut = deferredDraftPutQueue.shift();
    assert.ok(resolveClosePut);
    resolveClosePut(
      new Response(
        JSON.stringify({
          status: 'bug_report_draft_saved',
          stale: false,
          revision: 41,
          draft: nextDraftGetPayload.draft,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    await new Promise((r) => setTimeout(r, 40));
  });

  assert.equal(draftGetCount, 2, 'Reopen GET fired strictly AFTER closing PUT resolved');
  const reopenedTitle = document.body.querySelector<HTMLInputElement>('[data-testid="oysterun-bug-title"]');
  assert.equal(reopenedTitle?.value, 'Typed right before close');

  await act(async () => {
    root.unmount();
  });
  mount.remove();
});

await check('12. External Agent push while user is focused in Title preserves Title & caret while merging Agent steps, attachment & badge (Option A)', async () => {
  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react-dom/test-utils');
  const { OysterunBugReportModal } = await import('../src/oysterun/OysterunBugReportModal');
  const { parseOysterunBugReportDraftEvent } = await import('../src/oysterun/OysterunHostClient');

  draftGetCount = 0;
  serverRevision = 50;
  nextDraftGetPayload = { draft: null, revision: 50 };

  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);

  await act(async () => {
    root.render(
      React.createElement(OysterunBugReportModal, {
        open: true,
        externalEvent: null,
        sidebarOpen: true,
        phone: false,
        onClose: () => undefined,
        onDraftPresenceChange: () => undefined,
      })
    );
    await new Promise((r) => setTimeout(r, 25));
  });

  const titleInput = document.body.querySelector<HTMLInputElement>('[data-testid="oysterun-bug-title"]');
  const stepsInput = document.body.querySelector<HTMLTextAreaElement>('[data-testid="oysterun-bug-steps"]');
  assert.ok(titleInput && stepsInput);

  titleInput.focus();
  await act(async () => {
    setInputValue(titleInput, 'User focused title');
    titleInput.setSelectionRange(4, 4);
  });

  // Agent pushes an incremental draft update (different title, new steps, new agent.log attachment)
  nextDraftGetPayload = {
    draft: {
      title: 'Agent overwritten title',
      affected_surface: 'Chat',
      what_happened: '',
      steps_to_reproduce: '1. Reproduced by Agent',
      expected_behavior: '',
      contact_email: '',
      environment_notes: 'WebKit 26.0',
      include_diagnostics: true,
      attachments: [
        {
          upload_id: '22222222-2222-2222-2222-222222222222',
          filename: 'agent.log',
          mime_type: 'text/plain',
          kind: 'text',
          size_bytes: 512,
          sha256: 'def',
          uploaded_by: 'agent',
          created_at: new Date().toISOString(),
        },
      ],
      source: 'agent',
      drafted_by_session_name: 'Triage Session',
      drafted_by_session_id: 'sess-agent',
      revision: 55,
      updated_at: new Date().toISOString(),
    },
    revision: 55,
  };
  const agentEvent = parseOysterunBugReportDraftEvent({
    change_kinds: ['bug_report.draft_ready'],
    open: true,
    has_draft: true,
    draft_source: 'agent',
    actor: 'agent',
    drafted_by_session_name: 'Triage Session',
    revision: 55,
    origin_client_id: null,
    updated_fields: ['title', 'steps_to_reproduce', 'attachments'],
  });
  assert.ok(agentEvent && agentEvent.is_self === false);

  await act(async () => {
    root.render(
      React.createElement(OysterunBugReportModal, {
        open: true,
        externalEvent: agentEvent,
        sidebarOpen: true,
        phone: false,
        onClose: () => undefined,
        onDraftPresenceChange: () => undefined,
      })
    );
    await new Promise((r) => setTimeout(r, 40));
  });

  assert.equal(titleInput.value, 'User focused title', 'Focused/dirty user Title MUST NOT be overwritten by Agent');
  assert.equal(titleInput.selectionStart, 4, 'Caret in focused Title preserved at index 4');
  assert.equal(stepsInput.value, '1. Reproduced by Agent', 'Non-conflicting Agent steps merged seamlessly');
  assert.ok(document.body.querySelector('[data-testid="oysterun-bug-drafted-by-agent"]'), 'Drafted by Agent pill shown');
  assert.match(document.body.textContent || '', /agent\.log/, 'Agent attachment merged seamlessly');

  await act(async () => {
    root.unmount();
  });
  mount.remove();
});

await check('13. IME compositionstart defers auto-save until compositionend; transient PUT failure preserves input & clears false Draft saved', async () => {
  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react-dom/test-utils');
  const { OysterunBugReportModal } = await import('../src/oysterun/OysterunBugReportModal');

  draftPutBodies.length = 0;
  serverRevision = 60;
  nextDraftGetPayload = { draft: null, revision: 60 };

  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);

  await act(async () => {
    root.render(
      React.createElement(OysterunBugReportModal, {
        open: true,
        externalEvent: null,
        sidebarOpen: true,
        phone: false,
        onClose: () => undefined,
        onDraftPresenceChange: () => undefined,
      })
    );
    await new Promise((r) => setTimeout(r, 25));
  });

  const titleInput = document.body.querySelector<HTMLInputElement>('[data-testid="oysterun-bug-title"]');
  assert.ok(titleInput);

  // Start IME composition, type pre-edit syllables, wait >500ms -> zero PUTs
  await act(async () => {
    titleInput.dispatchEvent(new dom.window.Event('compositionstart', { bubbles: true }));
    setInputValue(titleInput, 'ㄓㄨˋ');
    await new Promise((r) => setTimeout(r, 520));
  });
  assert.equal(draftPutBodies.length, 0, 'Zero PUTs fired during active IME composition');

  // Make first PUT after compositionend fail transiently -> input preserved, Draft saved not falsely shown
  failNextDraftPutCount = 1;
  await act(async () => {
    setInputValue(titleInput, '游標測試');
    titleInput.dispatchEvent(new dom.window.Event('compositionend', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 550));
  });
  assert.equal(draftPutBodies.length, 1, 'PUT fired after compositionend');
  assert.equal(titleInput.value, '游標測試', 'User input untouched after transient PUT failure');
  const draftStatusEl = document.body.querySelector('[data-testid="oysterun-bug-report-draft-status"]');
  assert.equal(draftStatusEl?.textContent?.trim() || '', '', 'Draft saved must NOT falsely display on failed PUT');

  await act(async () => {
    root.unmount();
  });
  mount.remove();
});

console.log(`P835 UI contract checks: ${passed} passed`);
