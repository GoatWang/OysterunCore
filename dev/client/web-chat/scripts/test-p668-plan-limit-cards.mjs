// P668: the Plan limit tab reads each provider card on its own (shown when its answer arrives) and names the cause
// of a failed read from the Host's short error code.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/oysterun/surfaces/usage/UsageSurface.tsx', import.meta.url), 'utf8');
const loadPart = source.slice(
  source.indexOf('const readPlanLimits = async ():'),
  source.indexOf("tab === 'limit' ? readPlanLimits() : hostApi('GET', path)")
);
// P766 (c14cc2d99) / P825 H24 (Owner Q6 = A): reads each card through ask(provider, wait); a refreshing card is read once more with wait=1, and request failures preserve other cards without faking provider_query_failed.
assert.match(loadPart, /const ask = \(provider: string, wait: boolean\) =>\s*hostApi\('GET', `\/usage\/plan-limits\?provider=\$\{encodeURIComponent\(provider\)\}\$\{wait \? '&wait=1' : ''\}`\)/);
assert.match(loadPart, /PROVIDERS\.map\(\(provider\) =>\s*ask\(provider\.id, false\)/, 'one request per provider card');
assert.match(loadPart, /\.catch\(\(reason\) => recordRequestFailure\(provider\.id, reason\)\)/, 'one card failing does not fail the others');
assert.match(loadPart, /if \(id === generation\.current\) \{\s*setPlan\(\(current: Json \| null\) => \(\{/, 'each card is shown when it arrives');
assert.match(source, /tab === 'limit' \? readPlanLimits\(\) : hostApi\('GET', path\)/);

// The reason text from the code.
const ast = ts.createSourceFile('u.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const decl = (name) => ast.statements.find((s) => ts.isVariableStatement(s) && s.declarationList.declarations[0].name.getText(ast) === name).getText(ast);
const ctx = {};
vm.runInNewContext(ts.transpileModule(`${decl('REASONS')}\n${decl('FAILURE_CODES')}\n${decl('failureText')}\nglobalThis.failureText = failureText;`, {}).outputText, ctx);
const text = (reason, error_code) => ctx.failureText({ reason, error_code });
assert.match(text('provider_query_failed', 'model_discovery_guardian_startup_timeout'), /did not start in time/);
assert.match(text('provider_query_failed', 'provider_exited'), /stopped before it answered/);
assert.match(text('provider_query_failed', 'spawn_ENOENT'), /could not be started/);
assert.equal(text('provider_query_failed', 'unknown_error'), 'The provider quota read failed.');
assert.equal(text('provider_query_failed'), 'The provider quota read failed.', 'an old snapshot without a code');
assert.equal(text('authentication_required', 'auth_required'), 'Provider authentication is required.');
assert.equal(text('made_up'), 'Plan usage is unavailable.');
console.log('P668 plan limit cards: ok');
