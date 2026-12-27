import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { ProfileSurface } from './ProfileSurface';
import { OysterunSessionSelectContext } from '../../OysterunSessionSelect';
import { profileTestNotices } from './ProfileSurface.test-support';

const sessionId = 'session-1';
const profilePath = `/app/sessions/${sessionId}/profile`;
const chatPath = `/app/sessions/${sessionId}/chat`;
const answerGuard = async (tree: TestRenderer.ReactTestRenderer, leave = false) => {
  const dialog = tree.root.findByProps({ role: 'dialog' });
  assert.equal(dialog.findByType('h2').props.children, 'Unsaved changes');
  await act(async () => {
    dialog.findAllByType('button').find(node => node.props.children ===
      (leave ? 'Leave without Saving' : 'Stay on Page'))!.props.onClick();
    await settle();
  });
};

const baseStatus = () => ({
  session_id: sessionId,
  session_name: 'Baseline Session',
  agent_id: 'agent-1',
  provider: 'codex',
  cwd: '/task/agent',
  tags: ['one', 'two'],
  agent_folder: '/task/agent',
  website: { enabled: false, access: 'owner_only', browser_root_authorized: true },
  telegram: { enabled: false, send_tool_messages: false, allowed_users: [] },
  notification_settings: { per_session_notification_enabled: true },
});

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
};

type HarnessOptions = {
  streamWindow?: Record<string, unknown>;
  failRename?: boolean;
  renameResponse?: unknown;
  history?: boolean;
  status?: Record<string, unknown>;
  statusDeferred?: Deferred<Record<string, unknown>>;
  statusFailures?: number;
  skillStatus?: Record<string, unknown>;
  websiteMismatch?: boolean;
  refreshStatus?: Record<string, unknown>;
  sessionRows?: Array<Record<string, unknown>>;
  selectSession?: (sessionId: string) => void;
  recentTags?: string[];
};

type ProfileTestRequestInit = { method?: string; body?: unknown };

const mount = async (options: HarnessOptions = {}) => {
  profileTestNotices.length = 0;
  let status = { ...baseStatus(), ...(options.status ?? {}) };
  let statusFailures = options.statusFailures ?? 0;
  const requests: Array<{ path: string; init?: ProfileTestRequestInit }> = [];
  Object.assign(globalThis, {
    window: { addEventListener() {}, removeEventListener() {}, location: { pathname: profilePath }, ...options.streamWindow },
    __p273ProfileTestRuntime: {
      chatPath,
      sessionRows: options.sessionRows ?? [],
      async request<T>(path: string, init?: ProfileTestRequestInit): Promise<T> {
        requests.push({ path, init });
        if (path.startsWith('/session/status?')) {
          if (options.refreshStatus && path.includes('refresh_config=telegram')) {
            status = { ...status, ...options.refreshStatus };
          }
          if (options.statusDeferred) return options.statusDeferred.promise as Promise<T>;
          if (statusFailures > 0) {
            statusFailures -= 1;
            throw new Error('status unavailable');
          }
          return status as T;
        }
        if (path.startsWith('/agent/provider-skill-status?')) {
          return (options.skillStatus ?? { installed: true, can_install: true }) as T;
        }
        if (path === '/agent/provider-skill-install') return {} as T;
        if (path === '/sessions/tags/recent') return { tags: options.recentTags ?? [] } as T;
        if (path === '/session/rename') {
          if (options.failRename) throw new Error('rename failed');
          const body = JSON.parse(String(init?.body || '{}'));
          if (options.renameResponse !== undefined) {
            return options.renameResponse as T;
          }
          status = { ...status, session_name: body.session_name };
          return { session_id: sessionId, session_name: body.session_name } as T;
        }
        if (path === '/session/profile-config') {
          const body = JSON.parse(String(init?.body || '{}'));
          if (Object.prototype.hasOwnProperty.call(body, 'web_enabled')) {
            status = {
              ...status,
              website: {
                ...status.website,
                enabled: body.web_enabled,
                access: body.web_access,
                ...(body.web_password ? { password: body.web_password } : {}),
              },
            };
          }
          if (Array.isArray(body.tags)) status = { ...status, tags: body.tags };
          if (
            options.websiteMismatch &&
            Object.prototype.hasOwnProperty.call(body, 'web_enabled')
          ) {
            status = { ...status, website: { ...status.website, access: 'public' } };
          }
          return { ...status, config_mutated: body.update_config === true } as T;
        }
        throw new Error(`Unexpected request: ${path}`);
      },
    },
  });
  const router = createMemoryRouter(
    [
      { path: '/app/sessions/:sessionId/profile', element: <ProfileSurface /> },
      { path: '/app/sessions/:sessionId/chat', element: <div data-testid="chat">Chat</div> },
    ],
    options.history
      ? { initialEntries: [chatPath, profilePath], initialIndex: 1 }
      : { initialEntries: [profilePath] }
  );
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      options.selectSession ? (
        <OysterunSessionSelectContext.Provider value={options.selectSession}>
          <RouterProvider router={router} />
        </OysterunSessionSelectContext.Provider>
      ) : (
        <RouterProvider router={router} />
      )
    );
    await settle();
  });
  // P343: replace the Host status and push a Session collection update, as the live feed does.
  const setStatus = (next: Record<string, unknown>) => {
    status = { ...status, ...next };
  };
  const emitRows = (rows: Array<Record<string, unknown>>) => {
    const runtime = (globalThis as any).__p273ProfileTestRuntime;
    runtime.sessionRows = rows;
    for (const listener of runtime.sessionDataListeners ?? []) listener({ session_rows: rows });
  };
  return { tree, router, requests, setStatus, emitRows };
};

const input = (tree: TestRenderer.ReactTestRenderer, id: string) =>
  tree.root.find((node) => node.type === 'input' && node.props.id === id);

const button = (tree: TestRenderer.ReactTestRenderer, label: string) =>
  tree.root.find((node) => node.type === 'button' && node.props['aria-label'] === label);

const sectionButton = (tree: TestRenderer.ReactTestRenderer, heading: string, label: string) => {
  const section = tree.root.find(
    (node) =>
      node.type === 'section' &&
      node.children.some(
        (child) =>
          typeof child !== 'string' && child.type === 'h2' && child.children.join('') === heading
      )
  );
  return section.find((node) => node.type === 'button' && node.children.join('') === label);
};

const editName = async (tree: TestRenderer.ReactTestRenderer, value: string) => {
  await act(async () => {
    input(tree, 'oysterun-profile-session-name').props.onChange({ target: { value } });
    await settle();
  });
};

