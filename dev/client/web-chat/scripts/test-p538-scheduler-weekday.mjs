import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// P538 (release HP A4-022, A4-028): a weekly schedule keeps its weekday through
// the real Scheduler page draft and save rules and the Host's real rule model;
// a new save error replaces the visible one.
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const webChat = path.resolve(import.meta.dirname, '..');
const repo = path.resolve(webChat, '../../..');
const stub = (contents) => ({ contents, loader: 'js' });
// Bundles are loaded from a file in web-chat so 'react' resolves from its node_modules.
let bundleCount = 0;
const loadBundle = async (text) => {
  bundleCount += 1;
  const file = path.join(webChat, `.p538-test-bundle-${process.pid}-${bundleCount}.mjs`);
  writeFileSync(file, text);
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    rmSync(file, { force: true });
  }
};

const built = await esbuild.build({
  entryPoints: [path.join(webChat, 'src/oysterun/surfaces/scheduler/SchedulerSurface.tsx')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  external: ['react', 'react-dom', 'react-router-dom'],
  plugins: [
    {
      name: 'p538-stubs',
      setup(builder) {
        const stubbed = {
          '../../OysterunHostClient': 'export const oysterunHostPageErrorText = String; export const requestOysterunSessionSurface = async () => ({});',
          '../../OysterunOverlay': 'export const OysterunOverlay = () => null;',
          '../../device/OysterunDevice': "export const getOysterunLayoutTier = () => 'desktop';",
          '../shared/SharedHostFrame': 'export const SharedHostFrame = () => null;',
          '../../useOysterunSettingsResync': 'export const useOysterunSettingsResync = () => {};',
        };
        builder.onResolve({ filter: /.*/ }, (args) =>
          args.path in stubbed ? { path: args.path, namespace: 'p538' } : undefined
        );
        builder.onLoad({ filter: /.*/, namespace: 'p538' }, (args) => stub(stubbed[args.path]));
        builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'p538css' }));
        builder.onLoad({ filter: /.*/, namespace: 'p538css' }, () => stub(''));
      },
    },
  ],
});
const page = await loadBundle(built.outputFiles[0].text);
const { normalizeScheduleRule } = await import(
  pathToFileURL(path.join(repo, 'host-service/scheduler-rule-model.mjs')).href
);

const NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const row = (rule) => ({
  id: 'sched-1',
  title: 'Weekly report',
  command_text: 'weekly report',
  enabled: true,
  run_timeout_seconds: 3600,
  editable_rule: rule,
  editable_target_binding: {
    kind: 'setup_snapshot',
    agent_id: 'agent-1',
    setup_snapshot: { provider: 'codex', model: 'gpt', approval_policy: 'never', agent_folder: '/tmp/agent' },
  },
});

test('every weekday survives Host -> list -> edit only the time -> save -> Host', () => {
  for (let day = 0; day <= 6; day += 1) {
    const saved = normalizeScheduleRule({ type: 'weekly', weekdays: [day], time: '09:00', timezone: 'UTC' });
    assert.deepEqual(saved.weekdays, [day]);
    const label = page.schedulerRowLabel(row(saved), 'UTC');
    assert.match(label, new RegExp(`^Every ${NAMES[day]} at `), `${NAMES[day]}: the list shows the saved day`);
    const draft = page.createSchedulerDraft(row(saved), 'UTC');
    assert.equal(draft.weekday, NAMES[day].toLowerCase(), `${NAMES[day]}: the editor shows the saved day`);
    const body = page.schedulerSavePayload({ ...draft, time: '10:30' }, 'UTC');
    const resaved = normalizeScheduleRule(body.rule);
    assert.deepEqual(resaved.weekdays, [day], `${NAMES[day]}: changing only the time keeps the day`);
    assert.equal(resaved.time, '10:30');
  }
});

test('P607: a title of at most 80 characters is required to save; an untitled schedule opens empty', () => {
  const saved = normalizeScheduleRule({ type: 'daily', time: '09:00', timezone: 'UTC' });
  const titled = page.createSchedulerDraft(row(saved), 'UTC');
  assert.equal(page.schedulerSavePayload(titled, 'UTC').title, 'Weekly report');
  assert.equal(page.schedulerSavePayload({ ...titled, title: '  Spaced  ' }, 'UTC').title, 'Spaced');
  const untitled = page.createSchedulerDraft(
    { ...row(saved), title: null, display_title: 'weekly report' },
    'UTC'
  );
  assert.equal(untitled.title, '', 'the stand-in is not put into the field');
  assert.equal(untitled.standInTitle, 'weekly report');
  assert.throws(() => page.schedulerSavePayload(untitled, 'UTC'), /Title is required/);
  assert.throws(() => page.schedulerSavePayload({ ...titled, title: 'x'.repeat(81) }, 'UTC'), /at most 80/);
  assert.equal(page.schedulerSavePayload({ ...titled, title: '標'.repeat(80) }, 'UTC').title.length, 80);
});

