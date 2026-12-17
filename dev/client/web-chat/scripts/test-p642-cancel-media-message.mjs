import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// P642 (Owner 2026-11-22 "Can you check why it did not show the cancel btn?"): a message with an attached image waits
// in the same Host queue as a text message, so it gets the same Cancel. The candidate types follow the Host's
// provider-deliverable user messages (host-service/matrix-facade.mjs describeRouteCSendProviderDelivery).
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const root = new URL('../', import.meta.url).pathname;
const src = `${root}src/`;
const built = await esbuild.build({
  stdin: {
    contents: `export * from '${src}oysterun/OysterunMessageLifecycleSelectors.ts';`,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { isOysterunHost2CancelCandidateContent: candidate } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
);

let cases = 0;
const check = (name, fn) => {
  cases += 1;
  fn();
  console.log(`PASS ${name}`);
};

check('a text message is a Cancel candidate', () => {
  assert.equal(candidate({ msgtype: 'm.text', body: 'hello' }), true);
  assert.equal(candidate({ msgtype: 'm.text', body: '   ' }), false);
});

check('an image with a caption (the Owner case) is a Cancel candidate', () => {
  assert.equal(
    candidate({ msgtype: 'm.image', body: '可以解釋一下', url: 'mxc://oysterun.local/a', 'org.oysterun.media.v1': {} }),
    true
  );
});

check('every Host-deliverable attachment type is a candidate', () => {
  ['m.file', 'm.video', 'm.audio', 'org.oysterun.multi_media'].forEach((msgtype) =>
    assert.equal(candidate({ msgtype, body: 'x' }), true, msgtype)
  );
});

check('Host-written semantic events and other types are not candidates', () => {
  assert.equal(candidate({ msgtype: 'm.text', body: 'x', 'org.oysterun.semantic.v1': { semantic_type: 'message' } }), false);
  assert.equal(candidate({ msgtype: 'm.notice', body: 'x' }), false);
  assert.equal(candidate({ msgtype: 'm.emote', body: 'x' }), false);
  assert.equal(candidate(undefined), false);
});

check('the timeline uses this check for the Cancel candidates', () => {
  const timeline = readFileSync(`${src}app/features/room/RoomTimeline.tsx`, 'utf8');
  const fn = timeline.match(/function isOysterunCancelableUserEvent\([^]*?\n}\n/)?.[0] ?? '';
  assert.match(fn, /isOysterunHost2CancelCandidateContent\(mEvent\.getContent\(\)\)/);
  const collectors = timeline.match(/function collectOysterunHost2TimelineCandidateEventIds[^]*?function getOysterunEventSemanticPayload/)?.[0] ?? '';
  assert.equal((collectors.match(/isOysterunCancelableUserEvent\(mx, candidateEvent\)/g) ?? []).length, 2);
});

console.log(`P642 cancel media message: ${cases} cases passed`);
