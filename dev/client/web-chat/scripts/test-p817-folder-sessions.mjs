import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

const webChat = path.resolve(import.meta.dirname, '..');
const workDir = mkdtempSync(path.join(tmpdir(), 'oysterun-p817-folder-sessions-ui-'));
symlinkSync(path.join(webChat, 'node_modules'), path.join(workDir, 'node_modules'), 'dir');

const supportPath = path.join(workDir, 'p817-support.tsx');
writeFileSync(
  supportPath,
  `
import React from 'react';

export const fixture: {
  requests: string[];
  sessionsByFolder: Record<string, any[]>;
  previewsByFolder: Record<string, Array<{ session_id: string; last_message_preview?: string | null }>>;
  notices: string[];
} = {
  requests: [],
  sessionsByFolder: {},
  previewsByFolder: {},
  notices: [],
};

export const oysterunHostPageErrorText = (reason: unknown) =>
  reason instanceof Error ? reason.message : String(reason);

export const showOysterunShellNotice = (message: string) => {
  fixture.notices.push(message);
};

export const requestOysterunSessionSurface = async (urlPath: string, init: { body?: string } = {}) => {
  fixture.requests.push(urlPath);
  if (urlPath === '/dev/folders/validate') {
    const requested = JSON.parse(init.body || '{}').path as string;
    return { status: 'valid_directory', path: requested.replace('/fixture/', '/real/') };
  }
  if (urlPath.startsWith('/sessions/history?')) {
    const query = new URL(urlPath, 'https://synthetic.invalid').searchParams;
    const folder = query.get('folder') || '';
    return {
      sessions: fixture.sessionsByFolder[folder] || [],
      folder_real_path: folder,
      limit: 30,
    };
  }
  if (urlPath.startsWith('/sessions/previews?')) {
    const query = new URL(urlPath, 'https://synthetic.invalid').searchParams;
    const folder = query.get('folder') || '';
    return {
      previews: fixture.previewsByFolder[folder] || [],
    };
  }
  throw new Error('Unexpected Host request: ' + urlPath);
};

export const SharedHostFrame = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div data-testid="shared-frame" data-title={title}>{children}</div>
);

export const SessionActionIcon = ({ name }: { name: string }) => <span data-icon={name} />;

export const folderName = (value: string | null) =>
  (value || '').split('/').filter(Boolean).pop() || '';
export const relativeTime = () => 'just now';
export const resumeUnavailableReason = () => 'Resume unavailable';
export const runtimeLabel = (runtime: string | null) => runtime || 'unknown';
`
);

