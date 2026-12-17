import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

// P580: a Scheduler save notice goes when its cause is fixed (the Agent ID one after Use Setup),
// and a save the Host refused goes after the next successful Save (T18). Real Scheduler page,
// real notice region; Session Setup is a stand-in that returns the draft like Use Setup does.
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const webChat = path.resolve(import.meta.dirname, '..');
const stub = (contents) => ({ contents, loader: 'js' });

const dom = new JSDOM(
  '<!doctype html><html><body><script type="application/json" id="host-system-timezone-json">"UTC"</script></body></html>',
  { url: 'http://127.0.0.1/app/scheduler' }
);
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const host = { schedules: [], refuse: '', saved: [], selectedWrites: [] };
globalThis.__p580Host = host;

const built = await esbuild.build({
  stdin: {
    contents: [
      `export { SchedulerSurface } from '${path.join(webChat, 'src/oysterun/surfaces/scheduler/SchedulerSurface.tsx')}';`,
      `export { OysterunShellNoticeRegion } from '${path.join(webChat, 'src/oysterun/OysterunShellNotice.tsx')}';`,
    ].join('\n'),
    resolveDir: webChat,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  external: ['react', 'react-dom', 'react-router-dom', 'react/jsx-runtime'],
  plugins: [
    {
      name: 'p580-stubs',
      setup(builder) {
        const stubbed = {
          '../../OysterunHostClient': `
            export const oysterunHostPageErrorText = (reason) => reason instanceof Error ? reason.message : String(reason);
            export const requestOysterunSessionSurface = async (path, init = {}) => {
              const host = globalThis.__p580Host;
              if ((init.method || 'GET') === 'GET' && path.startsWith('/scheduler/schedules')) return { schedules: host.schedules };
              // P607: the card's model tag reads the provider catalog.
              if ((init.method || 'GET') === 'GET' && path === '/providers') return { providers: [] };
              if (init.method === 'POST' && path === '/scheduler/schedules') {
                if (host.refuse) throw new Error(host.refuse);
                const body = JSON.parse(init.body);
                host.saved.push(body);
                host.schedules = [...host.schedules, { id: 's' + host.saved.length, command_text: body.command_text, enabled: true }];
                return {};
              }
              if (['DELETE', 'PATCH'].includes(init.method) && path.startsWith('/scheduler/schedules/')) {
                host.selectedWrites.push({ method: init.method, path, body: init.body && JSON.parse(init.body) });
                throw new Error('The selected schedule has changed.');
              }
              throw new Error('unexpected Host call ' + (init.method || 'GET') + ' ' + path);
            };`,
          '../../OysterunOverlay': 'export const OysterunOverlay = () => null;',
          '../../device/OysterunDevice': "export const getOysterunLayoutTier = () => 'desktop';",
          '../shared/SharedHostFrame': `import React from 'react';
            export const SharedHostFrame = ({ topbarActions, children }) => React.createElement('div', null, topbarActions, children);`,
          '../../useOysterunSettingsResync': 'export const useOysterunSettingsResync = (_scope, callback) => { globalThis.__p580Host.resync = callback; };',
        };
        builder.onResolve({ filter: /.*/ }, (args) =>
          args.path in stubbed ? { path: args.path, namespace: 'p580' } : undefined
        );
        builder.onLoad({ filter: /.*/, namespace: 'p580' }, (args) => ({
          ...stub(stubbed[args.path]),
          resolveDir: webChat,
        }));
        builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'p580css' }));
        builder.onLoad({ filter: /.*/, namespace: 'p580css' }, () => stub(''));
      },
    },
  ],
});
const bundleFile = path.join(webChat, `.p580-test-bundle-${process.pid}.mjs`);
writeFileSync(bundleFile, built.outputFiles[0].text);
let page;
try {
  page = await import(pathToFileURL(bundleFile).href);
} finally {
  rmSync(bundleFile, { force: true });
}

const React = (await import('react')).default;
const { default: TestRenderer, act } = await import('react-test-renderer');
const { MemoryRouter, Route, Routes, useLocation, useNavigate } = await import('react-router-dom');

const AGENT_ID = 'Session Setup scheduler targets require an Agent ID';
const PROMPT = 'Prompt to run is required';
const PROJECT_RULE = 'Schedules need a project folder directly inside Default Browse Root that contains a .oysterun folder.';

