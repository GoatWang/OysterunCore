// P621: in the iPhone App the Preview's Download goes to the iOS share sheet ("Save to Files") again, as in P118; a
// hidden blob download link does nothing there. Browsers keep the blob download.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const root = new URL('..', import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), 'utf8');

function load(navigatorStub) {
  const module = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(read('src/oysterun/OysterunSaveFile.ts'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText,
    {
      module,
      exports: module.exports,
      navigator: navigatorStub,
      File,
      Blob,
      require: (id) =>
        id === '@capacitor/core'
          ? { registerPlugin: () => ({}) }
          : id === './device/OysterunDevice'
          ? { isOysterunAndroidApp: () => false }
          : (() => {
              throw new Error(`unexpected import ${id}`);
            })(),
    }
  );
  return module.exports;
}

const sharer = (outcome) => {
  const shared = [];
  return {
    shared,
    navigator: {
      canShare: ({ files }) => files.length === 1,
      share: async ({ files }) => {
        shared.push({ name: files[0].name, type: files[0].type, text: await files[0].text() });
        if (outcome) throw Object.assign(new Error(outcome), { name: outcome });
      },
    },
  };
};

test('the share sheet gets the file with its own name and bytes, including a dot file such as .gitignore', async () => {
  const s = sharer();
  const result = await load(s.navigator).shareOysterunFileInIOSApp(new Blob(['node_modules/\n']), '.gitignore');
  assert.equal(result, 'shared');
  assert.deepEqual(s.shared, [{ name: '.gitignore', type: 'application/octet-stream', text: 'node_modules/\n' }]);
  const p = sharer();
  await load(p.navigator).shareOysterunFileInIOSApp(new Blob(['%PDF'], { type: 'application/pdf' }), 'a.pdf');
  assert.equal(p.shared[0].type, 'application/pdf');
});

test('cancel is not an error; an expired tap asks for one more; other failures are errors; no share -> unsupported', async () => {
  assert.equal(await load(sharer('AbortError').navigator).shareOysterunFileInIOSApp(new Blob(['x']), 'a.txt'), 'cancelled');
  assert.equal(await load(sharer('NotAllowedError').navigator).shareOysterunFileInIOSApp(new Blob(['x']), 'a.txt'), 'needs_tap');
  await assert.rejects(load(sharer('DataError').navigator).shareOysterunFileInIOSApp(new Blob(['x']), 'a.txt'), /DataError/);
  assert.equal(await load({}).shareOysterunFileInIOSApp(new Blob(['x']), 'a.txt'), 'unsupported');
  assert.equal(await load({ share: async () => {}, canShare: () => false }).shareOysterunFileInIOSApp(new Blob(['x']), 'a.txt'), 'unsupported');
});

test('Preview Download: the iPhone App shares, keeps the file for one more tap, and says "Download started." only when shared', () => {
  const source = read('src/oysterun/preview/PreviewSurface.tsx');
  assert.match(source, /const kept = iosShareKeptRef\.current\?\.path === file\.path \? iosShareKeptRef\.current\.blob : null;\s*const blob = kept \?\? \(await request\.download\(file\.path\)\)\.blob;/);
  assert.match(source, /if \(isOysterunIOSApp\(\)\) \{\s*const shared = await shareOysterunFileInIOSApp\(blob, file\.name\);\s*if \(shared === 'shared'\) \{\s*notify\(\{ message: 'Download started\.' \}\);\s*return;\s*\}\s*if \(shared === 'cancelled'\) return;/);
  assert.match(source, /iosShareKeptRef\.current = \{ path: file\.path, blob \};\s*notify\(\{ message: 'The file is ready\. Tap Download again to save it\.' \}\);/);
  assert.match(source, /const saved = await saveOysterunFile\(blob, file\.name\);/, 'browsers and the Android App keep their path');
});

test('Preview Download: the iPhone App on an insecure page (Direct http) explains instead of downloading', () => {
  const source = read('src/oysterun/preview/PreviewSurface.tsx');
  const download = source.slice(source.indexOf('const download = useCallback('));
  const check = download.indexOf('if (isOysterunIOSApp() && !window.isSecureContext) {');
  assert.ok(check > 0, 'the insecure-page check is in Download');
  assert.match(
    download.slice(check),
    /^if \(isOysterunIOSApp\(\) && !window\.isSecureContext\) \{\s*notify\(\{\s*message: 'To download files on iPhone, open Oysterun using its secure \(HTTPS\) address\.',\s*error: true,\s*\}\);\s*return;\s*\}/
  );
  // Before anything is fetched or saved, so nothing downloads and "Download started." is never shown on that path.
  assert.ok(check < download.indexOf('setDownloading(true);'));
  assert.ok(check < download.indexOf('request.download(file.path)'));
  assert.ok(check < download.indexOf("'Download started.'"));
  assert.ok(check < download.indexOf('saveOysterunFile(blob'));
});
