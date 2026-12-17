// P303 (Owner decision A, 2026-10-17): a successfully sent message clears the two informational
// voice insertion-position recovery notices; a failed send keeps them; other notices are unchanged.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/app/features/room/RoomInput.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('RoomInput.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations = new Map();
const visit = (node) => {
  if (ts.isVariableDeclaration(node) && node.initializer && ts.isArrowFunction(node.initializer))
    declarations.set(node.name.getText(ast), node.initializer);
  ts.forEachChild(node, visit);
};
visit(ast);
const compile = (name) => {
  const node = declarations.get(name);
  assert.ok(node, `missing ${name}`);
  return ts.transpileModule(`(${node.getText(ast)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
    .outputText.replace(/;\s*$/, '');
};

const TRANSCRIPT = 'Voice text added to your draft.';
// P809 / P821: cursor recovery (#6) is silent; transcript recovery (#7) uses plain English via publishVoiceInputNotice.
assert.ok(
  source.includes(`setVoiceInputNotice('${TRANSCRIPT}')`) ||
    source.includes(`publishVoiceInputNotice('${TRANSCRIPT}', true)`)
);

function run(name, { voiceInputCorrelation, notice }) {
  const calls = { notices: [], cleared: 0 };
  let current = notice;
  const context = vm.createContext({
    optimisticClientRequestId: null,
    voiceInputCorrelation,
    roomId: '!room:oysterun.local',
    notifyOysterunRouteCOptimisticProviderResponding() {},
    console: { error() {} },
    setVoiceInputNotice(next) {
      current = typeof next === 'function' ? next(current) : next;
      calls.notices.push(current);
    },
    clearMsgDraft() { calls.cleared += 1; },
  });
  vm.runInContext(compile(name), context)({ event_id: '$sent' });
  return { notice: current, calls };
}

for (const voiceInputCorrelation of [true, false]) {
  for (const notice of [TRANSCRIPT]) {
    const sent = run('handleMessageSendAccepted', { voiceInputCorrelation, notice });
    assert.equal(sent.notice, undefined, `successful send clears "${notice}" (voice=${voiceInputCorrelation})`);
    assert.equal(sent.calls.cleared, 1, 'draft cleared as before');
    const failed = run('handleMessageSendFailed', { voiceInputCorrelation, notice });
    assert.equal(failed.notice, notice, `failed send keeps "${notice}" (voice=${voiceInputCorrelation})`);
  }
}

// Other notices keep their current rules.
const others = [
  'Composer text could not be safely saved.',
  'Voice Input key is not configured.',
  'Recording limit reached.',
  'Retry or Remove this recording.',
  'Storage is almost full.',
];
for (const voiceInputCorrelation of [true, false])
  for (const notice of others)
    assert.equal(run('handleMessageSendAccepted', { voiceInputCorrelation, notice }).notice, notice, notice);
// "Failed to send message." is still cleared only by a successful voice send.
assert.equal(run('handleMessageSendAccepted', { voiceInputCorrelation: { id: 'v' }, notice: 'Failed to send message.' }).notice, undefined);
assert.equal(run('handleMessageSendAccepted', { voiceInputCorrelation: undefined, notice: 'Failed to send message.' }).notice,
  'Failed to send message.');
// No notice stays no notice.
assert.equal(run('handleMessageSendAccepted', { voiceInputCorrelation: undefined, notice: undefined }).notice, undefined);

console.log('P303 voice notice clear: ok');
