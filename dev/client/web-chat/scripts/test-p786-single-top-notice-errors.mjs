// P786 (Owner 2026-12-08 A): the six P449 leftovers show each error once, as the shared page-top notice
// (OysterunNotice); the pre-P449 in-page red boxes are gone. Items 5 and 6 are also exercised as components in
// test-p273-explorer-component.mjs (standalone Explorer / folder picker, Copy Demo Agent failure).
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const webChat = path.resolve(import.meta.dirname, '..');
const read = (file) => readFileSync(path.join(webChat, 'src/oysterun', file), 'utf8');
// JSX only: drop comments so a removed element named in a comment does not count.
const jsx = (source) => source.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/^\s*\/\/.*$/gm, '');

test('1 and 2: the Website page shows list errors and project ID conflicts only as page-top notices', () => {
  const source = read('surfaces/standalone/WebsiteSurface.tsx');
  assert.match(source, /if \(error\) showOysterunShellNotice\(error, \{ error: true \}\);/);
  assert.match(
    source,
    /showOysterunShellNotice\(registrationIssues, \{\s*error: true,\s*dedupeKey: registrationIssueKey,\s*suppressAfterDismiss: true,\s*\}\)/
  );
  assert.match(source, /resolveOysterunShellNotice\(previous\)/, 'a changed conflict clears the old key');
  const page = jsx(source.slice(source.indexOf('  return (\n    <main')));
  assert.doesNotMatch(page, /css\.Error\b/);
  assert.doesNotMatch(page, /role="alert"/);
  assert.doesNotMatch(page, /\{registrationIssues\}|\{error\}/, 'neither message is rendered in the page');
  assert.match(page, /!loading && !error && rows\.length === 0/, 'the empty state still waits for a successful load');
});

test('3: the Browser page shows other errors only as the page-top notice and keeps the unavailable panel', () => {
  const source = read('surfaces/standalone/BrowserSurface.tsx');
  assert.match(source, /if \(error && !unavailable\) showOysterunShellNotice\(error, \{ error: true \}\);/);
  const page = jsx(source.slice(source.indexOf('  return (\n    <main')));
  assert.doesNotMatch(page, /error-box/);
  assert.doesNotMatch(page, /role="alert"/);
  assert.match(page, /\{unavailable && <div className="empty-state"><div><strong>Website unavailable<\/strong>/, 'C14 panel kept');
});

test('4: file preview read and editor-open failures are only the page-top notice; the body stays blank', () => {
  const source = read('preview/PreviewSurface.tsx');
  assert.match(source, /if \(error\) showOysterunShellNotice\(error, \{ error: true \}\);/);
  assert.match(source, /setError\(errorMessage\(cause, 'Preview could not be loaded'\)\)/);
  assert.match(source, /setError\(errorMessage\(cause, 'Could not open editor'\)\)/);
  const body = jsx(source.slice(source.indexOf('<div className={css.Body} ref={bodyRef}>')));
  assert.doesNotMatch(body, /css\.ErrorStatus/);
  assert.doesNotMatch(body, /\{error\}/, 'the error text is not rendered in the body');
  assert.match(body, /\{file && !loading && !error && \(/, 'no file content is shown after a failure');
});

test('5: standalone Explorer and the folder picker have no banner or full-page error; banner CSS is gone', () => {
  const source = read('surfaces/explorer/StandaloneBrowseSurfaces.tsx');
  assert.match(source, /if \(state\.error\) showOysterunShellNotice\(state\.error, \{ error: true \}\);/);
  assert.doesNotMatch(jsx(source), /oysterun-explorer-banner/);
  assert.doesNotMatch(jsx(source), /data-error=\{/, 'the route state is never the error state');
  assert.equal(jsx(source).match(/\) : roots\.error \? null : \(/g)?.length, 2, 'both surfaces leave the content blank');
  assert.doesNotMatch(read('surfaces/explorer/ExplorerSurface.css'), /oysterun-explorer-banner/);
});

test('6: Copy Demo Agent failure is only the page-top notice; the in-dialog field check stays', () => {
  const source = read('explorer/ExplorerView.tsx');
  const copy = source.slice(source.indexOf('const copyDemoAgent = useCallback'), source.indexOf('}, [adapter', source.indexOf('const copyDemoAgent = useCallback')));
  assert.match(copy, /showOysterunShellNotice\(messageFromError\(nextError\), \{ error: true \}\);/);
  assert.doesNotMatch(copy, /setCreateError\(message\)|notify\?\.\(message, true\)/);
  assert.doesNotMatch(copy, /setCreateOpen\(false\);\s*\}\s*catch/, 'the dialog is closed only on success');
  assert.match(source, /setCreateError\('Folder name required'\)/);
  assert.match(source, /\{createError \? <div className="error-box">\{createError\}<\/div> : null\}/);
});

test('2: × on the project ID conflict suppresses the same conflict; a changed conflict shows again', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window ??= globalThis;
  window.addEventListener ??= () => undefined;
  window.removeEventListener ??= () => undefined;
  const built = await esbuild.build({
    stdin: {
      contents: "export { OysterunShellNoticeRegion, showOysterunShellNotice, resolveOysterunShellNotice } from './src/oysterun/OysterunShellNotice.tsx';",
      resolveDir: webChat,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    plugins: [{
      name: 'p786-css',
      setup(builder) {
        builder.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: 'p786css' }));
        builder.onLoad({ filter: /.*/, namespace: 'p786css' }, () => ({ contents: '', loader: 'js' }));
      },
    }],
  });
  const file = path.join(webChat, `.p786-notice-bundle-${process.pid}.mjs`);
  writeFileSync(file, built.outputFiles[0].text);
  let ui;
  try {
    ui = await import(pathToFileURL(file).href);
  } finally {
    rmSync(file, { force: true });
  }
  const React = (await import('react')).default;
  const { default: TestRenderer, act } = await import('react-test-renderer');
  const text = (instance) => instance.children.map((child) => (typeof child === 'string' ? child : text(child))).join('');
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(ui.OysterunShellNoticeRegion, { className: 'shell', errorClassName: 'shell-error' }));
  });
  const notices = () => tree.root.findAll((node) => typeof node.props.className === 'string' && node.props.className.split(' ').includes('oysterun-notice'));
  // The exact WebsiteSurface call for one conflict.
  const conflict = 'Project ID demo is used by two folders. Rename one folder to create a unique project ID.';
  const show = (message) => ui.showOysterunShellNotice(message, {
    error: true,
    dedupeKey: `website-project-registration:${message}`,
    suppressAfterDismiss: true,
  });
  await act(async () => show(conflict));
  assert.equal(notices().length, 1);
  await act(async () => show(conflict));
  assert.equal(notices().length, 1, 'the next catalog load does not add a second copy');
  const close = notices()[0].find((node) => node.type === 'button' && node.props['aria-label'] && text(node) !== conflict);
  await act(async () => close.props.onClick());
  assert.equal(notices().length, 0);
  await act(async () => show(conflict));
  assert.equal(notices().length, 0, 'the same conflict stays closed after ×');
  const changed = 'Project ID demo2 is used by two folders. Rename one folder to create a unique project ID.';
  await act(async () => {
    ui.resolveOysterunShellNotice(`website-project-registration:${conflict}`);
    show(changed);
  });
  assert.equal(notices().length, 1);
  assert.match(text(notices()[0]), /demo2/);
  tree.unmount();
});
