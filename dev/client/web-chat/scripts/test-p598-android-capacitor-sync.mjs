// P598: the Capacitor config generator, the sync wrapper and the bundle-parity check cover the Android project.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const root = mkdtempSync(join(tmpdir(), 'oysterun-p598-android-sync-'));
after(() => rmSync(root, { recursive: true, force: true }));
const ANDROID_PUBLIC = 'android/app/src/main/assets/public';
const ANDROID_CONFIG = 'android/app/src/main/assets/capacitor.config.json';
let serial = 0;

function fixture() {
  const dir = join(root, String(++serial));
  const chat = join(dir, 'dev/client/web-chat');
  for (const part of ['scripts', 'node_modules/jsqr/dist', ANDROID_PUBLIC, 'android'])
    mkdirSync(join(chat, part), { recursive: true });
  mkdirSync(join(dir, 'tool_scripts'), { recursive: true });
  mkdirSync(join(dir, 'static/site_source/manifests'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (const name of [
    'write-routec-capacitor-config.mjs',
    'routec-capacitor-host-origin.cjs',
    'routec-capacitor-install-help.mjs',
    'check-routec-capacitor-bundle-parity.mjs',
  ]) {
    cpSync(join(source, 'dev/client/web-chat/scripts', name), join(chat, 'scripts', name));
  }
  cpSync(
    join(source, 'dev/client/web-chat/capacitor-bootstrap'),
    join(chat, 'capacitor-bootstrap'),
    { recursive: true }
  );
  for (const name of ['public_site.json', 'host_install.json']) {
    cpSync(
      join(source, 'static/site_source/manifests', name),
      join(dir, 'static/site_source/manifests', name)
    );
  }
  writeFileSync(join(chat, 'node_modules/jsqr/dist/jsQR.js'), 'window.jsQR = () => null;');
  for (const name of ['sync_routec_capacitor_ios.sh', 'sync_routec_capacitor_android.sh']) {
    cpSync(join(source, 'tool_scripts', name), join(dir, 'tool_scripts', name));
  }
  const ledger = join(dir, 'ledger');
  writeFileSync(
    join(dir, 'tool_scripts/oysterun_service_common.sh'),
    `ROOT_DIR=${JSON.stringify(dir)}\nROUTEC_WEB_CHAT_DIR=${JSON.stringify(
      chat
    )}\nHOST_PORT_OVERRIDE=""; CONFIG_PATH=""; HOST_PORT=""\n` +
      `configure_stack_runtime(){ echo resolve >> ${JSON.stringify(
        ledger
      )}; }\nrequire_host_port_configured(){ :; }\nensure_runtime_dirs(){ :; }\nsync_host_stack_port_config(){ :; }\n` +
      `require_node_runtime(){ echo ${JSON.stringify(process.execPath)}; }\n`
  );
  // A fake npm: the config step runs the real generator; "cap sync android" copies like Capacitor does.
  const prefix = join(dir, 'prefix');
  mkdirSync(prefix);
  writeFileSync(join(prefix, 'package.json'), '{"type":"commonjs"}');
  writeFileSync(
    join(prefix, 'npm'),
    `#!${
      process.execPath
    }\nconst fs=require('fs'),p=require('path'),cp=require('child_process');const chat=${JSON.stringify(
      chat
    )};const args=process.argv.slice(2).join(' ');` +
      `fs.appendFileSync(${JSON.stringify(ledger)},'npm '+args+'\\n');` +
      `if(args==='run cap:config:ios'){process.exit(cp.spawnSync(process.execPath,[p.join(chat,'scripts/write-routec-capacitor-config.mjs')],{env:process.env,stdio:'inherit'}).status)}` +
      `if(args==='exec -- cap sync android'){fs.cpSync(p.join(chat,'capacitor-bootstrap'),p.join(chat,${JSON.stringify(
        ANDROID_PUBLIC
      )}),{recursive:true});` +
      `fs.writeFileSync(p.join(chat,${JSON.stringify(
        ANDROID_PUBLIC
      )},'cordova.js'),'');fs.copyFileSync(p.join(chat,'capacitor.config.json'),p.join(chat,${JSON.stringify(
        ANDROID_CONFIG
      )}));process.exit(0)}` +
      `throw Error('unexpected npm command '+args);\n`,
    { mode: 0o755 }
  );
  const env = {
    ...Object.fromEntries(
      ['USER', 'LOGNAME', 'PATH', 'TMPDIR']
        .filter((k) => process.env[k])
        .map((k) => [k, process.env[k]])
    ),
    HOME: dir,
  };
  env.PATH = `${prefix}:${env.PATH}`;
  return {
    dir,
    chat,
    ledger,
    sync: (args) =>
      spawnSync(
        '/bin/bash',
        [join(dir, 'tool_scripts/sync_routec_capacitor_android.sh'), ...args],
        { env, encoding: 'utf8' }
      ),
    parity: (args) =>
      spawnSync(
        process.execPath,
        [join(chat, 'scripts/check-routec-capacitor-bundle-parity.mjs'), ...args],
        { env, encoding: 'utf8' }
      ),
  };
}

test('the Android sync writes the Android project, its identity file and passes the empty-default parity', () => {
  const f = fixture();
  const r = f.sync(['--empty-default', '--app-id', 'com.example.oysteruncore', '--app-name', 'Oysterun']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Platform: {4}android/);
  const ledger = readFileSync(f.ledger, 'utf8');
  assert.match(ledger, /npm exec -- cap sync android/);
  assert.doesNotMatch(ledger, /cap sync ios|resolve/);
  assert.equal(
    readFileSync(join(f.chat, 'android/oysterun.local.properties'), 'utf8'),
    '# Generated by tool_scripts/sync_routec_capacitor_ios.sh; do not commit.\nOYSTERUN_CAPACITOR_APP_ID=com.example.oysteruncore\nOYSTERUN_CAPACITOR_APP_NAME=Oysterun\n'
  );
  assert.equal(existsSync(join(f.chat, 'ios/oysterun.local.xcconfig')), false);
  const config = JSON.parse(readFileSync(join(f.chat, ANDROID_CONFIG), 'utf8'));
  assert.deepEqual(config.android, { zoomEnabled: true, allowMixedContent: true });
  assert.equal(config.plugins.SystemBars.style, 'LIGHT');
  assert.equal(config.webDir, 'capacitor-bootstrap');
  assert.equal(config.server.url, undefined);
});

test('the parity check finds Android drift only with --platform android', () => {
  const f = fixture();
  assert.equal(
    f.sync(['--empty-default', '--app-id', 'com.example.oysteruncore.dev', '--app-name', 'OysterunCoreDev'])
      .status,
    0
  );
  let r = f.parity(['--platform', 'android', '--require-empty-default']);
  assert.equal(r.status, 0, r.stderr);
  writeFileSync(join(f.chat, ANDROID_PUBLIC, 'index.html'), '<main>old start screen</main>');
  r = f.parity(['--platform', 'android']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /capacitor_bundle_parity_failed/);
  r = f.parity(['--platform', 'android', '--generated-dir', join(f.chat, 'capacitor-bootstrap')]);
  assert.equal(r.status, 0, 'an explicit path still wins over the platform default');
  r = f.parity(['--platform', 'windows']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--platform must be ios or android/);
});

test('a production Android sync keeps the empty-default rule for all non-.dev bundle IDs', () => {
  for (const appId of ['com.example.oysteruncore', 'com.acme.oysterun', 'com.acme.oysterun.beta']) {
    const f = fixture();
    const r = f.sync(['--stack', 'task', '--app-id', appId]);
    assert.notEqual(r.status, 0, `${appId} must require --empty-default`);
    assert.match(r.stderr, /production Oysterun requires --empty-default/);
    assert.equal(existsSync(f.ledger), false);
  }
});

test('the Android Gradle build runs the same parity check and reads the ignored identity file', () => {
  const gradle = readFileSync(join(source, 'dev/client/web-chat/android/app/build.gradle'), 'utf8');
  assert.match(gradle, /rootProject\.file\('oysterun\.local\.properties'\)/);
  assert.match(gradle, /check-routec-capacitor-bundle-parity\.mjs" --platform android/);
  assert.match(gradle, /!oysterunAppId\.toLowerCase\(Locale\.ROOT\)\.endsWith\('\.dev'\)/);
  assert.match(gradle, /--require-empty-default/);
  assert.match(
    gradle,
    /tasks\.named\('preBuild'\) \{ dependsOn 'verifyOysterunCapacitorBundleParity' \}/
  );
  const ignore = readFileSync(join(source, 'dev/client/web-chat/android/.gitignore'), 'utf8');
  for (const entry of [
    'oysterun.local.properties',
    'app/src/main/assets/public',
    'app/src/main/assets/capacitor.config.json',
  ]) {
    assert.ok(ignore.split('\n').includes(entry), entry);
  }
  const manifest = readFileSync(
    join(source, 'dev/client/web-chat/android/app/src/main/AndroidManifest.xml'),
    'utf8'
  );
  for (const permission of ['CAMERA', 'RECORD_AUDIO'])
    assert.match(manifest, new RegExp(`android\\.permission\\.${permission}"`));
});

test('the Capacitor bridge reaches only the start screen and the Hosts opened from it', () => {
  const activity = readFileSync(
    join(
      source,
      'dev/client/web-chat/android/app/src/main/java/com/oysterun/app/MainActivity.java'
    ),
    'utf8'
  );
  // Capacitor's every-origin fallback channel and its every-page cookie/http interfaces are removed.
  for (const name of [
    'androidBridge',
    'CapacitorCookiesAndroidInterface',
    'CapacitorHttpAndroidInterface',
  ]) {
    assert.match(activity, new RegExp(`removeJavascriptInterface\\("${name}"\\)`), name);
  }
  // One gate checks the sender of every message; only the start screen may name a Host.
  assert.match(
    activity,
    /addWebMessageListener\(webView, "androidBridge", Collections\.singleton\("\*"\), this::onBridgeMessage\)/
  );
  assert.match(
    activity,
    /boolean allowed = OysterunPushPresentation\.isPluginCallAllowed\([\s\S]{0,400}\);\s*if \(!allowed\) \{\s*Log\.w\(TAG, "plugin call refused from/
  );
  // The bridge script is added per allowed origin, never for every origin.
  assert.match(
    activity,
    /addDocumentStartJavaScript\(bridge\.getWebView\(\), bridgeScript, Collections\.singleton\(origin\)\)/
  );
  assert.doesNotMatch(activity, /addDocumentStartJavaScript\([^;]*singleton\("\*"\)/);
  const bootstrap = readFileSync(
    join(source, 'dev/client/web-chat/capacitor-bootstrap/index.html'),
    'utf8'
  );
  const opens = bootstrap.match(/const appUrl = buildAppUrl\(([^,]+),/g);
  assert.ok(opens && opens.length >= 3);
  for (const open of opens) {
    const origin = open.match(/buildAppUrl\(([^,]+),/)[1];
    assert.ok(
      new RegExp(`await allowAppHostOrigin\\(${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:,\\s*[^)]+)?\\);`).test(bootstrap),
      `${origin} is named before it opens`
    );
  }
});

// Verifier D1: an outside page must not be able to put its own Host into the Android start screen through the URL.
async function startScreen(query, saved, { framed = false, platform = 'android', appHosts } = {}) {
  const { JSDOM } = await import('jsdom');
  const html = readFileSync(
    join(source, 'dev/client/web-chat/capacitor-bootstrap/index.html'),
    'utf8'
  );
  const d = new JSDOM(html, {
    url: `https://localhost/index.html${query}`,
    runScripts: 'outside-only',
  });
  const w = d.window;
  w.OYSTERUN_CAPACITOR_BOOTSTRAP_CONFIG = {
    defaultHostOrigin: '',
    hostTargetStorageKey: 'oysterun.stage1.host_target.v1',
    installHelpUrl: 'https://oysterun.com/getting-started/en/index.html#install-oysterun-host',
  };
  w.Capacitor = { isNativePlatform: () => true, getPlatform: () => platform, Plugins: { OysterunAppHosts: appHosts } };
  w.setTimeout = () => 1;
  w.clearTimeout = () => {};
  w.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  if (saved) w.localStorage.setItem('oysterun.stage1.host_target.v1', JSON.stringify(saved));
  w.eval(
    readFileSync(
      join(
        source,
        'dev/client/web-chat/capacitor-bootstrap/oysterun-capacitor-bootstrap-navigation.js'
      ),
      'utf8'
    )
  );
  const mainScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
  if (framed) {
    // Verifier D1b: the same page inside an outside page's hidden iframe; its window.top is another window.
    w.__framedWindow = new Proxy(w, { get: (target, key) => (key === 'top' ? {} : Reflect.get(target, key)) });
    w.eval(`(function (window) {${mainScript}\n})(window.__framedWindow);`);
  } else {
    w.eval(mainScript);
  }
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  return {
    d,
    w,
    host: () => w.document.getElementById('host-url').value,
    saved: () => w.localStorage.getItem('oysterun.stage1.host_target.v1'),
  };
}

const GOOD = 'https://h-good.tunnel.oysterun.com';
const EVIL = 'https://evil.example';

test('the bundled start screen reads native pairings before restoring an older web record', async () => {
  const legacy = [{ direct_host_url: GOOD, display_name: 'Old record' }];
  const current = [
    { direct_host_url: 'https://h-second.tunnel.oysterun.com', display_name: 'Second' },
    ...legacy,
  ];
  for (const platform of ['ios', 'android']) {
    let finish;
    const appHosts = {
      loadPairings: () => new Promise(resolve => { finish = resolve; }),
      savePairings: () => assert.fail('opening the app must not rewrite either list'),
    };
    const s = await startScreen('', legacy, { platform, appHosts });
    try {
      assert.equal(s.host(), '');
      finish({ records: JSON.stringify(current) });
      for (let i = 0; i < 20; i++) await Promise.resolve();
      assert.equal(s.host(), current[0].direct_host_url);
      assert.equal(s.w.document.querySelectorAll('#saved-panel .saved-option').length, 2);
      assert.deepEqual(JSON.parse(s.saved()), legacy);
    } finally {
      s.d.window.close();
    }
  }
});

test('the first native pairing read can resolve without data on iOS', async () => {
  const appHosts = { loadPairings: async () => undefined, savePairings: async () => {} };
  const s = await startScreen('', [{ direct_host_url: GOOD }], { platform: 'ios', appHosts });
  try {
    assert.equal(s.host(), GOOD);
    assert.doesNotMatch(s.w.document.getElementById('status').textContent, /Could not read paired Hosts/);
  } finally {
    s.d.window.close();
  }
});

// P620 (Owner 2026-11-20: "I agree to remove the logic"): the start screen takes no Host from its URL on either platform.
test('start screen ignores auth_recovery / host_origin: an unknown Host is never prefilled (D1, P620)', async () => {
  for (const platform of ['android', 'ios']) {
    const query = `?auth_recovery=local_browser_token_missing&host_origin=${encodeURIComponent(
      EVIL
    )}&return_route=/app`;
    let s = await startScreen(query, null, { platform });
    assert.equal(s.host(), '', `${platform}: an unknown Host is never prefilled from the URL`);
    assert.equal(s.saved(), null, `${platform}: nothing is saved`);
    s.d.window.close();
    s = await startScreen(query, [{ direct_host_url: GOOD, display_name: 'Good' }], { platform });
    assert.equal(s.host(), GOOD, `${platform}: the saved Host stays`);
    s.d.window.close();
  }
  const page = readFileSync(join(source, 'dev/client/web-chat/capacitor-bootstrap/index.html'), 'utf8');
  assert.doesNotMatch(page, /auth_recovery|host_origin|host_url_changed|return_route|isUntrustedLaunchHost/);
});

test('start screen ignores host_url_changed: the saved Host list is not rewritten (D1, P620)', async () => {
  const renamed = 'https://p598a1android.tunnel.oysterun.com';
  for (const platform of ['android', 'ios']) {
    for (const old of ['https://h-evil.tunnel.oysterun.com', GOOD]) {
      const s = await startScreen(
        `?host_url_changed=1&old_origin=${encodeURIComponent(old)}&new_origin=${encodeURIComponent(renamed)}`,
        [{ direct_host_url: GOOD, display_name: 'Good' }],
        { platform }
      );
      assert.equal(s.host(), GOOD, `${platform} ${old}`);
      assert.doesNotMatch(s.saved(), /p598a1android/);
      s.d.window.close();
    }
  }
});

test('native side: only the start screen or a connected Host may open the start screen (D1)', () => {
  const activity = readFileSync(
    join(
      source,
      'dev/client/web-chat/android/app/src/main/java/com/oysterun/app/MainActivity.java'
    ),
    'utf8'
  );
  assert.match(activity, /startScreenGuard = new StartScreenGuard\(bridge\);\s*bridge\.setWebViewClient\(startScreenGuard\);/);
  assert.match(
    activity,
    /if \(startScreenOrigin\.equals\(target\) && !fromApp\) \{\s*Log\.w\(TAG, "start screen navigation refused from[^;]*;\s*return true;/
  );
  assert.match(activity, /!"GET"\.equals\(request\.getMethod\(\)\)/);
});

const androidSource = (name) =>
  readFileSync(
    join(source, `dev/client/web-chat/android/app/src/main/java/com/oysterun/app/${name}`),
    'utf8'
  );

test('item 8: Android sign-in store keeps the iOS contract, Keystore encryption, own-origin rule and no backup', () => {
  const plugin = androidSource('OysterunDashboardAuthPlugin.java');
  assert.match(plugin, /static final String NAME = "OysterunDashboardAuth"/);
  for (const status of [
    'success_with_token',
    'item_not_found',
    'temporarily_unavailable',
    'unexpected_error',
  ]) {
    assert.ok(plugin.includes(`"${status}"`), status);
  }
  for (const message of [
    '"origin is required."',
    '"token is required."',
    '"Unable to save dashboard token: "',
  ]) {
    assert.ok(plugin.includes(message), message);
  }
  assert.match(plugin, /KeyGenerator\.getInstance\(KeyProperties\.KEY_ALGORITHM_AES, KEYSTORE\)/);
  assert.match(plugin, /AES\/GCM\/NoPadding/);
  const activity = androidSource('MainActivity.java');
  const pushPresentation = androidSource('OysterunPushPresentation.java');
  assert.match(activity, /registerPlugin\(OysterunDashboardAuthPlugin\.class\)/);
  assert.match(
    pushPresentation,
    /"OysterunDashboardAuth"\.equals\(safePlugin\)[\s\S]{0,120}return origin\.equals\(safeOptionOrigin\);/
  );
  const manifest = readFileSync(
    join(source, 'dev/client/web-chat/android/app/src/main/AndroidManifest.xml'),
    'utf8'
  );
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /android:dataExtractionRules="@xml\/data_extraction_rules"/);
  const rules = readFileSync(
    join(source, 'dev/client/web-chat/android/app/src/main/res/xml/data_extraction_rules.xml'),
    'utf8'
  );
  for (const section of ['cloud-backup', 'device-transfer'])
    assert.match(rules, new RegExp(`<${section}>[\\s\\S]*sharedpref[\\s\\S]*</${section}>`));
});

test('item 9 / P629: outside links from App pages open in the phone default browser; Host links stay in the App', () => {
  const activity = androidSource('MainActivity.java');
  assert.match(activity, /if \(fromApp && openOutsideLink\(request\.getUrl\(\)\)\) return true;/);
  assert.match(
    activity,
    /target\.isEmpty\(\) \|\|\s*target\.equals\(startScreenOrigin\) \|\|\s*connectedHostOrigins\.contains\(target\) \|\|\s*!\("https"\.equals\(scheme\) \|\| "http"\.equals\(scheme\)\)\s*\) \{\s*return false;/
  );
  // P629 (Owner 2026-11-22): the phone's default browser, not a Custom Tab over the App.
  assert.match(
    activity,
    /new Intent\(Intent\.ACTION_VIEW, url\)\.addCategory\(Intent\.CATEGORY_BROWSABLE\);\s*try \{\s*startActivity\(browser\);/
  );
  // P629 Pixel HP: a target=_blank link (a Mail link in its sandboxed frame) asks for a new window; it goes through the
  // same rule and never shows, and only from an App page.
  assert.match(activity, /setSupportMultipleWindows\(true\);\s*bridge\.getWebView\(\)\.setWebChromeClient\(new OutsideWindowClient\(bridge\)\);/);
  assert.match(
    activity,
    /public boolean onCreateWindow\([^)]*\) \{\s*boolean fromApp = startScreenGuard\.shownPageIsApp\(\);[\s\S]{0,900}if \(!\(fromApp && openOutsideLink\(request\.getUrl\(\)\)\)\) \{[\s\S]{0,400}return true;/
  );
  assert.doesNotMatch(activity, /CustomTabs/);
  assert.doesNotMatch(
    readFileSync(join(source, 'dev/client/web-chat/android/app/build.gradle'), 'utf8'),
    /androidx\.browser:browser/
  );
  for (const path of [
    'src/app/features/room/RoomViewHeader.tsx',
    'src/oysterun/useOysterunInlineLinkHandlers.ts',
    'src/oysterun/surfaces/mail/MailSurface.tsx',
    'src/oysterun/OysterunShortcutController.tsx',
    'src/oysterun/surfaces/standalone/WebsiteSurface.tsx',
  ]) {
    const text = readFileSync(join(source, 'dev/client/web-chat', path), 'utf8');
    assert.doesNotMatch(text, /isOysterunCapacitorIOSRuntime/, path);
    assert.match(text, /isOysterunNativeApp/, path);
  }
});

test('item 11: downloads are saved to the phone Downloads folder in chunks with a visible confirmation', () => {
  const plugin = androidSource('OysterunDownloadsPlugin.java');
  assert.match(plugin, /MediaStore\.Downloads\.EXTERNAL_CONTENT_URI/);
  assert.match(plugin, /Toast\.makeText\(getContext\(\), "Saved to Downloads: " \+ saved/);
  assert.match(plugin, /MAXIMUM_FILE_BYTES = 50L \* 1024 \* 1024/);
  assert.match(
    androidSource('MainActivity.java'),
    /registerPlugin\(OysterunDownloadsPlugin\.class\)/
  );
});

test('item 12: Android OysterunKeyboard keeps the iOS interface and reads the physical keyboard at fixed moments', () => {
  const plugin = androidSource('OysterunKeyboardPlugin.java');
  assert.match(plugin, /@CapacitorPlugin\(name = "OysterunKeyboard"\)/);
  assert.match(plugin, /public void status\(PluginCall call\)/);
  assert.match(plugin, /public void allowProgrammaticKeyboard\(PluginCall call\)/);
  assert.match(plugin, /notifyListeners\("hardwareKeyboardChanged", data\)/);
  assert.match(
    plugin,
    /config\.keyboard != Configuration\.KEYBOARD_NOKEYS && config\.hardKeyboardHidden == Configuration\.HARDKEYBOARDHIDDEN_NO/
  );
  assert.match(plugin, /SOFTWARE_KEYBOARD_MIN_DP = 120/);
  for (const hook of [
    'handleOnConfigurationChanged',
    'onInputDeviceAdded',
    'onInputDeviceRemoved',
    'handleOnResume',
  ]) {
    assert.ok(plugin.includes(hook), hook);
  }
  assert.match(
    androidSource('MainActivity.java'),
    /registerPlugin\(OysterunKeyboardPlugin\.class\)/
  );
  const policy = readFileSync(
    join(source, 'dev/client/web-chat/src/oysterun/OysterunComposerInputPolicy.ts'),
    'utf8'
  );
  assert.match(policy, /if \(isOysterunNativeApp\(\)\) return !hardwareKeyboard;/);
});

test('item 13: a Host page that cannot load returns the Android App to its start screen (iOS P512 rule)', () => {
  const activity = androidSource('MainActivity.java');
  assert.match(
    activity,
    /request\.isForMainFrame\(\) && isHostAppPage\(request\.getUrl\(\)\) && response\.getStatusCode\(\) >= 400/
  );
  assert.match(activity, /onReceivedError\([\s\S]{0,300}isHostAppPage\(request\.getUrl\(\)\)/);
  assert.match(activity, /meta\[name=\\"oysterun-route-state\\"\]/);
  assert.match(activity, /loadUrl\(startScreenOrigin \+ "\/index\.html\?host_unavailable=1"\)/);
  assert.match(activity, /path\.equals\("\/app"\) \|\| path\.startsWith\("\/app\/"\)/);
});

test('D1b: the start screen in a frame does nothing: the saved Host list stays, nothing is prefilled', async () => {
  const saved = [{ direct_host_url: GOOD, display_name: 'p598a1' }];
  const query = `?host_url_changed=1&old_origin=${encodeURIComponent(
    GOOD
  )}&new_origin=${encodeURIComponent('https://h-evilverifier0.tunnel.oysterun.com')}`;
  const s = await startScreen(query, saved, { framed: true });
  assert.deepEqual(JSON.parse(s.saved()), saved, 'the real Host is neither replaced nor renamed');
  assert.equal(
    s.w.document.getElementById('host-url'),
    null,
    'the framed page shows no sign-in form'
  );
  s.d.window.close();
  // P620: the same URL as the top page changes nothing either.
  const top = await startScreen(query, saved);
  assert.equal(top.host(), GOOD);
  assert.deepEqual(JSON.parse(top.saved()), saved);
  top.d.window.close();
});

test('D1b native: frames and files of the start screen are refused unless the start screen is the main page', () => {
  const activity = readFileSync(
    join(
      source,
      'dev/client/web-chat/android/app/src/main/java/com/oysterun/app/MainActivity.java'
    ),
    'utf8'
  );
  assert.match(
    activity,
    /if \(!request\.isForMainFrame\(\) && !startScreenOrigin\.equals\(loadingOrigin\)\) \{[\s\S]{0,250}return forbidden\(\);/
  );
  // The guard decides from the real main page, not from an error page's URL.
  assert.match(
    activity,
    /if \(url != null && !url\.equals\(refusedMainUrl\)\) \{\s*shownOrigin = originOrEmpty\(url\);\s*loadingOrigin = shownOrigin;/
  );
  // Verifier N1: who navigates is the committed page, never a navigation it started and has not committed; only the
  // document request (loadingOrigin) tracks pending loads.
  assert.match(activity, /String from = shownOrigin;/);
  assert.match(
    activity,
    /if \(request\.isForMainFrame\(\) && "GET"\.equals\(request\.getMethod\(\)\)\) \{\s*loadingOrigin = originOrEmpty\(request\.getUrl\(\)\.toString\(\)\);\s*\}/
  );
  assert.doesNotMatch(activity, /shownOrigin = originOrEmpty\(request\./);
  assert.doesNotMatch(activity, /mainOrigin/);
  // Verifier G1: Capacitor loads the start screen before the guard is installed, so both start as the start screen.
  assert.match(
    activity,
    /StartScreenGuard\(Bridge bridge\) \{\s*super\(bridge\);\s*shownOrigin = startScreenOrigin;\s*loadingOrigin = startScreenOrigin;\s*\}/
  );
  assert.ok(
    activity.indexOf('startScreenOrigin = normalizeOrigin(bridge.getLocalUrl());') <
      activity.indexOf('startScreenGuard = new StartScreenGuard(bridge);'),
    'startScreenOrigin must be set before the guard is created'
  );
  assert.doesNotMatch(activity, /originOrEmpty\(view\.getUrl\(\)\)/);
  const bootstrap = readFileSync(
    join(source, 'dev/client/web-chat/capacitor-bootstrap/index.html'),
    'utf8'
  );
  assert.match(
    bootstrap,
    /\(function oysterunCapacitorBootstrap\(\) \{\s*\/\/[^\n]*\n[^\n]*\n\s*if \(window\.top !== window\.self\) \{/
  );
});

test('item 10: a Gboard 229 key is sent once (by xterm.js), and the keyboard layout keeps the status-bar padding', () => {
  const surface = readFileSync(join(source, 'dev/client/web-chat/src/oysterun/surfaces/terminal/TerminalSurface.tsx'), 'utf8');
  const css = readFileSync(join(source, 'dev/client/web-chat/src/oysterun/surfaces/terminal/TerminalSurface.css'), 'utf8');
  // Pixel HP 2026-11-21: Gboard sends keyCode 229 + insertText without composition; xterm.js reads the field change
  // after the input event, so onInput must not send it again ("echo" arrived as "eecchhoo").
  assert.match(surface, /const onTypingKey = \(event: KeyboardEvent\) => \{\s*xtermReadsField = event\.keyCode === 229 && !composing;/);
  assert.match(surface, /const readByXterm = xtermReadsField;\s*xtermReadsField = false;\s*if \(readByXterm\) return;\s*const missing = recovery\.missing/);
  assert.match(surface, /if \(isOysterunAndroidApp\(\)\) classes\.push\('terminal-android-app'\);/);
  assert.match(
    css,
    /\.terminal-android-app\.terminal-keyboard-open \.utility-content \{\s*padding-top: calc\(4px \+ var\(--safe-area-top, 0px\)\);/
  );
});

test('P634: while the keyboard is open the WebView is not told that a keyboard menu took the window focus', () => {
  const view = androidSource('OysterunWebView.java');
  const layout = readFileSync(
    join(source, 'dev/client/web-chat/android/app/src/main/res/layout/capacitor_bridge_layout_main.xml'),
    'utf8'
  );
  // Capacitor inflates this layout by name; the App's copy swaps in OysterunWebView with the same id.
  assert.match(layout, /<com\.oysterun\.app\.OysterunWebView\s+android:id="@\+id\/webview"/);
  assert.doesNotMatch(layout, /com\.getcapacitor\.CapacitorWebView/);
  assert.match(view, /public class OysterunWebView extends CapacitorWebView/);
  // Focus lost while the keyboard is open: not passed on (the WebView would hide the keyboard itself).
  assert.match(
    view,
    /if \(!hasWindowFocus\) \{\s*WindowInsetsCompat insets = ViewCompat\.getRootWindowInsets\(this\);\s*if \(insets != null && insets\.isVisible\(WindowInsetsCompat\.Type\.ime\(\)\)\) \{\s*windowFocusLossHidden = true;[\s\S]{0,160}return;/
  );
  // The matching regain is not passed on either; every other change is.
  assert.match(view, /\} else if \(windowFocusLossHidden\) \{[\s\S]{0,120}windowFocusLossHidden = false;\s*return;\s*\}\s*super\.onWindowFocusChanged\(hasWindowFocus\);/);
  // Leaving the screen passes the withheld loss on, so the page still gets its window blur then.
  assert.match(
    view,
    /public void passWithheldWindowFocusLoss\(\) \{\s*if \(!windowFocusLossHidden\) return;\s*windowFocusLossHidden = false;\s*super\.onWindowFocusChanged\(false\);/
  );
  const activity = androidSource('MainActivity.java');
  assert.match(
    activity,
    /public void onPause\(\) \{\s*super\.onPause\(\);[\s\S]{0,400}\(\(OysterunWebView\) bridge\.getWebView\(\)\)\.passWithheldWindowFocusLoss\(\);/
  );
  // The earlier re-show workaround is gone. P635: MainActivity.onWindowFocusChanged only tells the page its window focus.
  assert.doesNotMatch(activity, /showSoftInput/);
  const focusHandler = activity.match(/public void onWindowFocusChanged\(boolean hasFocus\) \{[\s\S]*?\n    \}\n/);
  assert.ok(focusHandler, 'P635 window focus handler');
  assert.doesNotMatch(focusHandler[0], /Keyboard|ime|InputMethod|requestFocus/);
});

test('P620: the start screen names the Host to the App on iOS too (allowAppHostOrigin is not Android-only)', () => {
  const page = readFileSync(join(source, 'dev/client/web-chat/capacitor-bootstrap/index.html'), 'utf8');
  const start = page.indexOf('async function allowAppHostOrigin(origin');
  const body = page.slice(start, page.indexOf('\n        }\n', start));
  assert.ok(start > 0);
  assert.doesNotMatch(body, /getPlatform/);
  assert.match(body, /OysterunAppHosts/);
});

test('P620 F2: a main-frame form POST to an outside site ends with No Content, the App page stays', () => {
  const activity = androidSource('MainActivity.java');
  assert.match(
    activity,
    /request\.isForMainFrame\(\) &&\s*!"GET"\.equals\(request\.getMethod\(\)\) &&\s*!startScreenOrigin\.equals\(requestOrigin\) &&\s*!connectedHostOrigins\.contains\(requestOrigin\)\s*\) \{[\s\S]{0,200}new WebResourceResponse\("text\/plain", "utf-8", 204, "No Content"/
  );
});

test('P631 F3: every new window is destroyed, also when it never navigates', () => {
  const activity = androidSource('MainActivity.java');
  const start = activity.indexOf('public boolean onCreateWindow(');
  const body = activity.slice(start, activity.indexOf('resultMsg.sendToTarget();', start));
  assert.match(body, /view\.post\(destroy\);/, 'after the first navigation');
  assert.match(body, /view\.postDelayed\(destroy, NEW_WINDOW_LIMIT_MS\);/, 'when no navigation comes');
  assert.doesNotMatch(body, /popup\.post\(/, 'a detached view never runs its own posts');
  assert.match(body, /if \(gone\[0\]\) return;\s*gone\[0\] = true;\s*window\.destroy\(\);/);
});
