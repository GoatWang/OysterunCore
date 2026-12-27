/**
 * P875 Stage 1 Frozen Before/After Proof Script (Owner 2026-12-27 Mandate + P878 Dual-useBlocker).
 *
 * Byte-identical between BEFORE (unmodified beta 44187fa3) and AFTER (minimal surgical fix):
 *   1. Dual-readback race after rename (general sync GET #2 completes before save-triggered GET #1)
 *   2. Revert to original / whitespace-equivalent value (+ empty invalid negative control)
 *   3. Positive control: mixed unsaved Notifications preserved & still blocks under dual-readback race
 *   4. In-flight newer edit ('Later') preserved when earlier rename GET returns ('New') & still blocks
 *   5. Dual-useBlocker responsive resize (desktop -> mobile & mobile -> desktop router swap, P878 finding)
 *   6. Dual-useBlocker cross-session navigation with & without unsaved draft (single prompt + transition handoff)
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const repoRoot = path.resolve(import.meta.dirname, '..');
const webChat = path.join(repoRoot, 'dev/client/web-chat');
const require = createRequire(path.join(webChat, 'package.json'));
const { build } = require('esbuild');

const hasCoordinator = existsSync(
  path.join(webChat, 'src/oysterun/OysterunNavigationBlocker.tsx')
);

const outputRoot = mkdtempSync(path.join(tmpdir(), 'oysterun-p875-before-after-'));
symlinkSync(path.join(webChat, 'node_modules'), path.join(outputRoot, 'node_modules'), 'dir');

const entrySource = `
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from 'react-router-dom';
import { ProfileSurface } from ${JSON.stringify(path.join(webChat, 'src/oysterun/surfaces/profile/ProfileSurface.tsx'))};
import {
  p506SettingsResync,
  profileTestNotices,
} from ${JSON.stringify(path.join(webChat, 'src/oysterun/surfaces/profile/ProfileSurface.test-support.tsx'))};
import { shouldBlockSessionHistoryTransition } from ${JSON.stringify(path.join(repoRoot, 'dev/client/connectivity/session-transition-state.mjs'))};
import {
  CoordinatedRoot,
  useTransitionGuard,
  COORDINATED_MODE,
} from 'p875-blocker-adapter';

const sessionId = 'session-1';
const profilePath = '/app/sessions/' + sessionId + '/profile';
const chatPath = '/app/sessions/' + sessionId + '/chat';
const otherChatPath = '/app/sessions/other/chat';

const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
};

const step = async (fn) => {
  await act(async () => {
    await fn();
    await settle();
  });
};

const deferred = () => {
  let resolve;
  const promise = new Promise((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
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

const findInput = (tree, id) =>
  tree.root.find((n) => typeof n.type === 'string' && n.props.id === id);

const findButton = (tree, label) =>
  tree.root.find(
    (n) =>
      n.type === 'button' &&
      (n.props['aria-label'] === label ||
        (Array.isArray(n.children) ? n.children.join('') : String(n.props.children ?? '')) === label)
  );

const hasUnsavedDialog = (tree) =>
  tree.root
    .findAllByProps({ role: 'dialog' })
    .some((d) => d.findAllByType('h2').some((h) => h.children.join('') === 'Unsaved changes'));

const answerDialog = async (tree, leave = false) => {
  const dialog = tree.root.findByProps({ role: 'dialog' });
  const btn = dialog
    .findAllByType('button')
    .find((n) => n.props.children === (leave ? 'Leave without Saving' : 'Stay on Page'));
  assert.ok(btn, 'expected Unsaved changes dialog button');
  await step(() => btn.props.onClick());
};

const setupRuntime = (overrides = {}) => {
  profileTestNotices.length = 0;
  let status = { ...baseStatus(), ...(overrides.status ?? {}) };
  const requests = [];
  const runtime = {
    chatPath,
    sessionRows: [],
    async request(reqPath, init) {
      requests.push({ path: reqPath, init });
      if (overrides.onRequest) {
        const custom = await overrides.onRequest(reqPath, init, {
          getStatus: () => status,
          setStatus: (patch) => {
            status = { ...status, ...patch };
          },
          defaultRequest: () => defaultRequest(reqPath, init),
        });
        if (custom !== undefined) return custom;
      }
      return defaultRequest(reqPath, init);
    },
  };
  const defaultRequest = async (reqPath, init) => {
    if (reqPath.startsWith('/session/status?')) return { ...status };
    if (reqPath.startsWith('/agent/provider-skill-status?')) {
      return { installed: true, can_install: true };
    }
    if (reqPath === '/sessions/tags/recent') return { tags: [] };
    if (reqPath === '/session/rename') {
      const body = JSON.parse(String(init?.body || '{}'));
      status = { ...status, session_name: body.session_name };
      return {
        session_id: sessionId,
        session_name: body.session_name,
        current_session_only: true,
        config_mutated: false,
      };
    }
    throw new Error('Unexpected mock request: ' + reqPath);
  };
  Object.assign(globalThis, {
    window: {
      addEventListener() {},
      removeEventListener() {},
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      location: { pathname: profilePath },
    },
    __p273ProfileTestRuntime: runtime,
  });
  return {
    runtime,
    requests,
    getStatus: () => status,
  };
};

const mountStandaloneProfile = async (overrides = {}) => {
  const ctx = setupRuntime(overrides);
  const router = createMemoryRouter(
    [
      { path: chatPath, element: <div data-testid="chat-page">Chat</div> },
      { path: profilePath, element: <ProfileSurface /> },
      { path: otherChatPath, element: <div data-testid="other-chat">Other</div> },
    ],
    { initialEntries: [chatPath, profilePath], initialIndex: 1 }
  );
  let tree;
  await step(() => {
    tree = TestRenderer.create(<RouterProvider router={router} />);
  });
  return { ...ctx, router, tree };
};

console.log(JSON.stringify({ event: 'p875_stage1_mode', coordinated_mode: COORDINATED_MODE }));

test('Case 1 (Owner mandate): dual-readback race after rename clears dirty across arrow, POP, and switch', async () => {
  const observations = {};
  for (const leaveMode of ['arrow', 'pop', 'switch']) {
    let postDone = false;
    let postStatusReads = 0;
    const holdSaveRead = deferred();
    const saveReadStarted = deferred();

    const m = await mountStandaloneProfile({
      async onRequest(reqPath, init, helpers) {
        if (reqPath === '/session/rename') {
          const res = await helpers.defaultRequest();
          postDone = true;
          return res;
        }
        if (postDone && reqPath.startsWith('/session/status?')) {
          postStatusReads += 1;
          if (postStatusReads === 1) {
            saveReadStarted.resolve();
            await holdSaveRead.promise;
          }
          return helpers.defaultRequest();
        }
        return undefined;
      },
    });

    await step(() => {
      findInput(m.tree, 'oysterun-profile-session-name').props.onChange({
        target: { value: 'New' },
      });
    });

    // Click Save (submit form) -> POST /session/rename completes, GET #1 held.
    await step(() => {
      m.tree.root.findByType('form').props.onSubmit({ preventDefault() {} });
    });
    await saveReadStarted.promise;

    // General sync GET #2 fires and completes FIRST with 'New'.
    await step(() => {
      p506SettingsResync.reload();
    });
    // Now release save-triggered GET #1 (also returning 'New').
    await step(() => {
      holdSaveRead.resolve();
    });

    const title = m.tree.root.findByType('header').findAllByType('strong')[0].children.join('');
    const inputValue = findInput(m.tree, 'oysterun-profile-session-name').props.value;
    const saveDisabled = m.tree.root.findByType('form').findByProps({ type: 'submit' }).props.disabled;
    const hasNotice = profileTestNotices.some((n) => n.message.includes('Renamed session to New.'));

    assert.equal(title, 'New');
    assert.equal(inputValue, 'New');
    assert.equal(saveDisabled, true);
    assert.equal(hasNotice, true);
    assert.equal(postStatusReads, 2);

    if (leaveMode === 'arrow') {
      await step(() => findButton(m.tree, 'Return to Chat').props.onClick());
    } else if (leaveMode === 'pop') {
      await step(() => m.router.navigate(-1));
    } else {
      await step(() => m.router.navigate(otherChatPath));
    }

    const blocked = hasUnsavedDialog(m.tree);
    const landedPath = m.router.state.location.pathname;
    observations[leaveMode] = {
      title,
      inputValue,
      saveDisabled,
      hasNotice,
      postStatusReads,
      blocked,
      landedPath,
    };

    if (blocked) await answerDialog(m.tree, false);
    await step(() => m.tree.unmount());
  }

  console.log(JSON.stringify({ case: 'case1_dual_readback_race', observations }));
  for (const [mode, obs] of Object.entries(observations)) {
    assert.equal(
      obs.blocked,
      false,
      'Expected NO false Unsaved changes dialog after dual-readback rename on ' + mode
    );
    const expectedPath = mode === 'switch' ? otherChatPath : chatPath;
    assert.equal(obs.landedPath, expectedPath);
  }
});

test('Case 2 (Owner mandate): revert to original or whitespace-equivalent does not warn; empty still warns', async () => {
  const results = {};

  // 2a: edit -> revert to exact original
  {
    const m = await mountStandaloneProfile();
    await step(() =>
      findInput(m.tree, 'oysterun-profile-session-name').props.onChange({
        target: { value: 'Changed' },
      })
    );
    await step(() =>
      findInput(m.tree, 'oysterun-profile-session-name').props.onChange({
        target: { value: 'Baseline Session' },
      })
    );
    await step(() => findButton(m.tree, 'Return to Chat').props.onClick());
    results.exact_revert_blocked = hasUnsavedDialog(m.tree);
    results.exact_revert_path = m.router.state.location.pathname;
    if (results.exact_revert_blocked) await answerDialog(m.tree, false);
    await step(() => m.tree.unmount());
  }

  // 2b: trailing whitespace equivalent to saved trimmed name
  {
    const m = await mountStandaloneProfile();
    await step(() =>
      findInput(m.tree, 'oysterun-profile-session-name').props.onChange({
        target: { value: 'Baseline Session ' },
      })
    );
    await step(() => m.router.navigate(-1));
    results.whitespace_equiv_blocked = hasUnsavedDialog(m.tree);
    results.whitespace_equiv_path = m.router.state.location.pathname;
    if (results.whitespace_equiv_blocked) await answerDialog(m.tree, false);
    await step(() => m.tree.unmount());
  }

  // 2c: empty invalid draft -> Save disabled AND leave STILL warns
  {
    const m = await mountStandaloneProfile();
    await step(() =>
      findInput(m.tree, 'oysterun-profile-session-name').props.onChange({
        target: { value: '   ' },
      })
    );
    results.empty_save_disabled =
      m.tree.root.findByType('form').findByProps({ type: 'submit' }).props.disabled;
    await step(() => findButton(m.tree, 'Return to Chat').props.onClick());
    results.empty_blocked = hasUnsavedDialog(m.tree);
    results.empty_path = m.router.state.location.pathname;
    if (results.empty_blocked) await answerDialog(m.tree, false);
    await step(() => m.tree.unmount());
  }

  console.log(JSON.stringify({ case: 'case2_revert_and_whitespace', results }));
  assert.equal(results.exact_revert_blocked, false, 'Reverting to exact original must not warn');
  assert.equal(results.exact_revert_path, chatPath);
  assert.equal(results.whitespace_equiv_blocked, false, 'Trailing whitespace equivalent must not warn');
  assert.equal(results.whitespace_equiv_path, chatPath);
  assert.equal(results.empty_save_disabled, true, 'Empty name must keep Save disabled');
  assert.equal(results.empty_blocked, true, 'Empty/invalid name edit must still warn on leave');
  assert.equal(results.empty_path, profilePath);
});

test('Case 3 (Positive control): unsaved Notifications draft still triggers Unsaved changes after dual-readback rename', async () => {
  let postDone = false;
  let postStatusReads = 0;
  const holdSaveRead = deferred();
  const saveReadStarted = deferred();

  const m = await mountStandaloneProfile({
    async onRequest(reqPath, init, helpers) {
      if (reqPath === '/session/rename') {
        const res = await helpers.defaultRequest();
        postDone = true;
        return res;
      }
      if (postDone && reqPath.startsWith('/session/status?')) {
        postStatusReads += 1;
        if (postStatusReads === 1) {
          saveReadStarted.resolve();
          await holdSaveRead.promise;
        }
        return helpers.defaultRequest();
      }
      return undefined;
    },
  });

  await step(() =>
    findInput(m.tree, 'oysterun-profile-notifications').props.onChange({
      target: { checked: false },
    })
  );
  await step(() =>
    findInput(m.tree, 'oysterun-profile-session-name').props.onChange({
      target: { value: 'New' },
    })
  );
  await step(() => {
    m.tree.root.findByType('form').props.onSubmit({ preventDefault() {} });
  });
  await saveReadStarted.promise;
  await step(() => p506SettingsResync.reload());
  await step(() => holdSaveRead.resolve());

  const notifCheckedAfterSave = findInput(m.tree, 'oysterun-profile-notifications').props.checked;
  await step(() => findButton(m.tree, 'Return to Chat').props.onClick());
  const blocked = hasUnsavedDialog(m.tree);
  if (blocked) await answerDialog(m.tree, false);
  const notifCheckedAfterStay = findInput(m.tree, 'oysterun-profile-notifications').props.checked;
  const stayedPath = m.router.state.location.pathname;
  await step(() => m.tree.unmount());

  console.log(
    JSON.stringify({
      case: 'case3_positive_control_mixed',
      notifCheckedAfterSave,
      blocked,
      notifCheckedAfterStay,
      stayedPath,
    })
  );
  assert.equal(notifCheckedAfterSave, false);
  assert.equal(blocked, true, 'Unsaved Notifications must still trigger Unsaved changes');
  assert.equal(notifCheckedAfterStay, false, 'Stay on Page must preserve unsaved Notifications');
  assert.equal(stayedPath, profilePath);
});

test('Case 4 (In-flight newer edit): typing Later while New rename GET is pending preserves Later and warns', async () => {
  let postDone = false;
  let postStatusReads = 0;
  const holdSaveRead = deferred();
  const saveReadStarted = deferred();

  const m = await mountStandaloneProfile({
    async onRequest(reqPath, init, helpers) {
      if (reqPath === '/session/rename') {
        const res = await helpers.defaultRequest();
        postDone = true;
        return res;
      }
      if (postDone && reqPath.startsWith('/session/status?')) {
        postStatusReads += 1;
        if (postStatusReads === 1) {
          saveReadStarted.resolve();
          await holdSaveRead.promise;
        }
        return helpers.defaultRequest();
      }
      return undefined;
    },
  });

  await step(() =>
    findInput(m.tree, 'oysterun-profile-session-name').props.onChange({
      target: { value: 'New' },
    })
  );
  await step(() => {
    m.tree.root.findByType('form').props.onSubmit({ preventDefault() {} });
  });
  await saveReadStarted.promise;

  // User types a newer edit while save-triggered GET #1 is still in flight.
  await step(() =>
    findInput(m.tree, 'oysterun-profile-session-name').props.onChange({
      target: { value: 'Later' },
    })
  );
  await step(() => holdSaveRead.resolve());

  const inputAfterGet = findInput(m.tree, 'oysterun-profile-session-name').props.value;
  await step(() => findButton(m.tree, 'Return to Chat').props.onClick());
  const blocked = hasUnsavedDialog(m.tree);
  if (blocked) await answerDialog(m.tree, false);
  await step(() => m.tree.unmount());

  console.log(
    JSON.stringify({
      case: 'case4_inflight_newer_edit',
      inputAfterGet,
      blocked,
    })
  );
  assert.equal(inputAfterGet, 'Later', 'In-flight GET must not overwrite newer user edit');
  assert.equal(blocked, true, 'Unsaved newer edit Later must still trigger Unsaved changes');
});

test('Case 5 (P878 finding): dual-useBlocker responsive resize (desktop -> mobile & mobile -> desktop) preserves draft guard', async () => {
  setupRuntime();
  let transitionCalls = 0;

  function ClientRootShell() {
    const location = useLocation();
    useTransitionGuard(
      ({ nextLocation }) =>
        shouldBlockSessionHistoryTransition({
          committedSessionId: sessionId,
          currentPathname: location.pathname,
          currentSearch: location.search,
          nextPathname: nextLocation.pathname,
          nextSearch: nextLocation.search,
        }),
      ({ commit }) => {
        transitionCalls += 1;
        commit();
      }
    );
    return <Outlet />;
  }

  const makeRouterForLayout = (initialEntries, initialIndex) =>
    createMemoryRouter(
      [
        {
          element: (
            <CoordinatedRoot>
              <Outlet />
            </CoordinatedRoot>
          ),
          children: [
            {
              element: <ClientRootShell />,
              children: [
                { path: chatPath, element: <div data-testid="chat-page">Chat</div> },
                { path: profilePath, element: <ProfileSurface /> },
                { path: otherChatPath, element: <div data-testid="other-chat">Other</div> },
              ],
            },
          ],
        },
      ],
      { initialEntries, initialIndex }
    );

  // Step 1: Desktop layout — start on Chat so ClientRoot mounts FIRST, then navigate to Profile.
  const desktopRouter = makeRouterForLayout([chatPath], 0);
  let tree;
  await step(() => {
    tree = TestRenderer.create(<RouterProvider router={desktopRouter} />);
  });
  await step(() => desktopRouter.navigate(profilePath));

  // Verify guard works on desktop BEFORE resize.
  await step(() =>
    findInput(tree, 'oysterun-profile-session-name').props.onChange({
      target: { value: 'Draft Before Resize' },
    })
  );
  await step(() => findButton(tree, 'Return to Chat').props.onClick());
  const blockedBeforeResize = hasUnsavedDialog(tree);
  assert.equal(blockedBeforeResize, true, 'Desktop before resize should block');
  await answerDialog(tree, false);

  // Step 2: Simulate App.tsx:40 desktop -> mobile resize (new router instance passed to RouterProvider).
  const mobileRouter = makeRouterForLayout([chatPath, profilePath], 1);
  await step(() => {
    tree.update(<RouterProvider router={mobileRouter} />);
  });
  const valueAfterDesktopToMobile = findInput(tree, 'oysterun-profile-session-name').props.value;
  await step(() =>
    findInput(tree, 'oysterun-profile-session-name').props.onChange({
      target: { value: 'Preserve 878' },
    })
  );
  await step(() => findButton(tree, 'Return to Chat').props.onClick());
  const blockedAfterDesktopToMobile = hasUnsavedDialog(tree);
  const pathAfterDesktopToMobile = mobileRouter.state.location.pathname;
  let valueAfterStayMobile = null;
  if (blockedAfterDesktopToMobile) {
    await answerDialog(tree, false);
    valueAfterStayMobile = findInput(tree, 'oysterun-profile-session-name').props.value;
  }

  // Step 3: If still on Profile, also test reverse resize mobile -> desktop!
  let blockedAfterMobileToDesktop = null;
  let pathAfterMobileToDesktopLeave = null;
  if (blockedAfterDesktopToMobile) {
    const desktopRouter2 = makeRouterForLayout([chatPath, profilePath], 1);
    await step(() => {
      tree.update(<RouterProvider router={desktopRouter2} />);
    });
    await step(() => findButton(tree, 'Return to Chat').props.onClick());
    blockedAfterMobileToDesktop = hasUnsavedDialog(tree);
    if (blockedAfterMobileToDesktop) {
      await answerDialog(tree, true);
    }
    pathAfterMobileToDesktopLeave = desktopRouter2.state.location.pathname;
  }

  await step(() => tree.unmount());

  console.log(
    JSON.stringify({
      case: 'case5_dual_useblocker_responsive_resize',
      coordinated_mode: COORDINATED_MODE,
      blockedBeforeResize,
      valueAfterDesktopToMobile,
      blockedAfterDesktopToMobile,
      pathAfterDesktopToMobile,
      valueAfterStayMobile,
      blockedAfterMobileToDesktop,
      pathAfterMobileToDesktopLeave,
      transitionCalls,
    })
  );
  assert.equal(
    blockedAfterDesktopToMobile,
    true,
    'desktop -> mobile resize must NOT bypass Profile unsaved-changes guard'
  );
  assert.equal(pathAfterDesktopToMobile, profilePath);
  assert.equal(valueAfterStayMobile, 'Preserve 878');
  assert.equal(
    blockedAfterMobileToDesktop,
    true,
    'mobile -> desktop resize must NOT bypass Profile unsaved-changes guard'
  );
  assert.equal(pathAfterMobileToDesktopLeave, chatPath);
});

test('Case 6 (Dual-useBlocker cross-session): single Unsaved changes prompt + transition handoff', async () => {
  setupRuntime();
  let transitionCalls = 0;

  function ClientRootShell() {
    const location = useLocation();
    useTransitionGuard(
      ({ nextLocation }) =>
        shouldBlockSessionHistoryTransition({
          committedSessionId: sessionId,
          currentPathname: location.pathname,
          currentSearch: location.search,
          nextPathname: nextLocation.pathname,
          nextSearch: nextLocation.search,
        }),
      ({ commit }) => {
        transitionCalls += 1;
        commit();
      }
    );
    return <Outlet />;
  }

  // Same-commit mount directly at profilePath (child effect before parent effect!).
  const router = createMemoryRouter(
    [
      {
        element: (
          <CoordinatedRoot>
            <Outlet />
          </CoordinatedRoot>
        ),
        children: [
          {
            element: <ClientRootShell />,
            children: [
              { path: chatPath, element: <div data-testid="chat-page">Chat</div> },
              { path: profilePath, element: <ProfileSurface /> },
              { path: otherChatPath, element: <div data-testid="other-chat">Other</div> },
            ],
          },
        ],
      },
    ],
    { initialEntries: [profilePath], initialIndex: 0 }
  );

  let tree;
  await step(() => {
    tree = TestRenderer.create(<RouterProvider router={router} />);
  });

  // 6a: With unsaved draft, cross-session nav shows Unsaved changes first; Stay does not transition.
  await step(() =>
    findInput(tree, 'oysterun-profile-session-name').props.onChange({
      target: { value: 'Cross Draft' },
    })
  );
  await step(() => router.navigate(otherChatPath));
  const blockedCrossWithDraft = hasUnsavedDialog(tree);
  const transitionsOnBlock = transitionCalls;
  if (blockedCrossWithDraft) {
    await answerDialog(tree, false);
  }
  const transitionsAfterStay = transitionCalls;

  // Now navigate again and choose Leave without Saving -> chains into transition guard and reaches otherChatPath.
  let transitionsAfterLeave = transitionCalls;
  let pathAfterLeave = router.state.location.pathname;
  if (blockedCrossWithDraft) {
    await step(() => router.navigate(otherChatPath));
    assert.equal(hasUnsavedDialog(tree), true);
    await answerDialog(tree, true);
    transitionsAfterLeave = transitionCalls;
    pathAfterLeave = router.state.location.pathname;
  }
  await step(() => tree.unmount());

  // 6b: Clean Profile (no unsaved draft) navigating cross-session triggers transition guard with 0 dialogs.
  transitionCalls = 0;
  const routerClean = createMemoryRouter(
    [
      {
        element: (
          <CoordinatedRoot>
            <Outlet />
          </CoordinatedRoot>
        ),
        children: [
          {
            element: <ClientRootShell />,
            children: [
              { path: chatPath, element: <div data-testid="chat-page">Chat</div> },
              { path: profilePath, element: <ProfileSurface /> },
              { path: otherChatPath, element: <div data-testid="other-chat">Other</div> },
            ],
          },
        ],
      },
    ],
    { initialEntries: [chatPath], initialIndex: 0 }
  );
  let treeClean;
  await step(() => {
    treeClean = TestRenderer.create(<RouterProvider router={routerClean} />);
  });
  await step(() => routerClean.navigate(profilePath));
  await step(() => routerClean.navigate(otherChatPath));
  const cleanDialogShown = hasUnsavedDialog(treeClean);
  const cleanTransitionCalls = transitionCalls;
  const cleanLandedPath = routerClean.state.location.pathname;
  await step(() => treeClean.unmount());

  console.log(
    JSON.stringify({
      case: 'case6_dual_useblocker_cross_session',
      coordinated_mode: COORDINATED_MODE,
      blockedCrossWithDraft,
      transitionsOnBlock,
      transitionsAfterStay,
      transitionsAfterLeave,
      pathAfterLeave,
      cleanDialogShown,
      cleanTransitionCalls,
      cleanLandedPath,
    })
  );
  assert.equal(blockedCrossWithDraft, true, 'Cross-session with draft must ask Unsaved changes');
  assert.equal(transitionsOnBlock, 0, 'Transition must not run before user chooses Leave');
  assert.equal(transitionsAfterStay, 0, 'Stay on Page must not run transition');
  assert.equal(transitionsAfterLeave, 1, 'Leave without Saving must hand off to transition guard');
  assert.equal(pathAfterLeave, otherChatPath);
  assert.equal(cleanDialogShown, false, 'Clean Profile cross-session must not show Unsaved changes');
  assert.equal(cleanTransitionCalls, 1, 'Clean Profile cross-session must still invoke transition guard');
  assert.equal(cleanLandedPath, otherChatPath);
});
`;

const adapterSource = hasCoordinator
  ? `
import React from 'react';
import {
  OysterunNavigationBlockerHost,
  useOysterunTransitionBlocker,
} from ${JSON.stringify(path.join(webChat, 'src/oysterun/OysterunNavigationBlocker.tsx'))};

export const COORDINATED_MODE = true;
export function CoordinatedRoot({ children }) {
  return <OysterunNavigationBlockerHost>{children}</OysterunNavigationBlockerHost>;
}
export function useTransitionGuard(shouldBlock, onBlocked) {
  useOysterunTransitionBlocker(shouldBlock, onBlocked);
}
`
  : `
import React, { useEffect, useRef } from 'react';
import { useBlocker } from 'react-router-dom';

export const COORDINATED_MODE = false;
export function CoordinatedRoot({ children }) {
  return <>{children}</>;
}
export function useTransitionGuard(shouldBlock, onBlocked) {
  const blocker = useBlocker(shouldBlock);
  const handledRef = useRef('');
  useEffect(() => {
    if (blocker.state !== 'blocked') {
      handledRef.current = '';
      return;
    }
    const key = blocker.location.key;
    if (handledRef.current === key) return;
    handledRef.current = key;
    onBlocked({ commit: blocker.proceed, rollback: blocker.reset, location: blocker.location });
  }, [blocker]);
}
`;

const entryFile = path.join(outputRoot, 'p875-before-after.test.tsx');
const bundleFile = path.join(outputRoot, 'p875-before-after.bundle.mjs');
writeFileSync(entryFile, entrySource, 'utf8');

const testBoundaryPlugin = {
  name: 'oysterun-p875-before-after-boundary',
  setup(builder) {
    builder.onResolve({ filter: /^p875-blocker-adapter$/ }, () => ({
      path: 'p875-blocker-adapter.tsx',
      namespace: 'p875-virtual',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'p875-virtual' }, () => ({
      contents: adapterSource,
      loader: 'tsx',
      resolveDir: webChat,
    }));
    builder.onResolve({ filter: /^react-dom$/ }, (args) => {
      if (!args.importer.endsWith('OysterunOverlay.tsx')) return undefined;
      return {
        path: path.join(webChat, 'src/oysterun/OysterunShortcutPalette.test-support.tsx'),
      };
    });
    builder.onResolve({ filter: /.*/ }, (args) => {
      if (!args.importer.endsWith('ProfileSurface.tsx')) return undefined;
      if (
        !/(?:OysterunHostClient|OysterunShellNotice|SessionSurfaceStatus|useOysterunSettingsResync)$/.test(
          args.path
        )
      ) {
        return undefined;
      }
      return {
        path: path.join(webChat, 'src/oysterun/surfaces/profile/ProfileSurface.test-support.tsx'),
      };
    });
    builder.onResolve({ filter: /.*/ }, (args) => {
      if (!/(?:ProfileModelSwitchFields|OysterunModelSwitchChip)\.tsx$/.test(args.importer)) {
        return undefined;
      }
      if (
        !/(?:OysterunHostClient|OysterunShellNotice|useOysterunSettingsResync)$/.test(args.path)
      ) {
        return undefined;
      }
      return {
        path: path.join(
          webChat,
          'src/oysterun/surfaces/profile/ProfileModelSwitchFields.test-support.tsx'
        ),
      };
    });
    builder.onResolve({ filter: /\.(png|svg)$/ }, (args) => ({
      path: path.basename(args.path),
      namespace: 'test-asset',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'test-asset' }, (args) => ({
      contents: `export default ${JSON.stringify(`/assets/${args.path}`)};`,
      loader: 'js',
    }));
  },
};

try {
  await build({
    entryPoints: [entryFile],
    outfile: bundleFile,
    bundle: true,
    external: ['@vanilla-extract/*', 'jsdom'],
    format: 'esm',
    platform: 'node',
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
    sourcemap: 'inline',
    plugins: [testBoundaryPlugin],
  });
  execFileSync(
    process.execPath,
    [
      '--import',
      path.join(webChat, 'scripts/component-test-env.mjs'),
      '--test',
      '--test-force-exit',
      bundleFile,
    ],
    {
      cwd: repoRoot,
      stdio: 'inherit',
    }
  );
} finally {
  rmSync(outputRoot, { recursive: true, force: true });
}