test('Profile owns the document viewport backdrop while its React surface is mounted', () => {
  const css = readFileSync(
    path.join(
      process.cwd(),
      'dev/client/web-chat/src/oysterun/surfaces/profile/ProfileSurface.css'
    ),
    'utf8'
  );
  assert.match(css, /html:has\(\.oysterun-profile-surface\)/);
  assert.match(css, /body:has\(\.oysterun-profile-surface\)/);
  assert.match(css, /body:has\(\.oysterun-profile-surface\) #root/);
  assert.match(css, /background-color: #f7f1e8/);
});

test('Return to Chat dismiss preserves the Profile draft and accept discards it', async () => {
  const { tree, router } = await mount();
  await editName(tree, 'Unsaved draft');
  await act(async () => {
    button(tree, 'Return to Chat').props.onClick();
    await settle();
  });
  await answerGuard(tree);
  assert.equal(router.state.location.pathname, profilePath);
  assert.equal(input(tree, 'oysterun-profile-session-name').props.value, 'Unsaved draft');

  await act(async () => {
    button(tree, 'Return to Chat').props.onClick();
    await settle();
  });
  await answerGuard(tree, true);
  assert.equal(router.state.location.pathname, chatPath);

  tree.unmount();
});

test('browser Back uses the same Profile dialog', async () => {
  const { tree, router } = await mount({ history: true });
  await editName(tree, 'History draft');
  await act(async () => {
    await router.navigate(-1);
    await settle();
  });
  await answerGuard(tree);
  assert.equal(router.state.location.pathname, profilePath);
  assert.equal(input(tree, 'oysterun-profile-session-name').props.value, 'History draft');

  tree.unmount();
});

test('reverting Identity to original or whitespace-equivalent text clears unsaved guard while empty input stays guarded', async () => {
  const { tree, router } = await mount();
  await editName(tree, 'Temporary Rename');
  await editName(tree, '  Baseline Session  ');
  await act(async () => {
    button(tree, 'Return to Chat').props.onClick();
    await settle();
  });
  assert.equal(router.state.location.pathname, chatPath);
  tree.unmount();

  const blank = await mount();
  await editName(blank.tree, '   ');
  await act(async () => {
    button(blank.tree, 'Return to Chat').props.onClick();
    await settle();
  });
  await answerGuard(blank.tree);
  assert.equal(blank.router.state.location.pathname, profilePath);
  blank.tree.unmount();
});

test('successful save clears the guard while failed save preserves draft and guard', async () => {
  const success = await mount();
  await editName(success.tree, 'Saved Session');
  await act(async () => {
    success.tree.root.findByType('form').props.onSubmit({ preventDefault: () => undefined });
    await settle();
  });
  await act(async () => {
    button(success.tree, 'Return to Chat').props.onClick();
    await settle();
  });
  assert.equal(success.router.state.location.pathname, chatPath);

  success.tree.unmount();

  const failed = await mount({ failRename: true });
  await editName(failed.tree, 'Failed Session');
  await act(async () => {
    failed.tree.root.findByType('form').props.onSubmit({ preventDefault: () => undefined });
    await settle();
  });
  assert.equal(input(failed.tree, 'oysterun-profile-session-name').props.value, 'Failed Session');
  await act(async () => {
    button(failed.tree, 'Return to Chat').props.onClick();
    await settle();
  });
  await answerGuard(failed.tree);
    assert.equal(failed.router.state.location.pathname, profilePath);

  failed.tree.unmount();
});

test('all editable Profile sections including Session Tags block unsaved leave', async () => {
  const tags = await mount();
  await act(async () => {
    button(tags.tree, 'Remove tag one, primary category').props.onClick();
    await settle();
  });
  await act(async () => {
    button(tags.tree, 'Return to Chat').props.onClick();
    await settle();
  });
  await answerGuard(tags.tree);
  assert.equal(tags.router.state.location.pathname, profilePath);

  await act(async () => {
    button(tags.tree, 'Return to Chat').props.onClick();
    await settle();
  });
  await answerGuard(tags.tree, true);
  assert.equal(tags.router.state.location.pathname, chatPath);

  tags.tree.unmount();

  const assertGuardedToggle = async (id: string, checked: boolean) => {
    const guarded = await mount();
    await act(async () => {
      input(guarded.tree, id).props.onChange({ target: { checked } });
      await settle();
    });
    await act(async () => {
      button(guarded.tree, 'Return to Chat').props.onClick();
      await settle();
    });
    await answerGuard(guarded.tree);
    assert.equal(guarded.router.state.location.pathname, profilePath);

    guarded.tree.unmount();
  };
  await assertGuardedToggle('oysterun-profile-notifications', false);
  await assertGuardedToggle('oysterun-profile-website-enabled', true);
  await assertGuardedToggle('oysterun-profile-telegram-enabled', true);
});

test('Website Owner Only preserves the Host owner_only enum and confirms committed state', async () => {
  const mounted = await mount({
    status: { website: { enabled: false, access: 'public', browser_root_authorized: true } },
  });
  const access = mounted.tree.root.findByProps({ id: 'oysterun-profile-website-access' });
  const ownerOnly = access
    .findAllByType('option')
    .find((option) => option.children.join('') === 'Owner Only');
  assert.ok(ownerOnly);
  await act(async () => {
    access.props.onChange({ target: { value: ownerOnly.props.value } });
    await settle();
  });
  await act(async () => {
    sectionButton(mounted.tree, 'Website Access', 'Save').props.onClick();
    await settle();
  });
  const request = mounted.requests.find(
    (entry) =>
      entry.path === '/session/profile-config' &&
      JSON.parse(String(entry.init?.body || '{}')).web_access
  );
  assert.ok(request, JSON.stringify(mounted.requests));
  assert.equal(JSON.parse(String(request.init?.body)).web_access, 'owner_only');
  mounted.tree.unmount();
});

test('Website save rejects a Host response that does not confirm the requested access', async () => {
  const mounted = await mount({ websiteMismatch: true });
  await act(async () => {
    sectionButton(mounted.tree, 'Website Access', 'Save').props.onClick();
    await settle();
  });
  assert.equal(
    profileTestNotices.some(
      (notice) =>
        notice.error &&
        notice.message.includes("Couldn't confirm that Website settings were saved. Try again.")
    ),
    true
  );
  mounted.tree.unmount();
});

test('existing Website password round-trips unchanged through Save', async () => {
  const mounted = await mount({
    status: {
      website: {
        enabled: true,
        access: 'password',
        browser_root_authorized: true,
        password: 'existing-secret',
        password_configured: true,
      },
    },
  });
  assert.equal(
    input(mounted.tree, 'oysterun-profile-website-password').props.value,
    'existing-secret'
  );
  await act(async () => {
    sectionButton(mounted.tree, 'Website Access', 'Save').props.onClick();
    await settle();
  });
  const request = mounted.requests.find(
    (entry) =>
      entry.path === '/session/profile-config' &&
      JSON.parse(String(entry.init?.body || '{}')).web_access === 'password'
  );
  assert.ok(request);
  assert.equal(JSON.parse(String(request.init?.body)).web_password, 'existing-secret');
  mounted.tree.unmount();
});

test('Telegram folder save when ticked, canonicalizes dot access, and blocks dot test targets', async () => {
  const mounted = await mount({
    status: {
      telegram: {
        enabled: true,
        bot_token_configured: true,
        allowed_users_text: '123, .',
        allowed_users_configured: true,
      },
    },
  });
  // P534 (Owner D4 A): the folder tick starts unticked.
  assert.equal(input(mounted.tree, 'oysterun-profile-telegram-persist').props.checked, false);
  await act(async () => {
    input(mounted.tree, 'oysterun-profile-telegram-persist').props.onChange({ target: { checked: true } });
    input(mounted.tree, 'oysterun-profile-telegram-users').props.onChange({
      target: { value: '123, ., 123' },
    });
    await settle();
  });
  await act(async () => {
    sectionButton(mounted.tree, 'Telegram', 'Save').props.onClick();
    await settle();
  });
  const save = mounted.requests.find(
    (entry) =>
      entry.path === '/session/profile-config' &&
      Object.prototype.hasOwnProperty.call(
        JSON.parse(String(entry.init?.body || '{}')),
        'telegram_enabled'
      )
  );
  assert.ok(save);
  const payload = JSON.parse(String(save.init?.body));
  assert.equal(payload.update_config, true);
  assert.deepEqual(payload.telegram_allowed_users, ['.']);

  await act(async () => {
    input(mounted.tree, 'oysterun-profile-telegram-test-target').props.onChange({
      target: { value: '.' },
    });
    sectionButton(mounted.tree, 'Telegram', 'Send').props.onClick();
    await settle();
  });
  assert.equal(
    mounted.requests.some((entry) => entry.path === '/telegram/test-send'),
    false
  );
  mounted.tree.unmount();
});

test('Telegram controls are disabled when the baseline ownership reasons block editing', async () => {
  const mounted = await mount({
    status: {
      telegram_runtime: { disabled_reason: 'agent_folder_owned_by_another_session' },
    },
  });
  assert.equal(input(mounted.tree, 'oysterun-profile-telegram-enabled').props.disabled, true);
  assert.equal(sectionButton(mounted.tree, 'Telegram', 'Save').props.disabled, true);
  mounted.tree.unmount();
});

test('Telegram enable validates missing token and allowed users before Host mutation', async () => {
  const mounted = await mount({
    status: {
      telegram: {
        enabled: false,
        bot_token_configured: false,
        allowed_users_configured: false,
        allowed_users: [],
      },
    },
  });
  await act(async () => {
    input(mounted.tree, 'oysterun-profile-telegram-enabled').props.onChange({
      target: { checked: true },
    });
    await settle();
  });
  await act(async () => {
    sectionButton(mounted.tree, 'Telegram', 'Save').props.onClick();
    await settle();
  });
  assert.equal(
    mounted.requests.some(
      (entry) =>
        entry.path === '/session/profile-config' &&
        Object.prototype.hasOwnProperty.call(
          JSON.parse(String(entry.init?.body || '{}')),
          'telegram_enabled'
        )
    ),
    false
  );
  assert.equal(
    profileTestNotices.some(
      (notice) => notice.error && notice.message.includes('Disable Telegram before clearing the token.')
    ),
    true
  );
  mounted.tree.unmount();

  const missingUsers = await mount({
    status: {
      telegram: {
        enabled: false,
        bot_token_configured: true,
        allowed_users_configured: false,
        allowed_users: [],
      },
    },
  });
  await act(async () => {
    input(missingUsers.tree, 'oysterun-profile-telegram-enabled').props.onChange({
      target: { checked: true },
    });
    await settle();
  });
  await act(async () => {
    sectionButton(missingUsers.tree, 'Telegram', 'Save').props.onClick();
    await settle();
  });
  assert.equal(
    missingUsers.requests.some(
      (entry) =>
        entry.path === '/session/profile-config' &&
        Object.prototype.hasOwnProperty.call(
          JSON.parse(String(entry.init?.body || '{}')),
          'telegram_enabled'
        )
    ),
    false
  );
  assert.equal(
    profileTestNotices.some(
      (notice) => notice.error && notice.message.includes('Disable Telegram before clearing allowed users.')
    ),
    true
  );
  missingUsers.tree.unmount();
});

// P401: the Session Profile tag picker (typing field in the selected box, recent tags below).
const typeTag = async (mounted: Awaited<ReturnType<typeof mount>>, value: string, key = 'Enter') => {
  await act(async () => {
    mounted.tree.root.findByProps({ 'aria-label': 'New Session tag' }).props.onChange({ target: { value } });
    await settle();
  });
  let prevented = false;
  await act(async () => {
    mounted.tree.root.findByProps({ 'aria-label': 'New Session tag' }).props.onKeyDown({
      key,
      nativeEvent: { isComposing: false },
      preventDefault: () => {
        prevented = true;
      },
    });
    await settle();
  });
  return prevented;
};
const selectedTags = (mounted: Awaited<ReturnType<typeof mount>>) =>
  mounted.tree.root
    .findAll((node) => node.type === 'button' && node.props['data-session-tag-remove'] !== undefined)
    .map((node) => node.props.title);
const tagsSave = (mounted: Awaited<ReturnType<typeof mount>>) =>
  sectionButton(mounted.tree, 'Session Tags', 'Save');

test('Session tag duplicate identity is not added and nothing reaches the Host', async () => {
  const mounted = await mount();
  // P401 v3: case matters, so the duplicate is the full-width form of 'one'.
  assert.equal(await typeTag(mounted, 'ｏｎｅ'), true);
  assert.deepEqual(selectedTags(mounted), ['one', 'two']);
  assert.equal(
    mounted.tree.root.findAll(
      (node) => node.props.role === 'alert' && node.children.join('') === 'Session tag 3 duplicates an earlier tag.'
    ).length,
    1
  );
  assert.equal(mounted.tree.root.findByProps({ 'aria-label': 'New Session tag' }).props.value, 'ｏｎｅ');
  // P401 v2: Save is available while text is typed; pressing it stops on the rule with the red reason.
  assert.equal(tagsSave(mounted).props.disabled, false);
  await act(async () => {
    tagsSave(mounted).props.onClick();
    await settle();
  });
  assert.equal(mounted.tree.root.findByProps({ 'aria-label': 'New Session tag' }).props.value, 'ｏｎｅ');
  assert.equal(
    mounted.tree.root.findAll(
      (node) => node.props.role === 'alert' && node.children.join('') === 'Session tag 3 duplicates an earlier tag.'
    ).length,
    1
  );
  assert.equal(
    mounted.requests.some(
      (entry) =>
        entry.path === '/session/profile-config' &&
        Object.prototype.hasOwnProperty.call(JSON.parse(String(entry.init?.body || '{}')), 'tags')
    ),
    false
  );
  mounted.tree.unmount();
});

test('Session Tags typed, picked from Recent and removed keep the click order in the Host payload', async () => {
  const mounted = await mount({ recentTags: ['Recent-A', 'two', 'Docs'] });
  // Recent lists the Host's recent tags minus the selected ones; Profile has no up/down buttons.
  assert.deepEqual(
    mounted.tree.root
      .findAll((node) => node.type === 'button' && node.props['data-session-tag-candidate'] !== undefined)
      .map((node) => node.props['aria-label']),
    ['Add tag Recent-A', 'Add tag Docs']
  );
  assert.equal(mounted.tree.root.findAll((node) => /^Move tag/.test(node.props['aria-label'] ?? '')).length, 0);
  assert.equal(await typeTag(mounted, 'three'), true);
  // P401 v3: a recent tag typed in another width (not case) uses the recent spelling.
  assert.equal(await typeTag(mounted, 'Ｄｏｃｓ', ','), true);
  await act(async () => {
    button(mounted.tree, 'Add tag Recent-A').props.onClick();
    await settle();
  });
  await act(async () => {
    button(mounted.tree, 'Remove tag one, primary category').props.onClick();
    await settle();
  });
  assert.deepEqual(selectedTags(mounted), ['two', 'three', 'Docs', 'Recent-A']);
  assert.equal(button(mounted.tree, 'Remove tag two, primary category').props.title, 'two');
  assert.equal(tagsSave(mounted).props.disabled, false);
  await act(async () => {
    tagsSave(mounted).props.onClick();
    await settle();
  });
  const request = mounted.requests.find(
    (entry) =>
      entry.path === '/session/profile-config' &&
      Object.prototype.hasOwnProperty.call(JSON.parse(String(entry.init?.body || '{}')), 'tags')
  );
  assert.ok(request, JSON.stringify(mounted.requests));
  assert.deepEqual(JSON.parse(String(request.init?.body)).tags, ['two', 'three', 'Docs', 'Recent-A']);
  // Saving re-reads the Host's recent tags.
  assert.equal(mounted.requests.filter((entry) => entry.path === '/sessions/tags/recent').length, 2);
  mounted.tree.unmount();
});

test('Session Tags limit: at 10 the typing field and Recent are off; an 11-tag list keeps its reason', async () => {
  const ten = Array.from({ length: 10 }, (_, index) => `t${index}`);
  const full = await mount({ status: { tags: ten }, recentTags: ['spare'] });
  assert.equal(full.tree.root.findByProps({ 'aria-label': 'New Session tag' }).props.disabled, true);
  assert.equal(button(full.tree, 'Add tag spare').props.disabled, true);
  full.tree.unmount();
  const over = await mount({ status: { tags: [...ten, 't10'] } });
  assert.equal(
    over.tree.root.findAll(
      (node) => node.props.role === 'alert' && node.children.join('') === 'A Session may contain at most 10 tags.'
    ).length,
    1
  );
  assert.equal(tagsSave(over).props.disabled, true);
  over.tree.unmount();
});

test('initial Profile failure exposes Retry and the retry loads the Session', async () => {
  const mounted = await mount({ statusFailures: 1 });
  const retry = mounted.tree.root.find(
    (node) => node.type === 'button' && node.children.join('') === 'Retry Session Profile'
  );
  await act(async () => {
    retry.props.onClick();
    await settle();
  });
  assert.equal(
    input(mounted.tree, 'oysterun-profile-session-name').props.value,
    'Baseline Session'
  );
  mounted.tree.unmount();
});

test('unsupported provider fields stay hidden and AgentFolder/workspace roots remain exact', async () => {
  const mounted = await mount({
    status: {
      cwd: '/legacy/cwd',
      agent_folder: '/exact/agent-folder',
      workspace_policy: { root: '/exact/workspace-root' },
      model: 'must-hide',
      reasoning_effort: 'must-hide',
      permission_mode: 'must-hide',
      sandbox_mode: 'must-hide',
      profile_config: {
        fields: {
          model: { supported: false },
          reasoningEffort: { supported: false },
          permissionMode: { supported: false },
          sandboxMode: { supported: false },
        },
      },
    },
  });
  const terms = mounted.tree.root.findAllByType('dt').map((node) => node.children.join(''));
  assert.equal(terms.includes('Model'), false);
  assert.equal(terms.includes('Reasoning Effort'), false);
  assert.equal(terms.includes('Permission Mode/Approval Style'), false);
  assert.equal(terms.includes('Native Sandbox'), false);
  const values = mounted.tree.root.findAllByType('dd').map((node) => node.children.join(''));
  assert.equal(values.includes('/exact/agent-folder'), true);
  assert.equal(values.includes('/exact/workspace-root'), true);
  mounted.tree.unmount();
});

test('normalized no-op rename sends no Host mutation', async () => {
  const mounted = await mount();
  await editName(mounted.tree, '  Baseline Session  ');
  await act(async () => {
    mounted.tree.root.findByType('form').props.onSubmit({ preventDefault: () => undefined });
    await settle();
  });
  assert.equal(
    mounted.requests.some((entry) => entry.path === '/session/rename'),
    false
  );
  mounted.tree.unmount();
});

test('Skills retain ownership gate and include AgentFolder in accepted install payload', async () => {
  const blocked = await mount({
    skillStatus: { installed: true, can_install: true, ownership_marker_valid: false },
  });
  assert.ok(JSON.stringify(blocked.tree.toJSON()).includes('Check the current provider skill folder before updating.'));
  assert.equal(JSON.stringify(blocked.tree.toJSON()).includes('Oysterun skills are installed for this provider.'), false);
  await act(async () => {
    sectionButton(
      blocked.tree,
      'Oysterun Skills',
      'Install/Update Oysterun Skills'
    ).props.onClick();
    await settle();
  });
  assert.equal(
    blocked.requests.some((entry) => entry.path === '/agent/provider-skill-install'),
    false
  );
  blocked.tree.unmount();

  const accepted = await mount({
    status: { cwd: '/legacy/cwd', agent_folder: '/exact/agent-folder' },
    skillStatus: { installed: false, can_install: true },
  });
  await act(async () => {
    sectionButton(
      accepted.tree,
      'Oysterun Skills',
      'Install/Update Oysterun Skills'
    ).props.onClick();
    await settle();
  });
  const install = accepted.requests.find((entry) => entry.path === '/agent/provider-skill-install');
  assert.ok(install);
  assert.equal(JSON.parse(String(install.init?.body)).agent_folder, '/exact/agent-folder');
  accepted.tree.unmount();
});

test('unmounted Profile ignores a late status response before requesting Skills', async () => {
  const pending = deferred<Record<string, unknown>>();
  const mounted = await mount({ statusDeferred: pending });
  await act(async () => {
    mounted.tree.unmount();
    await settle();
  });
  await act(async () => {
    pending.resolve(baseStatus());
    await pending.promise;
    await settle();
  });
  assert.equal(
    mounted.requests.some((entry) => entry.path.startsWith('/agent/provider-skill-status?')),
    false
  );
});


test('Profile subtitle observes its original scoped stream and releases retry/socket on exit', async () => {
  const prior = globalThis.WebSocket;
  const sockets: Array<any> = [];
  const timers = new Map<number, { callback: () => void; delay: number }>();
  let timerId = 0;
  class Stream {
    static CONNECTING = 0;
    readyState = 0;
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    closed = false;
    constructor(public url: string) { sockets.push(this); }
    close() { this.closed = true; this.readyState = 3; this.onclose?.(); }
  }
  Object.assign(globalThis, { WebSocket: Stream });
  const mounted = await mount({ status: { alive: true }, streamWindow: {
    location: { pathname: profilePath, origin: 'http://task.invalid', protocol: 'http:' },
    localStorage: { getItem: () => 'task-token' },
    setTimeout: (callback: () => void, delay: number) => { timers.set(++timerId, { callback, delay }); return timerId; },
    clearTimeout: (id: number) => timers.delete(id),
  } });
  const state = () => mounted.tree.root.find(n => n.type === 'span' && String(n.props.className).startsWith('oysterun-profile-stream-state')).children.join('');
  assert.equal(state(), 'Connecting');
  assert.equal(typeof sockets[0].url, 'string', 'Safari receives a WebSocket URL string');
  const url = new URL(sockets[0].url);
  assert.equal(url.pathname, '/session/stream');
  assert.equal(url.searchParams.get('session_id'), sessionId);
  assert.equal(url.searchParams.get('replay'), 'off');
  await act(async () => { sockets[0].readyState = 1; sockets[0].onopen(); });
  assert.equal(state(), 'Live');
  await act(async () => sockets[0].close());
  assert.equal(state(), 'Disconnected');
  const retry = [...timers.values()].find(t => t.delay === 1500)!;
  await act(async () => retry.callback());
  assert.equal(state(), 'Connecting');
  await act(async () => mounted.tree.unmount());
  assert.equal(sockets[1].closed, true);
  assert.equal(sockets[1].onopen, null);
  assert.equal(sockets[1].onclose, null);
  assert.equal([...timers.values()].filter(t => t.delay === 8000).length, 0);
  Object.assign(globalThis, { WebSocket: prior });
});


test('original Website persistent rows and collapsed Telegram Test Send remain mounted', async () => {
  const mounted = await mount();
  assert.equal(input(mounted.tree, 'oysterun-profile-website-password').props.disabled, true);
  const details = mounted.tree.root.findByProps({className:'oysterun-profile-test-send'});
  assert.equal(details.type, 'details');
  assert.equal(details.props.open, undefined);
  const summary = details.findByType('summary');
  assert.ok(summary.findByProps({ 'data-oysterun-chevron': 'inline' }), 'P818 Test Send uses Type 1 inline chevron');
  assert.equal(summary.findByType('span').children.join(''), 'Test Send');
  const persistent = mounted.tree.root.findAllByProps({className:'oysterun-profile-native-action-stack'})[0].findByType('input');
  assert.equal(persistent.props.checked, true);
  assert.equal(persistent.props.disabled, true);
  assert.equal(mounted.requests.some(e => e.path === '/telegram/test-send'), false);
  await act(async () => { mounted.tree.root.findByProps({id:'oysterun-profile-website-access'}).props.onChange({target:{value:'password'}}); await settle(); });
  assert.equal(input(mounted.tree, 'oysterun-profile-website-password').props.disabled, false);
  mounted.tree.unmount();
});


test('original Workspace Save predicate handles clean, changed, reverted and persistence-only drafts', async () => {
  const mounted = await mount();
  const save = () => sectionButton(mounted.tree, 'Notifications', 'Save');
  assert.equal(save().props.disabled, true);
  await act(async () => { input(mounted.tree, 'oysterun-profile-notifications').props.onChange({target:{checked:false}}); await settle(); });
  assert.equal(save().props.disabled, false);
  await act(async () => { input(mounted.tree, 'oysterun-profile-notifications').props.onChange({target:{checked:true}}); await settle(); });
  assert.equal(save().props.disabled, true);
  await act(async () => { input(mounted.tree, 'oysterun-profile-persist-notifications').props.onChange({target:{checked:true}}); await settle(); });
  assert.equal(save().props.disabled, false);
  assert.equal(mounted.requests.some(e => e.init?.method === 'PATCH'), false);
  mounted.tree.unmount();
});

test('P220 actual Profile editor keeps fifty family emoji on add/save and validates 128/129 graphemes', async () => {
  const family = '👨‍👩‍👧‍👦';
  const mounted = await mount({ status: { tags: [] } });
  const field = () => mounted.tree.root.findByProps({ 'aria-label': 'New Session tag' });
  assert.equal(field().props.maxLength, undefined);
  await typeTag(mounted, family.repeat(50));
  assert.deepEqual(selectedTags(mounted), [family.repeat(50)]);
  await act(async () => { tagsSave(mounted).props.onClick(); await settle(); });
  const request = mounted.requests.find(entry => entry.path === '/session/profile-config' && Object.prototype.hasOwnProperty.call(JSON.parse(String(entry.init?.body || '{}')), 'tags'));
  assert.deepEqual(JSON.parse(String(request?.init?.body)).tags, [family.repeat(50)]);
  for (const unit of ['a', 'e\u0301', family]) {
    await typeTag(mounted, unit.repeat(129));
    assert.equal(field().props.value, unit.repeat(129));
    assert(mounted.tree.root.findAllByProps({ className: 'oysterun-profile-error' }).some(node => node.children.join('').includes('128 visible')));
    const before = selectedTags(mounted).length;
    await typeTag(mounted, unit.repeat(128));
    assert.equal(selectedTags(mounted).length, before + 1);
  }
  mounted.tree.unmount();
});

test('P220 Profile rejects raw control/paste before input sanitization without changing draft', async () => {
  const mounted = await mount();
  const field = () => mounted.tree.root.findByProps({ 'aria-label': 'New Session tag' });
  await act(async () => { field().props.onChange({ target: { value: 'kept' } }); await settle(); });
  for (const kind of ['onPaste', 'onBeforeInput', 'onDrop']) {
    let prevented = false;
    await act(async () => {
      field().props[kind]({ preventDefault: () => { prevented = true; }, nativeEvent: { data: '\n' }, clipboardData: { getData: () => 'bad\nvalue' }, dataTransfer: { getData: () => 'bad\nvalue' } });
      await settle();
    });
    assert.equal(prevented, true); assert.equal(field().props.value, 'kept');
    assert.deepEqual(selectedTags(mounted), ['one', 'two']);
    assert(mounted.tree.root.findAllByProps({ className: 'oysterun-profile-error' }).some(node => node.children.join('').includes('control')));
  }
  mounted.tree.unmount();
});

const telegramEnabledStatus = (runtime: Record<string, unknown>) => ({
  telegram: {
    enabled: true,
    bot_token_configured: true,
    allowed_users_text: '123',
    allowed_users_configured: true,
  },
  telegram_runtime: runtime,
});
const unreachable = {
  status: 'telegram_listener_inactive',
  listening: false,
  listener_count: 0,
  start_failure: {
    reason_class: 'telegram_unreachable',
    retryable: true,
    http_status: null,
    next_retry_at: '2026-10-17T03:04:30.000Z',
    next_retry_number: 2,
  },
};
const timerWindow = { setTimeout: () => 1, clearTimeout: () => undefined };
const textOf = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');
const byClass = (tree: TestRenderer.ReactTestRenderer, className: string) =>
  tree.root.findAll(
    (node) => typeof node.type === 'string' && String(node.props.className || '').split(' ').includes(className)
  );

test('P317 Refresh that does not start the listener shows the real reason, never green success', async () => {
  const mounted = await mount({
    streamWindow: timerWindow,
    status: telegramEnabledStatus({ status: 'telegram_listener_inactive', listening: false }),
    refreshStatus: telegramEnabledStatus(unreachable),
  });
  await act(async () => {
    sectionButton(mounted.tree, 'Telegram', 'Refresh').props.onClick();
    await settle();
  });
  const errors = profileTestNotices.filter((notice) => notice.error).map((notice) => notice.message);
  assert.equal(errors.length, 1);
  assert.match(
    errors[0],
    /^Telegram listener did not start\. Not receiving Telegram messages: cannot reach Telegram \(network error\)\. Retrying automatically at .+ \(attempt 2\)\. Active listeners: 0\.$/
  );
  assert.deepEqual(profileTestNotices.filter((notice) => !notice.error), []);
  const hint = byClass(mounted.tree, 'oysterun-profile-native-warning').map(textOf);
  assert.ok(hint.some((text) => text.startsWith('Not receiving Telegram messages: cannot reach Telegram')));
});

test('P317 Refresh that starts the listener keeps the green success message', async () => {
  const mounted = await mount({
    status: telegramEnabledStatus({ status: 'telegram_listener_inactive', listening: false }),
    refreshStatus: telegramEnabledStatus({ status: 'telegram_listener_active', listening: true, listener_count: 1 }),
  });
  await act(async () => {
    sectionButton(mounted.tree, 'Telegram', 'Refresh').props.onClick();
    await settle();
  });
  assert.deepEqual(profileTestNotices.filter((notice) => !notice.error).map((notice) => notice.message), ['Telegram settings refreshed.']);
  assert.deepEqual(profileTestNotices.filter((notice) => notice.error), []);
});

test('P317 a network failure after restore never says to correct the folder config', async () => {
  const mounted = await mount({
    streamWindow: timerWindow,
    status: telegramEnabledStatus({
      ...unreachable,
      restoration: { status: 'telegram_listener_restore_failed' },
    }),
  });
  const text = mounted.tree.root.findAll((node) => typeof node.type === 'string').map(textOf).join('\n');
  assert.ok(!text.includes('Correct the folder config'));
  assert.ok(text.includes('Not receiving Telegram messages: cannot reach Telegram (network error).'));
});

test('P317 a rejected Bot Token is shown as a setting error that is not retried', async () => {
  const mounted = await mount({
    status: telegramEnabledStatus({
      status: 'telegram_listener_inactive',
      listening: false,
      listener_count: 0,
      start_failure: { reason_class: 'bot_token_rejected', retryable: false, http_status: 401, next_retry_at: null },
    }),
  });
  const hint = byClass(mounted.tree, 'oysterun-profile-native-warning').map(textOf);
  assert.deepEqual(hint, [
    'Not receiving Telegram messages: Telegram rejected the Bot Token (HTTP 401). Not retrying. Correct the Bot Token and select Save. Active listeners: 0.',
  ]);
});

// P343: the folder's Telegram is used by another live Session.
const ownerId = 'session-owner';
const ownerRows = (owner: string | null) => [
  { session_id: sessionId, session_name: 'Baseline Session', telegram_folder_owner_session_id: owner },
  { session_id: ownerId, session_name: 'Folder Owner Session', telegram_folder_owner_session_id: null },
];
const folderOwnedStatus = {
  telegram: { enabled: true, send_tool_messages: false, allowed_users: ['.'], bot_token_configured: true },
  telegram_runtime: {
    status: 'telegram_listener_disabled',
    disabled: true,
    disabled_reason: 'agent_folder_owned_by_another_session',
    owner_session_id: ownerId,
    listener_count: 2,
  },
};
const folderHint = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root.findAll((node) => node.props['data-oysterun-telegram-folder-owner'] !== undefined);

test('P343 folder Telegram owner: toggle checked and locked, plain text names the owner with a link', async () => {
  const mounted = await mount({ status: folderOwnedStatus, sessionRows: ownerRows(ownerId) });
  assert.equal(input(mounted.tree, 'oysterun-profile-telegram-enabled').props.checked, true);
  assert.equal(input(mounted.tree, 'oysterun-profile-telegram-enabled').props.disabled, true);
  assert.equal(sectionButton(mounted.tree, 'Telegram', 'Save').props.disabled, true);
  const [hint] = folderHint(mounted.tree);
  assert.equal(
    textOf(hint),
    'Telegram is used by another session in this folder: Folder Owner Session. Only one session per folder can receive Telegram messages. To use Telegram here, turn it off in that session or stop that session.'
  );
  const section = textOf(mounted.tree.root.find((node) => node.type === 'section' && node.props['data-oysterun-session-surface'] === 'profile'));
  for (const internal of ['Listener disabled', 'listener', 'owner', 'Refresh this session to take over', 'Active listeners', 'Telegram is active in another live session'])
    assert.equal(section.includes(internal), false, internal);
  const link = hint.find((node) => node.type === 'a');
  assert.equal(link.props.href, `/app/sessions/${ownerId}/chat`);
  await act(async () => {
    link.props.onClick({ preventDefault() {} });
    await settle();
  });
  assert.equal(mounted.router.state.location.pathname, `/app/sessions/${ownerId}/chat`);
  mounted.tree.unmount();
});

test('P343 the owner turns Telegram off: the open Profile follows without a reload', async () => {
  const mounted = await mount({ status: folderOwnedStatus, sessionRows: ownerRows(ownerId) });
  const statusReads = () => mounted.requests.filter((entry) => entry.path.startsWith('/session/status?')).length;
  const before = statusReads();
  mounted.setStatus({
    telegram: { enabled: false, send_tool_messages: false, allowed_users: ['.'], bot_token_configured: true },
    telegram_runtime: { status: 'telegram_listener_inactive', listening: false, listener_count: 1 },
  });
  await act(async () => {
    mounted.emitRows(ownerRows(null));
    await settle();
    await settle();
  });
  assert.equal(statusReads(), before + 1, 'the row change re-reads the Profile once');
  assert.equal(input(mounted.tree, 'oysterun-profile-telegram-enabled').props.checked, false);
  assert.equal(input(mounted.tree, 'oysterun-profile-telegram-enabled').props.disabled, false);
  // P534 (Owner D4 A): unlocked, Save follows the shared rule and waits for a change.
  assert.equal(sectionButton(mounted.tree, 'Telegram', 'Save').props.disabled, true);
  await act(async () => {
    input(mounted.tree, 'oysterun-profile-telegram-enabled').props.onChange({ target: { checked: true } });
    await settle();
  });
  assert.equal(sectionButton(mounted.tree, 'Telegram', 'Save').props.disabled, false);
  assert.equal(folderHint(mounted.tree).length, 0);
  // An unrelated collection update does not re-read.
  await act(async () => {
    mounted.emitRows(ownerRows(null));
    await settle();
  });
  assert.equal(statusReads(), before + 1);
  mounted.tree.unmount();
});

// P343 reverse case: this Session's own Telegram is off and another Session in the folder turns it on.
test('P343 reverse: own Telegram off, another Session takes the folder: locked checked, then own value returns', async () => {
  const ownOff = { enabled: false, send_tool_messages: false, allowed_users: ['.'], bot_token_configured: true };
  const mounted = await mount({
    status: {
      telegram: ownOff,
      telegram_runtime: { ...folderOwnedStatus.telegram_runtime, display_only: true, listener_count: 1 },
    },
    sessionRows: ownerRows(ownerId),
  });
  assert.equal(input(mounted.tree, 'oysterun-profile-telegram-enabled').props.checked, true);
  assert.equal(input(mounted.tree, 'oysterun-profile-telegram-enabled').props.disabled, true);
  assert.equal(sectionButton(mounted.tree, 'Telegram', 'Save').props.disabled, true);
  assert.equal(
    textOf(folderHint(mounted.tree)[0]),
    'Telegram is used by another session in this folder: Folder Owner Session. Only one session per folder can receive Telegram messages. To use Telegram here, turn it off in that session or stop that session.'
  );
  mounted.setStatus({ telegram: ownOff, telegram_runtime: { status: 'telegram_listener_inactive', listening: false, listener_count: 0 } });
  await act(async () => {
    mounted.emitRows(ownerRows(null));
    await settle();
    await settle();
  });
  assert.equal(input(mounted.tree, 'oysterun-profile-telegram-enabled').props.checked, false);
  assert.equal(input(mounted.tree, 'oysterun-profile-telegram-enabled').props.disabled, false);
  assert.equal(folderHint(mounted.tree).length, 0);
  mounted.tree.unmount();
});

test('P343 bot used in another folder keeps its existing text', async () => {
  const mounted = await mount({
    status: { telegram_runtime: { disabled: true, disabled_reason: 'bot_identity_owned_by_another_session', owner_session_id: ownerId, listener_count: 2 } },
    sessionRows: ownerRows(null),
  });
  assert.equal(folderHint(mounted.tree).length, 0);
  const section = textOf(mounted.tree.root.find((node) => node.type === 'section' && node.props['data-oysterun-session-surface'] === 'profile'));
  assert.ok(section.includes('Listener disabled: this Telegram bot identity is owned by another live session.'));
  assert.ok(section.includes('Telegram is active in another live session.'));
  assert.equal(input(mounted.tree, 'oysterun-profile-telegram-enabled').props.disabled, true);
  mounted.tree.unmount();
});

test('P343 inside the Session shell the owner link opens that Session through the switcher transition', async () => {
  const selected: string[] = [];
  const mounted = await mount({
    status: folderOwnedStatus,
    sessionRows: ownerRows(ownerId),
    selectSession: (id) => selected.push(id),
  });
  const link = folderHint(mounted.tree)[0].find((node) => node.type === 'a');
  await act(async () => {
    link.props.onClick({ preventDefault() {} });
    await settle();
  });
  assert.deepEqual(selected, [ownerId]);
  assert.equal(mounted.router.state.location.pathname, profilePath, 'no bare route change');
  mounted.tree.unmount();
});


test('P495: the Runtime row shows the product name of every provider, never its id', async () => {
  for (const [provider, name] of [
    ['agy', 'Antigravity'],
    ['xai', 'Grok'],
    ['claude', 'Claude'],
    ['codex', 'Codex'],
  ]) {
    const mounted = await mount({ status: { provider } });
    const rows = mounted.tree.root.findAll((node) => node.type === 'dl');
    const runtimeRow = rows
      .map((row) => row.findAll((node) => node.type === 'dt' || node.type === 'dd').map((node) => node.children.join('')))
      .find((cells) => cells.includes('Runtime'));
    assert.ok(runtimeRow, `Runtime row for ${provider}`);
    const value = runtimeRow[runtimeRow.indexOf('Runtime') + 1];
    assert.equal(value, name, `${provider} shows ${name}`);
    act(() => mounted.tree.unmount());
  }
});

// P534 (Owner D5 A, 2026-11-14): Session Profile blocks follow Session Setup's order.
test('P534 Profile block order: Identity, Tags, Workspace Policy, Provider Runtime, Skills, Website, Telegram', async () => {
  const mounted = await mount();
  const headings = mounted.tree.root
    .findAll((node) => node.type === 'h2')
    .map((node) => node.children.join(''));
  assert.deepEqual(headings, [
    'Session Identity',
    'Session Tags',
    'Notifications',
    'Workspace Policy',
    'Provider Runtime',
    'Oysterun Skills',
    'Website Access',
    'Telegram',
  ]);
  mounted.tree.unmount();
});

// P534 (Owner D5 A, design v7): Runtime as text, Permission Mode as a disabled select, no
// "Fixed to …" line and no "Restart required" in the title.
test('P534 Provider Runtime shows Permission Mode as a disabled select without a Fixed line', async () => {
  const mounted = await mount({
    status: { provider: 'claude', permission_mode: 'bypassPermissions', model: 'opus', reasoning_effort: 'high' },
  });
  const permission = mounted.tree.root.find(
    (node) => node.type === 'select' && node.props['data-oysterun-profile-permission'] === 'true'
  );
  assert.equal(permission.props.disabled, true);
  assert.equal(permission.findByType('option').children.join(''), 'Approve everything');
  const text = JSON.stringify(mounted.tree.toJSON());
  assert.doesNotMatch(text, /Fixed to|Restart required/);
  mounted.tree.unmount();
});

// P534 (Owner D4 A): Website and Telegram Save follow the shared rule.
test('P534 Website Save is enabled only while a value differs from the saved one', async () => {
  const mounted = await mount();
  const websiteSave = () => sectionButton(mounted.tree, 'Website Access', 'Save');
  assert.equal(websiteSave().props.disabled, true, 'nothing changed');
  await act(async () => {
    input(mounted.tree, 'oysterun-profile-website-enabled').props.onChange({ target: { checked: true } });
    await settle();
  });
  assert.equal(websiteSave().props.disabled, false, 'Enabled changed');
  await act(async () => {
    input(mounted.tree, 'oysterun-profile-website-enabled').props.onChange({ target: { checked: false } });
    await settle();
  });
  assert.equal(websiteSave().props.disabled, true, 'changed back');
  mounted.tree.unmount();
});

test('P534 Telegram Save is enabled only by a change or the folder tick', async () => {
  const mounted = await mount();
  const telegramSave = () => sectionButton(mounted.tree, 'Telegram', 'Save');
  assert.equal(input(mounted.tree, 'oysterun-profile-telegram-persist').props.checked, false);
  assert.equal(telegramSave().props.disabled, true, 'nothing changed');
  await act(async () => {
    input(mounted.tree, 'oysterun-profile-telegram-tools').props.onChange({ target: { checked: true } });
    await settle();
  });
  assert.equal(telegramSave().props.disabled, false, 'Send tool activity changed');
  await act(async () => {
    input(mounted.tree, 'oysterun-profile-telegram-tools').props.onChange({ target: { checked: false } });
    await settle();
  });
  assert.equal(telegramSave().props.disabled, true, 'changed back');
  await act(async () => {
    input(mounted.tree, 'oysterun-profile-telegram-persist').props.onChange({ target: { checked: true } });
    await settle();
  });
  assert.equal(telegramSave().props.disabled, false, 'folder tick alone');
  mounted.tree.unmount();
});

test('P875 fix-r2: /session/rename rejects wrong session_id, missing session_id, empty session_name, and empty HTTP 200 + 503 readback while keeping draft and guard', async () => {
  const malformedResponses: Array<{ label: string; response: unknown; statusFailures?: number }> = [
    { label: 'wrong session_id', response: { session_id: 'other-session', session_name: 'Draft Name' } },
    { label: 'missing session_id', response: { session_name: 'Draft Name' } },
    { label: 'blank session_name', response: { session_id: sessionId, session_name: '   ' } },
    { label: 'empty object + 503 readback', response: {}, statusFailures: 1 },
  ];

  for (const entry of malformedResponses) {
    const mounted = await mount({
      renameResponse: entry.response,
      statusFailures: 0,
    });
    await editName(mounted.tree, 'Draft Name');
    // Simulate follow-up status failure after bad rename ack for the empty object case.
    if (entry.statusFailures) {
      const origRequest = (globalThis as any).__p273ProfileTestRuntime.request;
      (globalThis as any).__p273ProfileTestRuntime.request = async (reqPath: string, init?: ProfileTestRequestInit) => {
        if (reqPath.startsWith('/session/status?')) throw new Error('status 503 unavailable');
        return origRequest(reqPath, init);
      };
    }
    await act(async () => {
      mounted.tree.root.findByType('form').props.onSubmit({ preventDefault: () => undefined });
      await settle();
    });

    assert.equal(
      input(mounted.tree, 'oysterun-profile-session-name').props.value,
      'Draft Name',
      `${entry.label}: draft must be preserved`
    );
    assert.equal(
      mounted.tree.root.findByType('form').findByProps({ type: 'submit' }).props.disabled,
      false,
      `${entry.label}: Save must stay enabled`
    );
    assert.equal(
      profileTestNotices.some(
        (notice) =>
          notice.error === true &&
          notice.message.includes("Couldn't confirm that the session was renamed. Try again.")
      ),
      true,
      `${entry.label}: must show P449 error notice`
    );
    assert.equal(
      profileTestNotices.some((notice) => !notice.error && notice.message.includes('Renamed session')),
      false,
      `${entry.label}: must NOT show success notice`
    );

    await act(async () => {
      button(mounted.tree, 'Return to Chat').props.onClick();
      await settle();
    });
    await answerGuard(mounted.tree, false);
    assert.equal(
      mounted.router.state.location.pathname,
      profilePath,
      `${entry.label}: unsaved-changes guard must remain active`
    );
    mounted.tree.unmount();
  }
});
