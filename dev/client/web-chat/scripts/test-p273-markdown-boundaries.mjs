#!/usr/bin/env node

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const requireFromHere = createRequire(import.meta.url);
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function compileModule(sourcePath, dependencies = {}) {
  const source = readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
    fileName: sourcePath,
  });
  const loaded = { exports: {} };
  vm.runInNewContext(compiled.outputText, {
    console,
    exports: loaded.exports,
    module: loaded,
    require: (id) => {
      if (id === 'sanitize-html') return requireFromHere(id);
      if (Object.prototype.hasOwnProperty.call(dependencies, id)) return dependencies[id];
      throw new Error(`Unexpected P273 Markdown dependency: ${id}`);
    },
  });
  return loaded.exports;
}

const markdownRoot = resolve(webRoot, 'src/app/plugins/markdown');
const internal = compileModule(resolve(markdownRoot, 'internal/utils.ts'));
const inlineRules = compileModule(resolve(markdownRoot, 'inline/rules.ts'));
const inlineRunner = compileModule(resolve(markdownRoot, 'inline/runner.ts'), {
  '../internal': internal,
});
const { parseInlineMD } = compileModule(resolve(markdownRoot, 'inline/parser.ts'), {
  './rules': inlineRules,
  './runner': inlineRunner,
});
const { sanitizeCustomHtml, sanitizeText } = compileModule(
  resolve(webRoot, 'src/app/utils/sanitize.ts')
);

const renderMarkdownLine = (markdown) => sanitizeCustomHtml(parseInlineMD(sanitizeText(markdown)));

test('authenticated asset image and link survive the shared Markdown pipeline', () => {
  assert.equal(
    renderMarkdownLine('![auth](/dev/fs/session/file.png)'),
    '<img alt="auth" src="/dev/fs/session/file.png" />'
  );
  assert.equal(
    renderMarkdownLine('[auth](/dev/fs/session/file.txt)'),
    '<a data-md href="/dev/fs/session/file.txt" rel="noreferrer noopener" target="_blank">auth</a>'
  );
});

test('the retired /dev/fs-auth/ route is no longer a Markdown target', () => {
  assert.equal(renderMarkdownLine('![auth](/dev/fs-auth/session/file.png)'), '![auth](/dev/fs-auth/session/file.png)');
  assert.equal(renderMarkdownLine('[auth](/dev/fs-auth/session/file.txt)'), '[auth](/dev/fs-auth/session/file.txt)');
});

test('the message Markdown gate sends the same targets to the parser', () => {
  const source = readFileSync(resolve(webRoot, 'src/app/components/message/RenderBody.tsx'), 'utf8');
  const gate = vm.runInNewContext(source.match(/const INLINE_MARKDOWN_REG =\s*(\/.*\/);/)[1]);
  assert.equal(gate.test('![auth](/dev/fs/session/file.png)'), true);
  assert.equal(gate.test('[auth](/dev/fs/session/file.txt)'), true);
  assert.equal(gate.test('![auth](/dev/fs-auth/session/file.png)'), false);
});

test('ordinary HTTPS images retain the existing external-image link guard', () => {
  assert.equal(
    renderMarkdownLine('![remote](https://example.com/x.png)'),
    '<a href="https://example.com/x.png" rel="noreferrer noopener" target="_blank">remote</a>'
  );
});

test('ordinary formatted mxc images retain their existing image behavior', () => {
  assert.equal(
    sanitizeCustomHtml('<img alt="mxc" src="mxc://server/id">'),
    '<img alt="mxc" src="mxc://server/id" />'
  );
  assert.equal(renderMarkdownLine('![mxc](mxc://server/id)'), '![mxc](mxc://server/id)');
});

test('quotes and angle characters remain escaped through parse and sanitize', () => {
  assert.equal(
    renderMarkdownLine('![quote " and <angle>](/dev/fs/session/a%22b%3Cc.png)'),
    '<img alt="quote &quot; and &lt;angle&gt;" src="/dev/fs/session/a%22b%3Cc.png" />'
  );
});

test('disallowed image schemes never produce an executable target', () => {
  assert.equal(renderMarkdownLine('![bad](javascript:alert(1))'), '![bad](javascript:alert(1))');
  assert.equal(
    sanitizeCustomHtml('<img alt="bad" src="javascript:alert(1)">'),
    '<a rel="noreferrer noopener" target="_blank">bad</a>'
  );
});
