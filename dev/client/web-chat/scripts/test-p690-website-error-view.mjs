// P690 Q1 A: the App's website view shows the Host's "This website or page cannot be opened" page as it is,
// instead of replacing it with "Website unavailable". The view recognises the page by its meta marker.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildWebsiteErrorPage } from '../../../../host-service/website-error-page.mjs';

const surface = readFileSync(new URL('../src/oysterun/surfaces/standalone/BrowserSurface.tsx', import.meta.url), 'utf8');
const marker = /querySelector\('meta\[name="([^"]+)"\]'\)/.exec(surface)?.[1];
assert.equal(marker, 'oysterun-website-error', 'the view looks for the Host page marker');
const page = buildWebsiteErrorPage({ reason: 'page_not_found', requestedPath: '/sites/a/p.html**', suggestion: '/sites/a/p.html' });
assert.match(page, new RegExp(`<meta name="${marker}" content="page_not_found">`), 'the Host page carries the marker');
// P744: the page reports the marker through the Host's frame bridge (or is read directly in a same-origin frame).
const record = surface.slice(surface.indexOf('const recordLoadedPage'), surface.indexOf('const normalizedLoaded'));
assert.match(record, /if \(websiteError\) \{[^]*setUnavailable\(false\);[^]*setError\(''\);[^]*return;/, 'the error page stays visible');
assert.match(surface, /await recordLoadedPage\(readable, loadedFrameWebsiteError\(frameRef\.current\)\);/);
assert.match(surface, /recordLoadedPageRef\.current\(oysterunSiteFramePath\(message\.href, siteOrigin\), message\.websiteError\)/);
const bridge = readFileSync(new URL('../../../../host-service/site-origin.mjs', import.meta.url), 'utf8');
assert.match(bridge, new RegExp(`websiteError: Boolean\\(document\\.querySelector\\('meta\\[name="${marker}"\\]'\\)\\)`), 'the bridge reports the same marker');
assert.throws(() => buildWebsiteErrorPage({ reason: 'made_up' }), /Unknown website error reason/);
assert.ok(!buildWebsiteErrorPage({ reason: 'unknown_project', requestedPath: '/sites/<b>x</b>' }).includes('<b>x</b>'), 'escaped');
console.log('P690 website error view: ok');