test('P607 Owner walk: the editor Title text is left-aligned like the prompt, not right like the value rows', () => {
  const css = fs.readFileSync(path.join(repo, 'dev/client/web/src/styles.css'), 'utf8');
  const rule = /\.scheduler-owner-setup-page \.scheduler-title-field input\[data-scheduler-field="title"\] \{([^}]*)\}/.exec(css);
  assert.ok(rule, 'title input rule exists');
  assert.match(rule[1], /text-align: left;/);
  // It must come after the shared right-aligned value rule it overrides (same scope, higher specificity).
  assert.ok(css.indexOf(rule[0]) > css.indexOf('.scheduler-owner-setup-page .scheduler-field input,'));
});

test('P605 Owner walk: a timed-out run shows Fail on the card, not No runs', () => {
  assert.equal(page.schedulerOutcomeLabel('timed_out'), 'Fail');
  assert.equal(page.schedulerOutcomeLabel('failed'), 'Fail');
  assert.equal(page.schedulerOutcomeLabel('dispatched'), 'Pass');
  assert.equal(page.schedulerOutcomeLabel(''), 'No runs');
});

test('day names, short names, numeric strings and the legacy every_tuesday rule are read', () => {
  const weekday = (rule) => page.createSchedulerDraft(row(rule), 'UTC').weekday;
  assert.equal(weekday({ type: 'weekly', weekdays: ['friday'], time: '09:00' }), 'friday');
  assert.equal(weekday({ type: 'weekly', weekdays: ['Fri'], time: '09:00' }), 'friday');
  assert.equal(weekday({ type: 'weekly', weekdays: ['5'], time: '09:00' }), 'friday');
  assert.equal(weekday({ type: 'weekly', weekday: 0, time: '09:00' }), 'sunday');
  assert.equal(weekday({ type: 'every_tuesday', time: '09:00' }), 'tuesday');
});

test('an unreadable saved weekday is an error, never a silent Tuesday', () => {
  for (const weekdays of [[7], ['funday'], [], [null]]) {
    assert.throws(
      () => page.createSchedulerDraft(row({ type: 'weekly', weekdays, time: '09:00' }), 'UTC'),
      /Unsupported weekday/,
      JSON.stringify(weekdays)
    );
  }
});

test('a new save error replaces the visible one; a successful save clears it (real notice region)', async () => {
  const React = (await import('react')).default;
  const { default: TestRenderer, act } = await import('react-test-renderer');
  const noticeBuild = await esbuild.build({
    stdin: {
      contents: [
        `export { OysterunShellNoticeRegion } from '${path.join(webChat, 'src/oysterun/OysterunShellNotice.tsx')}';`,
        `export { showSchedulerSaveValidationNotice, showSchedulerSaveSuccess } from '${path.join(webChat, 'src/oysterun/surfaces/scheduler/SchedulerNotices.ts')}';`,
      ].join('\n'),
      resolveDir: webChat,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    loader: { '.css': 'empty' },
  });
  const notices = await loadBundle(noticeBuild.outputFiles[0].text);
  globalThis.window ??= globalThis;
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(notices.OysterunShellNoticeRegion, { className: 'n', errorClassName: 'e' })
    );
  });
  const shown = () => JSON.stringify(renderer.toJSON() ?? '');
  await act(async () => notices.showSchedulerSaveValidationNotice('Prompt to run is required'));
  assert.match(shown(), /Prompt to run is required/);
  await act(async () => notices.showSchedulerSaveValidationNotice('Session Setup scheduler targets require an Agent ID'));
  assert.match(shown(), /require an Agent ID/, 'the current reason is shown');
  assert.doesNotMatch(shown(), /Prompt to run is required/, 'the old reason is gone');
  await act(async () => notices.showSchedulerSaveValidationNotice('Prompt to run is required'));
  assert.match(shown(), /Prompt to run is required/);
  assert.doesNotMatch(shown(), /Agent ID/);
  await act(async () => notices.showSchedulerSaveSuccess('Saved.'));
  assert.doesNotMatch(shown(), /Prompt to run is required/, 'a successful save clears the error');
  await act(async () => renderer.unmount());
});
