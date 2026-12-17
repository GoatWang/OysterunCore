// P561 (release HP B36): the Codex model list differed between Session Setup and Session Profile. Both pages read the
// Host's provider catalog (GET /providers for Setup, /session/status provider_info for Profile; the Host builds both
// with the same provider serializer), but Profile left out models the catalog marks hidden and Setup offered them.
// The real list code of both pages runs here, taken from the sources: Setup's normalizeProvider + providerModels and
// Profile's getOysterunHostSessionModelSwitch (its Session status read, shared since P682, answered with the same
// provider entry).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const src = new URL('../src/oysterun/', import.meta.url);
const declarations = (file) => {
  const text = readFileSync(new URL(file, src), 'utf8');
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = new Map();
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isArrowFunction(node.initializer))
      found.set(node.name.getText(ast), node.initializer.getText(ast));
    if (ts.isFunctionDeclaration(node) && node.name) found.set(node.name.getText(ast), node.getText(ast));
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return found;
};
const js = (code) => ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

const setup = declarations('surfaces/sessions/SessionSetupSurface.tsx');
const setupModels = vm.runInNewContext(
  `const normalizeProvider = ${js(`(${setup.get('normalizeProvider')})`).replace(/;\s*$/, '')};
   const providerModels = ${js(`(${setup.get('providerModels')})`).replace(/;\s*$/, '')};
   (entry) => providerModels(normalizeProvider(entry)).map((model) => model.id)`
);

const client = declarations('OysterunHostClient.ts');
const profileModels = async (entry) => {
  const getView = vm.runInNewContext(
    `${js(client.get('getOysterunHostSessionModelSwitch').replace(/^export /, ''))}; getOysterunHostSessionModelSwitch`,
    {
      // P682: every client status reader goes through sharedOysterunSessionStatus.
      sharedOysterunSessionStatus: async (sessionId) => {
        assert.equal(sessionId, 's1');
        return { provider: entry.id, model_switch: { state: 'idle' }, provider_info: entry };
      },
    }
  );
  return (await getView('s1')).models.map((model) => model.id);
};

// Provider entries as the Host serializes them (server.mjs serializeProvider): one hidden model each.
const model = (id, hidden = false) => ({
  id,
  label: id,
  hidden,
  is_default: false,
  default_reasoning_effort: 'high',
  reasoning_effort_options: ['low', 'high'],
});
const catalog = [
  { id: 'claude', models: [model('opus'), model('sonnet'), model('claude-legacy', true), model('haiku')] },
  { id: 'codex', models: [model('gpt-6.1-sol'), model('gpt-6.1-terra'), model('gpt-5.5', true), model('gpt-6-luna')] },
  { id: 'xai', models: [model('grok-4.7'), model('grok-4.6', true), model('grok-4.5')] },
  { id: 'agy', models: [model('gemini-3.5-pro'), model('gemini-old', true), model('gemini-3.5-flash')] },
].map((entry) => ({ label: entry.id, model_options: entry.models.map((m) => m.id), ...entry }));

for (const entry of catalog) {
  test(`${entry.id}: Session Setup and Session Profile offer the same models, without the hidden one`, async () => {
    const shown = entry.models.filter((m) => !m.hidden).map((m) => m.id);
    assert.deepEqual(await profileModels(entry), shown, 'Session Profile');
    assert.deepEqual(setupModels(entry), shown, 'Session Setup');
  });
}

test('a catalog without hidden models is offered whole on both pages (unchanged)', async () => {
  const entry = { id: 'codex', label: 'Codex', model_options: [], models: [model('gpt-6.1-sol'), model('gpt-5.5')] };
  assert.deepEqual(setupModels(entry), ['gpt-6.1-sol', 'gpt-5.5']);
  assert.deepEqual(await profileModels(entry), ['gpt-6.1-sol', 'gpt-5.5']);
});