// Use Setup in Session Setup returns to the editor with the draft and the chosen setup.
function SessionSetupStandIn() {
  const location = useLocation();
  const navigate = useNavigate();
  const handoff = location.state?.oysterunSchedulerSetup;
  return React.createElement(
    'button',
    {
      id: 'use-setup',
      onClick: () =>
        navigate(handoff.returnDraft.id === '__new__' ? '/app/scheduler?mode=new' : '/app/scheduler?schedule_id=' + handoff.returnDraft.id, {
          state: {
            schedulerDraft: {
              ...handoff.returnDraft,
              agentId: globalThis.__p580Folder.id,
              agentFolder: globalThis.__p580Folder.folder,
              provider: 'codex',
              model: 'gpt-6.1-sol',
              permissionMode: 'never',
              sessionSetupPayload: { provider: 'codex', model: 'gpt-6.1-sol', approval_policy: 'never' },
            },
            schedulerDuplicate: false,
            schedulerDraftBase: handoff.returnDraftBase,
          },
        }),
    },
    'Use Setup'
  );
}

async function mount(entry = '/app/scheduler?mode=new') {
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(
        MemoryRouter,
        { initialEntries: [entry] },
        React.createElement(page.OysterunShellNoticeRegion, { className: 'notice', errorClassName: 'is-error' }),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/app/scheduler', element: React.createElement(page.SchedulerSurface) }),
          React.createElement(Route, { path: '/app/session-setup', element: React.createElement(SessionSetupStandIn) })
        )
      )
    );
  });
  const text = (node) => (typeof node === 'string' ? node : (node.children || []).map(text).join(''));
  const buttons = () => renderer.root.findAll((node) => node.type === 'button');
  const click = async (label) => {
    const button = buttons().find((node) => text(node).trim() === label || node.props.id === label);
    assert.ok(button, `button ${label}`);
    await act(async () => {
      button.props.onClick({ preventDefault() {}, stopPropagation() {} });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  return {
    renderer,
    notices: () =>
      renderer.root
        .findAll(
          (node) =>
            typeof node.type !== 'string' &&
            typeof node.props['data-oysterun-shell-notice-dedupe-key'] === 'string' &&
            'message' in node.props
        )
        .map((node) => String(node.props.message)),
    // P607: Title is the first save check, so these cases give every draft a title.
    async typeTitle(value) {
      const [input] = renderer.root.findAll((node) => node.props['data-scheduler-field'] === 'title');
      await act(async () => input.props.onChange({ target: { value } }));
    },
    async typePrompt(value) {
      const [area] = renderer.root.findAll((node) => node.props['data-scheduler-field'] === 'command_text');
      await act(async () => area.props.onChange({ target: { value } }));
    },
    save: () => click('Save'),
    useSetup: async (folder) => {
      globalThis.__p580Folder = folder;
      await click('Create new');
      await click('use-setup');
    },
    click,
  };
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

test('the Agent ID notice goes after Use Setup supplies the Agent ID, before any Save', async () => {
  host.schedules = [];
  host.refuse = '';
  const view = await mount();
  await settle();
  await view.typeTitle('P580 notice check');
  await view.typePrompt('P580 daily check');
  await view.save();
  assert.deepEqual(view.notices().filter((n) => n.includes('Agent ID')).length, 1, 'Save shows the Agent ID notice');
  await view.useSetup({ id: 'p2-sched', folder: '/root/p2-sched' });
  await settle();
  assert.equal(view.notices().some((n) => n.includes(AGENT_ID)), false, 'the fixed cause clears its notice');
  assert.equal(host.saved.length, 0, 'no Save was needed');
  await act(async () => view.renderer.unmount());
});

test('Verifier 1 d03b: the Agent ID notice stays while the Agent ID is missing, even when another check now fails', async () => {
  host.schedules = [];
  host.refuse = '';
  const view = await mount();
  await settle();
  await view.typeTitle('P580 notice check');
  await view.typePrompt('P580 order check');
  await view.save();
  assert.equal(view.notices().filter((n) => n.includes(AGENT_ID)).length, 1);
  await view.typePrompt('');
  assert.equal(view.notices().filter((n) => n.includes(AGENT_ID)).length, 1, 'emptying the prompt does not clear it');
  await view.useSetup({ id: 'p2-sched', folder: '/root/p2-sched' });
  await settle();
  assert.equal(view.notices().some((n) => n.includes(AGENT_ID)), false, 'its own check passing clears it');
  await act(async () => view.renderer.unmount());
});

test('a prompt notice goes when a prompt is typed; an unfixed notice stays', async () => {
  host.schedules = [];
  host.refuse = '';
  const view = await mount();
  await settle();
  await view.typeTitle('P580 notice check');
  await view.save();
  assert.equal(view.notices().some((n) => n.includes(PROMPT)), true);
  await view.typePrompt('   ');
  assert.equal(view.notices().some((n) => n.includes(PROMPT)), true, 'blank text does not fix it');
  await view.typePrompt('P580 prompt');
  assert.equal(view.notices().some((n) => n.includes(PROMPT)), false, 'a prompt fixes it at once');
  // The next Save names the next reason (P538 rule kept).
  await view.save();
  assert.equal(view.notices().filter((n) => n.includes(AGENT_ID)).length, 1);
  await act(async () => view.renderer.unmount());
});

test('T18: a save the Host refused goes after the next successful Save', async () => {
  host.schedules = [];
  host.saved = [];
  host.refuse = PROJECT_RULE;
  const view = await mount();
  await settle();
  await view.typeTitle('P580 notice check');
  await view.typePrompt('P580 summary check');
  await view.useSetup({ id: 'nested', folder: '/root/group/nested' });
  await settle();
  await view.save();
  await settle();
  assert.deepEqual(view.notices().filter((n) => n.includes('project folder')), [PROJECT_RULE], 'one refusal notice');
  // Changing the folder alone cannot tell whether the Host rule is met; the notice waits for Save.
  await view.useSetup({ id: 'p2-sched', folder: '/root/p2-sched' });
  await settle();
  assert.equal(view.notices().some((n) => n.includes('project folder')), true);
  host.refuse = '';
  await view.save();
  await settle();
  assert.equal(host.saved.length, 1);
  assert.equal(view.notices().some((n) => n.includes('project folder')), false, 'the refusal is gone after the save');
  assert.equal(view.notices().some((n) => n.includes('Schedule created.')), true);
  await act(async () => view.renderer.unmount());
});

test('a second Host refusal replaces the first', async () => {
  host.schedules = [];
  host.saved = [];
  host.refuse = PROJECT_RULE;
  const view = await mount();
  await settle();
  await view.typeTitle('P580 notice check');
  await view.typePrompt('P580 replace check');
  await view.useSetup({ id: 'nested', folder: '/root/group/nested' });
  await settle();
  await view.save();
  await settle();
  host.refuse = 'Another Host refusal.';
  await view.save();
  await settle();
  const shown = view.notices();
  assert.equal(shown.some((n) => n.includes('project folder')), false);
  assert.equal(shown.filter((n) => n.includes('Another Host refusal.')).length, 1);
  await act(async () => view.renderer.unmount());
});

test('P749: the open delete dialog and repaired draft each send the identity selected before refresh', async () => {
  const setup = { agent_folder: '/agent', provider: 'codex', model: 'retired', approval_policy: 'never' };
  const selected = {
    id: 'reused', selection_identity: 'original', title: 'A', command_text: 'A', enabled: false,
    editable_rule: { type: 'daily', time: '08:00', timezone: 'UTC' },
    editable_target_binding: { kind: 'setup_snapshot', agent_id: 'agent', setup_snapshot: setup },
    portable_scheduler_validation_failed: true,
    portable_scheduler_validation_error: 'Model "retired" is not in the current Codex provider catalog',
  };
  for (const method of ['DELETE', 'PATCH']) {
    host.schedules = [selected];
    host.selectedWrites = [];
    const view = await mount('/app/scheduler');
    try {
      const button = (field, value) => view.renderer.root.findAll(
        node => node.type === 'button' && node.props[field] === value
      )[0];
      const event = { currentTarget: {}, preventDefault() {}, stopPropagation() {} };
      await act(async () => button('data-scheduler-action', 'open-menu').props.onClick(event));
      await act(async () => button('data-scheduler-menu-action', method === 'DELETE' ? 'delete' : 'edit').props.onClick(event));
      if (method === 'PATCH') {
        await act(async () => button('aria-label', 'Edit setup').props.onClick(event));
      }
      host.schedules = [{ ...selected, title: 'B', selection_identity: 'replacement', portable_scheduler_validation_failed: false }];
      if (method === 'DELETE') {
        await act(async () => host.resync());
        const dialog = view.renderer.root.findByProps({ testId: 'host-scheduler-delete-confirm' });
        await act(async () => dialog.props.actions[0].onClick());
      } else {
        globalThis.__p580Folder = { id: 'agent', folder: '/agent' };
        await view.click('use-setup');
        await view.save();
      }
      assert.equal(host.selectedWrites.length, 1);
      const write = host.selectedWrites[0];
      assert.equal(write.method, method);
      assert.equal(write.path, '/scheduler/schedules/reused?selected_identity=original');
      if (method === 'PATCH') {
        assert.deepEqual(Object.keys(write.body), ['target']);
        assert.equal(write.body.target.setup_snapshot.model, 'gpt-6.1-sol');
      }
    } finally {
      await act(async () => view.renderer.unmount());
    }
  }
});

test('P764: delete confirmation names the schedule by display_title (or id fallback) without prompt and deletes by id', async () => {
  const sharedPrompt = 'Send an HTML Mail report immediately and wait 125 seconds before finishing.';
  const legacyPrompt = "Collect yesterday's changes and mail me an HTML summary today for the evening review";
  const rows = [
    { id: 'sched-a', selection_identity: 'id-a', title: 'Walk healthy revised', display_title: 'Walk healthy revised', command_text: sharedPrompt, enabled: false },
    { id: 'sched-b', selection_identity: 'id-b', title: 'Walk healthy revised copy', display_title: 'Walk healthy revised copy', command_text: sharedPrompt, enabled: false },
    { id: 'sched-legacy', selection_identity: 'id-legacy', title: null, display_title: "Collect yesterday's changes and mail me an HTML…", command_text: legacyPrompt, enabled: false },
    { id: 'sched-fallback', selection_identity: 'id-fallback', title: null, display_title: '', command_text: sharedPrompt, enabled: false },
  ];
  const expectedLabels = [
    ['sched-a', 'Walk healthy revised', sharedPrompt],
    ['sched-b', 'Walk healthy revised copy', sharedPrompt],
    ['sched-legacy', "Collect yesterday's changes and mail me an HTML…", legacyPrompt],
    ['sched-fallback', 'sched-fallback', sharedPrompt],
  ];
  const event = { currentTarget: {}, preventDefault() {}, stopPropagation() {} };
  const flatten = (node) =>
    node == null || typeof node === 'boolean'
      ? ''
      : typeof node === 'string' || typeof node === 'number'
      ? String(node)
      : Array.isArray(node)
      ? node.map(flatten).join('')
      : flatten(node.props?.children);

  host.schedules = rows;
  host.selectedWrites = [];
  const view = await mount('/app/scheduler');
  try {
    for (const [id, expectedLabel, forbiddenPrompt] of expectedLabels) {
      const menuBtn = view.renderer.root.findAll(
        (node) => node.type === 'button' && node.props['data-scheduler-action'] === 'open-menu' && node.props['data-scheduler-id'] === id
      )[0];
      assert.ok(menuBtn, `menu button for ${id}`);
      await act(async () => menuBtn.props.onClick(event));
      const deleteBtn = view.renderer.root.findAll(
        (node) => node.type === 'button' && node.props['data-scheduler-menu-action'] === 'delete'
      )[0];
      await act(async () => deleteBtn.props.onClick(event));
      const dialog = view.renderer.root.findByProps({ testId: 'host-scheduler-delete-confirm' });
      assert.equal(dialog.props.title, 'Delete Host schedule?');
      assert.deepEqual(dialog.props.actions.map((a) => a.label), ['Delete schedule', 'Cancel']);
      const copy = dialog.props.children;
      assert.equal(copy.props['data-scheduler-delete-confirm-id'], id);
      const strong = copy.props.children.find((child) => child && typeof child === 'object' && child.type === 'strong');
      assert.equal(flatten(strong), expectedLabel);
      const fullText = flatten(copy);
      assert.equal(fullText, `This removes the Host-owned schedule for ${expectedLabel}. The target session is not deleted.`);
      assert.equal(fullText.includes(forbiddenPrompt), false);
      if (id === 'sched-a') {
        await act(async () => dialog.props.actions[0].onClick());
      } else {
        await act(async () => dialog.props.actions[1].onClick());
      }
    }
    assert.equal(host.selectedWrites.length, 1);
    assert.equal(host.selectedWrites[0].method, 'DELETE');
    assert.equal(host.selectedWrites[0].path, '/scheduler/schedules/sched-a?selected_identity=id-a');
  } finally {
    await act(async () => view.renderer.unmount());
  }
});

test('P765: Edit Schedule Start Folder card renders full path inside rtl/bdi tail container with title tooltip', async () => {
  const longFolder = '/Users/owner/OysterunTestHosts/r1205e3c/Walk schedules';
  const setup = { agent_folder: longFolder, provider: 'codex', model: 'gpt-6.2-sol', approval_policy: 'never' };
  host.schedules = [{
    id: 'p765-card',
    title: 'Walk schedules card',
    display_title: 'Walk schedules card',
    command_text: 'Check folder tail',
    enabled: false,
    editable_rule: { type: 'daily', time: '23:59', timezone: 'UTC' },
    editable_target_binding: { kind: 'setup_snapshot', agent_id: 'walk', setup_snapshot: setup },
  }];
  const view = await mount('/app/scheduler?schedule_id=p765-card');
  try {
    const strong = view.renderer.root.find(
      (node) => node.type === 'strong' && node.props.className === 'scheduler-setup-preview-path'
    );
    assert.equal(strong.props.title, longFolder);
    const bdi = strong.findByType('bdi');
    assert.equal(bdi.children.join(''), longFolder);
    assert.equal(bdi.children.join('').startsWith('.../'), false);
  } finally {
    await act(async () => view.renderer.unmount());
  }
});
