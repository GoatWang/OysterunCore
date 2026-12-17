// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const client = join(root, 'dev/client/web-chat');
const source = readFileSync(join(client, 'src/oysterun/surfaces/usage/UsageSurface.tsx'), 'utf8');
const styles = readFileSync(join(root, 'dev/client/web/src/styles.css'), 'utf8');

test('P427 Usage UI exposes model chart, detail, expansion, and narrow-date contracts', () => {
  assert.match(source, /Tokens per \$\{data\.interval\} by model/);
  assert.match(source, /width < 340 \? 4 : 7/);
  assert.match(source, /segments\.map\(\(segment\) =>/);
  assert.doesNotMatch(source, /const byColor = new Map/);
  assert.doesNotMatch(source, /onMouseEnter=\{\(\) => onBar\(bucket\)\}/);
  assert.doesNotMatch(source, /onFocus=\{\(\) => onBar\(bucket\)\}/);
  assert.match(source, /aria-expanded=\{expanded\}/);
  assert.match(source, /Unknown model/);
  assert.match(source, /other \{other\.length === 1 \? 'model' : 'models'\}/);
  assert.match(styles, /\.usage-models\{/);
  assert.match(styles, /\.usage-model-track\{/);
  assert.match(styles, /\.usage-model>div:first-child>strong\{[^}]*white-space:nowrap/);
  assert.match(styles, /@media\(min-width:800px\) and \(max-width:899px\)\{\.usage-model-categories\{grid-template-columns:1fr\}\}/);
  assert.doesNotMatch(styles, /\.usage-track\{[^}]*height:3px/);
});

test('P427 Usage React source has no TypeScript syntax diagnostics', async () => {
  const imported = await import(join(client, 'node_modules/typescript/lib/typescript.js'));
  const ts = imported.default || imported;
  const result = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    fileName: 'UsageSurface.tsx',
    reportDiagnostics: true,
  });
  const diagnostics = result.diagnostics || [];
  assert.deepEqual(diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')), []);
});

test('P427 Usage React source builds in the shipped web client', () => {
  execFileSync(process.execPath, [join(client, 'node_modules/vite/bin/vite.js'), 'build'], {
    cwd: client,
    stdio: 'inherit',
    timeout: 180_000,
  });
});
