import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// P849 §2.6 Design B (Default ON) Bug Report Contact Email Toggle UI test:
// 1. Bound Host with non-empty bound_email_display -> toggle ON by default, submits bound email.
// 2. Toggle OFF -> submits empty contact_email (anonymous).
// 3. Click "Use a different email" -> expands manual input overriding bound email.
// 4. Unbound (Local only) Host OR bound with empty email -> keeps optional free-text box.

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://p849-bug.test/app/sessions/s1/chat',
});
const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window = dom.window;
globals.document = dom.window.document;
globals.location = dom.window.location;
globals.localStorage = dom.window.localStorage;
globals.sessionStorage = dom.window.sessionStorage;
globals.WebSocket = class MockWebSocket {
  static OPEN = 1;
  readyState = 3;
  addEventListener() {}
  removeEventListener() {}
  close() {}
  send() {}
};
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (!(key in globalThis)) {
    globals[key] = (dom.window as unknown as Record<string, unknown>)[key];
  }
}
Object.defineProperty(globals, 'navigator', { value: dom.window.navigator, configurable: true });
dom.window.localStorage.setItem('oysterun_token', 'tok-p849-bug');

let mockContextPayload: { bound: boolean; bound_provider: string | null; bound_email_display: string | null } = {
  bound: true,
  bound_provider: 'apple',
  bound_email_display: 'alice@example.com',
};
const submittedPayloads: Array<Record<string, unknown>> = [];

const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method || 'GET').toUpperCase();
  if (url.includes('/bug-reports/context') && method === 'GET') {
    return new Response(JSON.stringify(mockContextPayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (url.includes('/bug-reports/draft') && method === 'GET') {
    return new Response(JSON.stringify({ status: 'ok', draft: null, revision: 0 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (url.includes('/bug-reports/draft') && method === 'PUT') {
    return new Response(JSON.stringify({ status: 'ok', draft: JSON.parse(String(init?.body || '{}')), revision: 1 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (url.includes('/bug-reports/diagnostics-preview') && method === 'GET') {
    return new Response(JSON.stringify({ diagnostics: { host_version: '1.7.0' }, size_bytes: 32 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (url.includes('/bug-reports/submit') && method === 'POST') {
    submittedPayloads.push(JSON.parse(String(init?.body || '{}')));
    return new Response(
      JSON.stringify({ status: 'bug_report_submitted', report_id: 'BUG-P849', revision: 2 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
  return new Response(JSON.stringify({ status: 'ok' }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
globals.fetch = mockFetch;
dom.window.fetch = mockFetch;

const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');
const { OysterunBugReportModal } = await import('../src/oysterun/OysterunBugReportModal');

const flush = async (n = 8) => {
  for (let i = 0; i < n; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof dom.window.HTMLTextAreaElement
    ? dom.window.HTMLTextAreaElement.prototype
    : dom.window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
}

const container = dom.window.document.createElement('div');
dom.window.document.body.appendChild(container);
const root = createRoot(container);

const renderModal = async (open: boolean) => {
  await act(async () => {
    root.render(
      React.createElement(OysterunBugReportModal, {
        open,
        sidebarOpen: true,
        phone: false,
        onClose: () => undefined,
        onDraftPresenceChange: () => undefined,
      })
    );
  });
  await flush();
};

const fillRequiredAndSubmit = async () => {
  const titleInput = dom.window.document.querySelector('[data-testid="oysterun-bug-title"]') as HTMLInputElement;
  const whatInput = dom.window.document.querySelector('[data-testid="oysterun-bug-what-happened"]') as HTMLTextAreaElement;
  const submitBtn = dom.window.document.querySelector('[data-testid="oysterun-bug-report-submit"]') as HTMLButtonElement;
  await act(async () => {
    setNativeValue(titleInput, 'Test bug title');
    setNativeValue(whatInput, 'Something broke');
  });
  await flush();
  await act(async () => {
    submitBtn.click();
  });
  await flush();
};

// Case 1: Bound Host with email -> toggle defaults ON and submits bound email
mockContextPayload = { bound: true, bound_provider: 'apple', bound_email_display: 'alice@example.com' };
await renderModal(true);
const toggle1 = dom.window.document.querySelector('[data-testid="oysterun-bug-email-toggle"]') as HTMLInputElement;
assert.ok(toggle1, 'Bound Host with email must show contact email toggle');
assert.equal(toggle1.checked, true, 'Design B toggle must default ON');
assert.match(
  dom.window.document.querySelector('[data-testid="oysterun-bug-email-toggle-card"]')?.textContent || '',
  /Include account email for follow-up \(alice@example\.com\)/
);
assert.equal(dom.window.document.querySelector('[data-testid="oysterun-bug-email"]'), null, 'Manual input hidden by default');
await fillRequiredAndSubmit();
assert.equal(submittedPayloads.at(-1)?.contact_email, 'alice@example.com');

// Case 2: Bound Host -> toggle OFF sends anonymous (empty contact_email)
await renderModal(false);
await renderModal(true);
const toggle2 = dom.window.document.querySelector('[data-testid="oysterun-bug-email-toggle"]') as HTMLInputElement;
assert.equal(toggle2.checked, true);
await act(async () => {
  toggle2.click();
});
await flush();
assert.equal(toggle2.checked, false);
await fillRequiredAndSubmit();
assert.equal(submittedPayloads.at(-1)?.contact_email, '');

// Case 3: Bound Host -> "Use a different email" expands manual input overriding bound email
await renderModal(false);
await renderModal(true);
const useDifferentBtn = dom.window.document.querySelector('[data-testid="oysterun-bug-use-different-email"]') as HTMLButtonElement;
assert.ok(useDifferentBtn);
assert.match(useDifferentBtn.textContent || '', /Use a different email/);
await act(async () => {
  useDifferentBtn.click();
});
await flush();
const overrideInput = dom.window.document.querySelector('[data-testid="oysterun-bug-email"]') as HTMLInputElement;
assert.ok(overrideInput, 'Clicking Use a different email must expand manual input');
await act(async () => {
  setNativeValue(overrideInput, 'alt-contact@example.org');
});
await fillRequiredAndSubmit();
assert.equal(submittedPayloads.at(-1)?.contact_email, 'alt-contact@example.org');

// Case 4A: Unbound (Local only) Host -> keeps existing optional free-text box
mockContextPayload = { bound: false, bound_provider: null, bound_email_display: null };
await renderModal(false);
await renderModal(true);
assert.equal(dom.window.document.querySelector('[data-testid="oysterun-bug-email-toggle"]'), null);
assert.ok(dom.window.document.querySelector('[data-testid="oysterun-bug-email"]'));

// Case 4B: Bound Host with empty email -> keeps existing optional free-text box
mockContextPayload = { bound: true, bound_provider: 'apple', bound_email_display: null };
await renderModal(false);
await renderModal(true);
assert.equal(dom.window.document.querySelector('[data-testid="oysterun-bug-email-toggle"]'), null);
const emptyEmailBox = dom.window.document.querySelector('[data-testid="oysterun-bug-email"]') as HTMLInputElement;
assert.ok(emptyEmailBox);
await fillRequiredAndSubmit();
assert.equal(submittedPayloads.at(-1)?.contact_email, '');

await act(async () => {
  root.unmount();
});
dom.window.close();
console.log('PASS test-p849-bug-report-toggle-ui (all 5 Design B contact email toggle states verified)');
