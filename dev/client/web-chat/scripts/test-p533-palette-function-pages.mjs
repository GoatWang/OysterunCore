// P533: every OYSTERUN function tile has one palette entry on every page,
// while the Session's Explorer stays distinct and Chat-only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../src/oysterun');
const paletteSource = fs.readFileSync(path.join(src, 'shortcutPalette.ts'), 'utf8');
const controllerSource = fs.readFileSync(path.join(src, 'OysterunShortcutController.tsx'), 'utf8');
const output = ts.transpileModule(paletteSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText;
const module = { exports: {} };
vm.runInNewContext(output, {
  module,
  exports: module.exports,
  require(id) {
    if (id.includes('provider-avatar')) return { getProviderAvatar: () => ({}) };
    if (id.includes('session-tag-groups')) return { groupRunningSessionsByPrimaryTag: () => ({ untagged: [], groups: [] }) };
    throw new Error(`unexpected dependency ${id}`);
  },
});
const palette = module.exports;
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Chat and function pages share one entry for every OYSTERUN tile', () => {
  assert.deepEqual(
    plain(palette.OYSTERUN_FUNCTION_PALETTE_COMMANDS.map(({ id, label }) => [id, label])),
    [
      ['open-new-session', 'Open New Session'],
      ['open-explorer', 'Open Explorer'],
      ['open-full-text-search', 'Open Full Text Search'],
      ['open-scheduler', 'Open Scheduler'],
      ['open-mail', 'Open Mail'],
      ['open-web', 'Open Web'],
      ['open-host-preferences', 'Open Host Preferences'],
      ['open-terminal', 'Open Terminal'],
      ['open-token-usage', 'Open Usage'],
    ]
  );
  const chat = [...palette.OYSTERUN_FUNCTION_PALETTE_COMMANDS, { id: 'in-chat-explorer', label: 'Open In-Chat Explorer' }];
  const functionPage = palette.filterShortcutCommandsForFunctionPage(chat, { hasSession: true });
  assert.equal(chat.filter((command) => command.label === 'Open Explorer').length, 1);
  assert.equal(chat.some((command) => command.label === 'Open In-Chat Explorer'), true);
  assert.equal(functionPage.some((command) => command.id === 'in-chat-explorer'), false);
  assert.deepEqual(plain(functionPage.map((command) => command.id)), plain(palette.OYSTERUN_FUNCTION_PALETTE_COMMANDS.map((command) => command.id)));
});

test('Chat keeps the nine tile commands together before Session commands', () => {
  const chatOrder = [
    ...palette.OYSTERUN_FUNCTION_PALETTE_COMMANDS.map((command) => command.id),
    'in-chat-explorer',
    'jump-latest',
    'focus-messages',
  ];
  assert.deepEqual(plain(chatOrder), [
    'open-new-session',
    'open-explorer',
    'open-full-text-search',
    'open-scheduler',
    'open-mail',
    'open-web',
    'open-host-preferences',
    'open-terminal',
    'open-token-usage',
    'in-chat-explorer',
    'jump-latest',
    'focus-messages',
  ]);
  assert.match(
    controllerSource,
    /list\.splice\(\s*OYSTERUN_FUNCTION_PALETTE_COMMANDS\.length \+ 1,\s*0,\s*\{ id: 'jump-latest'/
  );
});

test('the two Explorer entries and every tile command open their distinct page', () => {
  assert.match(controllerSource, /command\.id === 'open-explorer'[\s\S]*navigate\('\/app\/explorer'\)/);
  assert.match(controllerSource, /command\.id === 'in-chat-explorer'[\s\S]*const surface = command\.id === 'in-chat-explorer' \? 'explorer'/);
  assert.match(controllerSource, /command\.id === 'open-new-session'[\s\S]*navigate\('\/app\/session-setup'\)/);
  assert.match(controllerSource, /command\.id === 'open-full-text-search'[\s\S]*buildOysterunMessageSearchPath\(\{ scope: 'all'/);
  for (const path of ['/app/scheduler', '/app/mail', '/app/web', '/app/settings', '/app/terminal', '/app/usage']) {
    assert.match(controllerSource, new RegExp(path.replaceAll('/', '\\/')));
  }
  assert.doesNotMatch(controllerSource, /label: 'Search All Sessions'|label: 'Start Session…'/);
});

