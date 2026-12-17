import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// P660 (Owner 2026-11-23 "Investigate the problem and create new phase to fix it."): Go To Prompt on a reply whose
// prompt carried an image or file showed "Original prompt unavailable". Every place that decides "this is a message
// the user sent to the Agent" now uses one rule, text or attached files.
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const root = new URL('../', import.meta.url).pathname;
const src = `${root}src/`;
const load = async (entries) => {
  const built = await esbuild.build({
    stdin: { contents: entries, resolveDir: root, loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  });
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
};
const { isOysterunUserPromptContent, resolveSourcePromptTarget, classifyPromptRelation } = await load(
  `export { isOysterunUserPromptContent } from '${src}oysterun/OysterunMessageLifecycleSelectors.ts';
   export { resolveSourcePromptTarget } from '${src}oysterun/OysterunSourcePromptNavigation.ts';
   export { classifyPromptRelation } from '${src}oysterun/OysterunMessageReference.ts';`
);
const { classifyMessageSearchEvent } = await import(new URL('../../../../host-service/message-search-index.mjs', import.meta.url));

let cases = 0;
const check = async (name, fn) => {
  cases += 1;
  await fn();
  console.log(`PASS ${name}`);
};
const ROOM = '!room:oysterun.local';
const PROMPTS = {
  text: { msgtype: 'm.text', body: 'hello' },
  image_with_caption: { msgtype: 'm.image', body: 'If default e.g. vLLM ...', url: 'mxc://oysterun.local/a' },
  image_only: { msgtype: 'm.image', body: 'test-image.png', url: 'mxc://oysterun.local/b' },
  file: { msgtype: 'm.file', body: 'notes.txt', url: 'mxc://oysterun.local/c' },
  video: { msgtype: 'm.video', body: 'clip.mov', url: 'mxc://oysterun.local/d' },
  audio: { msgtype: 'm.audio', body: 'memo.m4a', url: 'mxc://oysterun.local/e' },
  multi_file: { msgtype: 'org.oysterun.multi_media', body: 'two files' },
};
const event = (id, content) => ({
  getId: () => id,
  getRoomId: () => ROOM,
  getContent: () => content,
  isRedacted: () => false,
});

await check('every prompt type the Host delivers to the provider is a user prompt', () => {
  Object.entries(PROMPTS).forEach(([name, content]) => assert.equal(isOysterunUserPromptContent(content), true, name));
  assert.equal(isOysterunUserPromptContent({ msgtype: 'm.notice', body: 'x' }), false);
  assert.equal(isOysterunUserPromptContent({ msgtype: 'm.text', body: 'x', 'org.oysterun.semantic.v1': {} }), false);
});

await check('Go To Prompt accepts a loaded prompt of every type (the Owner case: image + caption)', () => {
  Object.entries(PROMPTS).forEach(([name, content]) => {
    const target = event(`$${name}`, content);
    const found = resolveSourcePromptTarget({
      linkedTimelines: [{ getEvents: () => [target] }],
      index: 0,
      evtId: `$${name}`,
      roomId: ROOM,
      isUserText: (e) => isOysterunUserPromptContent(e.getContent()),
    });
    assert.equal(found, target, name);
  });
});

await check("the user's own attachment prompt offers Go To Prompt to itself", () => {
  Object.entries(PROMPTS).forEach(([name, content]) => {
    const relation = classifyPromptRelation({
      id: `$${name}`,
      status: null,
      content,
      userPrompt: isOysterunUserPromptContent(content),
      redacted: false,
      roomId: ROOM,
      sessionId: 's',
    });
    assert.deepEqual(relation, { kind: 'exact', eventId: `$${name}` }, name);
  });
});

await check('no web place keeps its own text-only prompt check', () => {
  const timeline = readFileSync(`${src}app/features/room/RoomTimeline.tsx`, 'utf8');
  assert.match(timeline, /isUserText: \(event: MatrixEvent\) => isOysterunCancelableUserEvent\(mx, event\)/);
  assert.doesNotMatch(timeline, /isOysterunCancelableUserTextEvent/);
  for (const file of [
    'app/features/room/message/Message.tsx',
    'oysterun/OysterunMessageLifecycleCache.ts',
    'oysterun/OysterunProofFields.ts',
  ]) {
    const source = readFileSync(`${src}${file}`, 'utf8');
    assert.doesNotMatch(source, /msgtype (===|!==) 'm\.text'/, file);
    assert.match(source, /isOysterunUserPromptContent\(/, file);
  }
});

await check('search finds attachment prompts in one Session and across Sessions', () => {
  Object.entries(PROMPTS).forEach(([name, content]) =>
    assert.equal(
      classifyMessageSearchEvent({ sender: '@me', type: 'm.room.message', content_json: JSON.stringify(content) }, '@me'),
      0,
      name
    )
  );
  const adapter = readFileSync(new URL('../../../../host-service/routec-matrix-storage-adapter.mjs', import.meta.url), 'utf8');
  assert.match(adapter, /ROUTEC_SEARCH_USER_PROMPT_MSGTYPES\.has\(content\.msgtype\)/);
  const store = readFileSync(new URL('../../../../host-service/routec-matrix-sqlite-store.mjs', import.meta.url), 'utf8');
  assert.match(store, /CROSS_SESSION_SEARCH_ATTACHMENT_MSGTYPES = Object\.freeze\(\[[^\]]*"org\.oysterun\.multi_media"/);
});

assert.equal(cases, 5);
console.log(`P660 attachment prompt targets: ${cases} cases passed`);
