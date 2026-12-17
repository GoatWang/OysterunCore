// P674: the App's website view copies its link as soon as the address is known (not after the page loads), and in the
// iPhone / Android App an "Open in browser" button opens the same address in the phone's own browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const root = new URL('..', import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), 'utf8');
const exportsObject = {};
vm.runInNewContext(
  ts.transpileModule(read('src/oysterun/surfaces/standalone/browserShareTarget.ts'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText,
  { exports: exportsObject }
);
const { browserShareTarget } = exportsObject;

test('the link is the route target from the first moment, then the page shown now; none once unavailable', () => {
  // Entering: handoff not back, frame not loaded: currentTarget is already the route target (history[0]).
  assert.equal(browserShareTarget(false, '/sites/demo/page.html?x=1#part', '/sites/demo/page.html?x=1#part'), '/sites/demo/page.html?x=1#part');
  assert.equal(browserShareTarget(false, '', '/sites/demo/'), '/sites/demo/', 'no history entry yet: the route target');
  // The handoff normalized the address, or the user moved to another page inside the site.
  assert.equal(browserShareTarget(false, '/sites/demo/index.html', '/sites/demo/'), '/sites/demo/index.html');
  assert.equal(browserShareTarget(false, '/sites/demo/page2.html', '/sites/demo/'), '/sites/demo/page2.html');
  // Handoff or validation failed.
  assert.equal(browserShareTarget(true, '/sites/demo/', '/sites/demo/'), '');
});

test('BrowserSurface no longer waits for loading to offer the link', () => {
  const surface = read('src/oysterun/surfaces/standalone/BrowserSurface.tsx');
  assert.match(surface, /const shareTarget = useMemo\(\s*\(\) => browserShareTarget\(unavailable, currentTarget, target\),\s*\[currentTarget, target, unavailable\]\s*\);/);
  assert.doesNotMatch(surface, /!loading && !unavailable \? currentTarget/);
});

test('Open in browser: App only, next to Copy link, same availability, the full current address', () => {
  const chrome = read('src/oysterun/surfaces/standalone/OriginalStandaloneChrome.tsx');
  assert.match(chrome, /\{iconButton\('share', 'Copy browser link', browser\.share, !browser\.shareTarget\)\}\s*\{browser\.openExternal &&\s*iconButton\('external', 'Open in browser', browser\.openExternal, !browser\.shareTarget\)\}/);
  const surface = read('src/oysterun/surfaces/standalone/BrowserSurface.tsx');
  assert.match(surface, /openExternal:isOysterunNativeApp\(\)\?openExternal:undefined/);
  // P744: the address is the Host's websites address once the website opened there.
  assert.match(surface, /openOysterunSystemBrowser\(new URL\(shareTarget, siteOrigin \|\| runtime\.origin\(\)\)\.toString\(\)\)/);
});

test('the phone browser: Android through the App plugin, iPhone through the new window Capacitor hands to Safari', () => {
  const device = read('src/oysterun/device/OysterunDevice.ts');
  assert.match(device, /const SystemBrowser = registerPlugin<SystemBrowserPlugin>\('OysterunSystemBrowser'\);/);
  assert.match(device, /export async function openOysterunSystemBrowser\(url: string\): Promise<void> \{\s*if \(isOysterunAndroidApp\(\)\) \{\s*await SystemBrowser\.open\(\{ url \}\);\s*return;\s*\}\s*window\.open\(url, '_blank', 'noopener'\);/);
  const plugin = read('android/app/src/main/java/com/oysterun/app/OysterunSystemBrowserPlugin.java');
  assert.match(plugin, /@CapacitorPlugin\(name = "OysterunSystemBrowser"\)/);
  assert.match(plugin, /if \(!\("https"\.equals\(scheme\) \|\| "http"\.equals\(scheme\)\) \|\| url\.getHost\(\) == null\) \{/);
  assert.match(plugin, /new Intent\(Intent\.ACTION_VIEW, url\)\.addCategory\(Intent\.CATEGORY_BROWSABLE\)/);
  const activity = read('android/app/src/main/java/com/oysterun/app/MainActivity.java');
  assert.match(activity, /registerPlugin\(OysterunSystemBrowserPlugin\.class\);/);
});