const entryPath = path.join(workDir, 'p817-entry.tsx');
writeFileSync(
  entryPath,
  `
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { folderHasRetainedHistory } from '${path.join(
    webChat,
    'src/oysterun/surfaces/explorer/FolderSessionsEntry.ts'
  )}';
import { FolderSessionsSurface } from '${path.join(
    webChat,
    'src/oysterun/surfaces/sessions/FolderSessionsSurface.tsx'
  )}';
import { fixture } from '${supportPath}';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
};

test('P817 FolderSessionsEntry queries folder-specific history and falls back when empty', async () => {
  fixture.requests.length = 0;
  fixture.sessionsByFolder = {
    '/real/project-b': [
      { session_id: 'b-old-1', session_name: 'Old B Session', agent_id: 'agent-b' },
    ],
    '/real/project-empty': [],
  };

  assert.equal(await folderHasRetainedHistory('/fixture/project-b'), true);
  assert.equal(await folderHasRetainedHistory('/fixture/project-empty'), false);

  assert.deepEqual(fixture.requests, [
    '/dev/folders/validate',
    '/sessions/history?folder=%2Freal%2Fproject-b&include_previews=0',
    '/dev/folders/validate',
    '/sessions/history?folder=%2Freal%2Fproject-empty&include_previews=0',
  ]);
  assert.equal(
    fixture.requests.some((req) => req.startsWith('/sessions/collection')),
    false,
    'Explorer ▶ must not filter from /sessions/collection'
  );
});

test('P817 FolderSessionsSurface lists up to 30 folder sessions, loads folder previews, and supports Resume & Duplicate', async () => {
  fixture.requests.length = 0;
  fixture.notices.length = 0;
  fixture.sessionsByFolder = {
    '/real/project-b': Array.from({ length: 30 }, (_, index) => ({
      session_id: 'b-session-' + (index + 1),
      session_name: 'Project B Session ' + (index + 1),
      agent_id: 'agent-b',
      agent_folder: '/real/project-b',
      runtime: 'codex',
      model: 'gpt-5',
      created_at: '2026-01-01T00:00:00.000Z',
      last_active_at: '2026-01-02T00:00:00.000Z',
      resume_supported: true,
    })),
  };
  fixture.previewsByFolder = {
    '/real/project-b': [
      { session_id: 'b-session-1', last_message_preview: 'Latest reply in Project B' },
    ],
  };

  const router = createMemoryRouter(
    [
      { path: '/app/folder-sessions', element: <FolderSessionsSurface /> },
      { path: '/app/session-setup', element: <div data-testid="setup-page" /> },
    ],
    { initialEntries: ['/app/folder-sessions?folder=%2Ffixture%2Fproject-b&return_path=%2Fapp%2Fexplorer'] }
  );

  let tree: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree = TestRenderer.create(<RouterProvider router={router} />);
  });
  await settle();
  assert(tree, 'FolderSessionsSurface rendered');

  const rows = tree.root.findAll((node) => node.type === 'article' && node.props['data-history-session-id']);
  assert.equal(rows.length, 30, 'lists all 30 retained folder sessions');
  assert.equal(rows[0].props['data-history-session-id'], 'b-session-1');

  assert.deepEqual(fixture.requests, [
    '/dev/folders/validate',
    '/sessions/history?folder=%2Freal%2Fproject-b&include_previews=0',
    '/sessions/previews?folder=%2Freal%2Fproject-b',
  ]);

  // Click Resume on first row -> navigates to /app/session-setup?source_session_id=b-session-1&resume=1
  const resumeBtn = rows[0].find((node) => node.type === 'button' && node.props['data-folder-sessions-action'] === 'resume');
  await act(async () => {
    resumeBtn.props.onClick();
  });
  assert.equal(
    router.state.location.pathname + router.state.location.search,
    '/app/session-setup?source_session_id=b-session-1&resume=1'
  );
  tree.unmount();

  // Click Duplicate on a fresh mount -> navigates to /app/session-setup?source_session_id=b-session-1
  const router2 = createMemoryRouter(
    [
      { path: '/app/folder-sessions', element: <FolderSessionsSurface /> },
      { path: '/app/session-setup', element: <div data-testid="setup-page" /> },
    ],
    { initialEntries: ['/app/folder-sessions?folder=%2Ffixture%2Fproject-b&return_path=%2Fapp%2Fexplorer'] }
  );
  let tree2: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree2 = TestRenderer.create(<RouterProvider router={router2} />);
  });
  await settle();
  const rows2 = tree2!.root.findAll((node) => node.type === 'article' && node.props['data-history-session-id']);
  const dupBtn = rows2[0].find((node) => node.type === 'button' && node.props['data-folder-sessions-action'] === 'duplicate');
  await act(async () => {
    dupBtn.props.onClick();
  });
  assert.equal(
    router2.state.location.pathname + router2.state.location.search,
    '/app/session-setup?source_session_id=b-session-1'
  );
  tree2!.unmount();
});

test('P817 FolderSessionsSurface empty folder renders empty state without calling /sessions/previews', async () => {
  fixture.requests.length = 0;
  fixture.sessionsByFolder = { '/real/empty-folder': [] };
  const router = createMemoryRouter(
    [{ path: '/app/folder-sessions', element: <FolderSessionsSurface /> }],
    { initialEntries: ['/app/folder-sessions?folder=%2Ffixture%2Fempty-folder'] }
  );
  let tree: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree = TestRenderer.create(<RouterProvider router={router} />);
  });
  await settle();
  const empty = tree!.root.findAll((node) => node.type === 'strong' && node.props.children === 'No previous Sessions in this folder.');
  assert.equal(empty.length, 1);
  assert.deepEqual(fixture.requests, [
    '/dev/folders/validate',
    '/sessions/history?folder=%2Freal%2Fempty-folder&include_previews=0',
  ]);
  tree!.unmount();
});
`
);

const outfile = path.join(workDir, 'p817-folder-sessions.mjs');
try {
  await build({
    entryPoints: [entryPath],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    jsx: 'automatic',
    loader: { '.png': 'dataurl', '.svg': 'dataurl' },
    plugins: [
      {
        name: 'p817-test-boundary',
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, (args) => {
            if (!/(?:FolderSessionsEntry|FolderSessionsSurface)\.[tj]sx?$/.test(args.importer)) {
              return undefined;
            }
            if (
              /(?:OysterunHostClient|OysterunShellNotice|SharedHostFrame|sessionRowActions|SessionsSurface)$/.test(
                args.path
              )
            ) {
              return { path: supportPath };
            }
            return undefined;
          });
        },
      },
    ],
  });
  execFileSync(process.execPath, ['--test', outfile], { stdio: 'inherit' });
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
