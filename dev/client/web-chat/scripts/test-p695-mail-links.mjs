// P695: Mail links behave like the same links in chat. File preview and
// Explorer open in this page through the parent's frame-load path (WebKit runs
// no listener in the script-free Mail frame), and a link written with another
// address of this Host (P671 host_origins) is this Host, opened on the page's
// own address.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAIL_APP_PAGE_PATH, MAIL_SAME_PAGE_KINDS, normalizeTrustedMailHref } from '../src/oysterun/surfaces/mail/mailLinkTarget.js';

const page = 'https://demo-host.tunnel.oysterun.com';
const permanent = 'https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com';
const origins = [page, permanent, 'http://localhost:8802', 'http://127.0.0.1:8802'];
const n = (href, hostOrigins = origins) => normalizeTrustedMailHref(href, page, hostOrigins);

// Same Host at the page address or any reported alias: a path on this page.
for (const origin of [page, permanent, 'http://127.0.0.1:8802']) {
  assert.equal(n(`${origin}/app/file-preview?path=%2Ftmp%2Fa.md&mode=raw#L3`), '/app/file-preview?path=%2Ftmp%2Fa.md&mode=raw#L3', origin);
  assert.equal(n(`${origin}/app/explorer?path=%2Ftmp`), '/app/explorer?path=%2Ftmp', origin);
  assert.equal(n(`${origin}${MAIL_APP_PAGE_PATH}?schedule_id=s1`), '/app/scheduler?schedule_id=s1', origin);
  assert.equal(n(`${origin}/sites/team/report/`), '/sites/team/report/', origin);
  // Other Host pages are not Mail destinations.
  assert.equal(n(`${origin}/app/sessions/x/chat`), '', origin);
}
assert.equal(n('/app/explorer?path=%2Ftmp'), '/app/explorer?path=%2Ftmp');
// Before /health answers only the page address counts (P671).
assert.equal(n(`${permanent}/app/explorer?path=%2Ftmp`, []), `${permanent}/app/explorer?path=%2Ftmp`);
// Another Host and external sites stay absolute (new tab by the existing rules).
assert.equal(n('https://h-zzzzzzzzzzzzzzzz.tunnel.oysterun.com/app/explorer?path=%2F'), 'https://h-zzzzzzzzzzzzzzzz.tunnel.oysterun.com/app/explorer?path=%2F');
assert.equal(n('https://example.com/a?b=1#c'), 'https://example.com/a?b=1#c');
// Unsafe schemes are disabled; fragments stay.
for (const href of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x']) assert.equal(n(href), '', href);
assert.equal(n('#top'), '#top');
assert.equal(n(''), '');

assert.deepEqual([...MAIL_SAME_PAGE_KINDS], ['app-page', 'file-preview', 'explorer']);

const consumer = readFileSync(new URL('../src/oysterun/surfaces/mail/OriginalMailConsumer.ts', import.meta.url), 'utf8');
assert.match(consumer, /return normalizeMailHref\(rawHref, BASE\);/);
assert.match(consumer, /const samePage = MAIL_SAME_PAGE_KINDS\.includes\(safeKind\);/);
assert.match(consumer, /appPage: samePage,/);
// The Host address list is known before a Mail's links are prepared.
assert.match(consumer, /await loadOysterunKnownHostOrigins\(\);\s*if \(live && generation === ticket\) await loadMailDetail\(route\.mailId\);/);
assert.doesNotMatch(consumer, /const MAIL_APP_PAGE_PATH = /);
// Desktop: the frame is restored only when the page stayed on the Mail, so no
// extra history entry follows the navigation (one Back returns to the Mail).
assert.match(consumer, /if \(runtime\.internalBrowser\(\)\) restoreMail\(\);\s*const mailAddress = window\.location\.pathname;/);
assert.match(consumer, /if \(!runtime\.internalBrowser\(\) && window\.location\.pathname === mailAddress\) restoreMail\(\);/);
console.log('test-p695-mail-links: pass');
