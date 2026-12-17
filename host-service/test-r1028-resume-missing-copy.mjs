// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ROUND_20261028 (Owner, case 13 recheck, decision B): a Codex Session stopped before its first
// message has no provider conversation to resume. Wherever Resume is unavailable for that reason
// (the sidebar Stopped row menu, the stopped Session's read-only Chat bar, the folder Session page)
// the user reads one plain explanation instead of the raw "Provider resume metadata unavailable";
// Resume stays disabled. Not HP evidence.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webChatRoot = path.join(repoRoot, 'dev/client/web-chat');
const webChatRequire = createRequire(path.join(webChatRoot, 'package.json'));
const { build } = await import(pathToFileURL(webChatRequire.resolve('esbuild')).href);
const EXPECTED = 'No conversation to resume: this Session was stopped before its first message.';

const bundled = await build({
  stdin: {
    contents: "export { resumeUnavailableReason } from './src/oysterun/surfaces/sessions/SessionsSurface';",
    resolveDir: webChatRoot,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react-dom/*', 'react/jsx-runtime'],
  loader: { '.png': 'dataurl', '.svg': 'dataurl' },
  logLevel: 'error',
  plugins: [
    {
      name: 'r1028-css',
      setup(builder) {
        builder.onResolve({ filter: /\.css(\?raw)?$/ }, (args) => ({ path: args.path, namespace: 'r1028-empty' }));
        builder.onLoad({ filter: /.*/, namespace: 'r1028-empty' }, () => ({ contents: 'export default ""', loader: 'js' }));
      },
    },
  ],
});
// Written next to the web client so its dependencies resolve (generated, untracked).
const bundleFile = path.join(webChatRoot, '.r1028-resume-missing-copy.cjs');
writeFileSync(bundleFile, bundled.outputFiles[0].text);
// The client modules read window, location and navigator and open the Host feed when they load.
const { JSDOM } = webChatRequire('jsdom');
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
// Nothing reaches a Host.
dom.window.fetch = async () => { throw new Error('no network in this test'); };
dom.window.WebSocket = class { addEventListener() {} removeEventListener() {} close() {} send() {} };
Object.assign(globalThis, { window: dom.window, document: dom.window.document, location: dom.window.location, WebSocket: dom.window.WebSocket });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
const { resumeUnavailableReason } = webChatRequire(bundleFile);

test('a Session stopped before its first message explains that there is nothing to resume', () => {
  assert.equal(resumeUnavailableReason({ resume_unavailable_reason: 'provider_resume_metadata_missing' }), EXPECTED);
});

test('the other Resume-unavailable reasons keep their wording', () => {
  assert.equal(resumeUnavailableReason({ resume_unavailable_reason: 'agent_folder_missing' }), 'Saved AgentFolder no longer exists (agent_folder_missing)');
  assert.equal(resumeUnavailableReason({ resume_unavailable_reason: 'matrix_timeline_missing' }), 'Matrix transcript unavailable');
  assert.equal(resumeUnavailableReason({ resume_unavailable_reason: 'provider_unavailable' }), 'Provider unavailable');
  assert.equal(resumeUnavailableReason({ resume_unavailable_reason: 'something_else' }), 'Resume unavailable');
});

test('every place that shows why Resume is unavailable takes this one wording, and Resume stays disabled', () => {
  const read = (file) => readFileSync(path.join(webChatRoot, 'src/oysterun', file), 'utf8');
  // P421: the sidebar's Stopped row menu replaces the Sessions page History menu.
  const sessions = read('OysterunSessionSwitcher.tsx');
  assert.match(sessions, /\{unavailable \? resumeUnavailableReason\(row\) : action\.label\}/, 'sidebar Stopped row menu');
  assert.match(sessions, /const unavailable = action\.id === 'resume' && !row\.resume_supported;/, 'Stopped row menu Resume stays disabled');
  const bar = read('OysterunReadOnlyChatBar.tsx');
  assert.match(bar, /resumeUnavailableReason\(\{/, 'read-only Chat bar');
  const folder = read('surfaces/sessions/FolderSessionsSurface.tsx');
  assert.match(folder, /resumeUnavailableReason\(\{/, 'folder Session page');
  assert.match(folder, /disabled=\{!row\.resume_supported\}/, 'folder page Resume stays disabled');
  for (const [name, source] of Object.entries({ sessions, bar, folder })) {
    assert.doesNotMatch(source, /Provider resume metadata unavailable/, `${name} has no other copy of the old wording`);
  }
});
