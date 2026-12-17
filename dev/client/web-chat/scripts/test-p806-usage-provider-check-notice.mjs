// P806 (Owner 2026-12-14): Usage page GET /providers?view=installation failure copy,
// single silent retry on transient foreground-reconnect failure, and unmount cleanup
// scoped exclusively to Usage's providerCheckError notice.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act } = TestRenderer;
const { MemoryRouter } = require('react-router-dom');

const webChat = path.resolve(import.meta.dirname, '..');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const events = new EventTarget();
globalThis.window ??= globalThis;
window.innerWidth = 1280;
window.addEventListener = events.addEventListener.bind(events);
window.removeEventListener = events.removeEventListener.bind(events);
window.dispatchEvent = events.dispatchEvent.bind(events);
globalThis.CustomEvent ??= class extends Event {
  constructor(type, init) { super(type); this.detail = init?.detail; }
};

const hostState = {
  requests: [],
  handler: null,
};
globalThis.__p806Host = hostState;

const entrySource = `
export {
  UsageSurface,
  USAGE_PROVIDER_CHECK_FAILURE,
  USAGE_PROVIDER_CHECK_NOTICE_KEY,
  isTransientProviderCheckError,
} from './src/oysterun/surfaces/usage/UsageSurface.tsx';
export {
  OysterunShellNoticeRegion,
  showOysterunShellNotice,
  resolveOysterunShellNotice,
} from './src/oysterun/OysterunShellNotice.tsx';
`;

const stubbed = {
  '../../OysterunHostClient': `export const requestOysterunSessionSurface = async (p) => {
    const h = globalThis.__p806Host;
    h.requests.push(p);
    return h.handler(p);
  };
  export const recordOysterunHostTelemetryFeature = () => {};`,
  '../shared/SharedHostFrame': `import React from 'react'; export const SharedHostFrame = (props) => React.createElement('div', null, props.children);`,
  './TunnelTraffic': `export const TunnelTraffic = () => null;`,
  './MachineStats': `export const MachineStats = () => null;`,
};

const built = await esbuild.build({
  stdin: { contents: entrySource, resolveDir: webChat, loader: 'ts' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  external: ['react', 'react-dom', 'react-router-dom', 'react/jsx-runtime'],
  plugins: [{
    name: 'p806-stubs',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => (args.path in stubbed ? { path: args.path, namespace: 'p806' } : undefined));
      builder.onResolve({ filter: /\.css(\.ts)?$/ }, () => ({ path: 'stub.css', namespace: 'p806css' }));
      builder.onLoad({ filter: /.*/, namespace: 'p806' }, (args) => ({ contents: stubbed[args.path], loader: 'js', resolveDir: webChat }));
      builder.onLoad({ filter: /.*/, namespace: 'p806css' }, () => ({ contents: 'export default new Proxy({}, { get: (_, k) => String(k) });', loader: 'js' }));
    },
  }],
});

const tmpFile = path.join(webChat, `.p806-test-bundle-${process.pid}.mjs`);
writeFileSync(tmpFile, built.outputFiles[0].text);
let mod;
try {
  mod = await import(pathToFileURL(tmpFile).href);
} finally {
  rmSync(tmpFile, { force: true });
}

const {
  UsageSurface,
  USAGE_PROVIDER_CHECK_FAILURE,
  USAGE_PROVIDER_CHECK_NOTICE_KEY,
  isTransientProviderCheckError,
  OysterunShellNoticeRegion,
  showOysterunShellNotice,
  resolveOysterunShellNotice,
} = mod;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const treeText = (tree) => JSON.stringify(tree.toJSON());

function defaultPlanResponse() {
  return { providers: [], refreshed_at: new Date().toISOString() };
}

async function mountWithShellNotice(initialShowUsage = true) {
  let setShowUsage;
  function Host() {
    const [showUsage, _setShowUsage] = React.useState(initialShowUsage);
    setShowUsage = _setShowUsage;
    return React.createElement(
      MemoryRouter,
      { initialEntries: ['/app/usage'] },
      React.createElement(OysterunShellNoticeRegion, { className: 'notice', errorClassName: 'error' }),
      showUsage ? React.createElement(UsageSurface) : React.createElement('div', { id: 'chat-page' }, 'Chat')
    );
  }
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(Host));
  });
  return {
    tree,
    leaveUsage: async () => {
      await act(async () => {
        setShowUsage(false);
      });
    },
    unmount: async () => {
      await act(async () => {
        tree.unmount();
      });
    },
  };
}

test('P806 transient error classifier distinguishes reconnect/network failures from HTTP 4xx/5xx', () => {
  const abortErr = Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
  const connErr = Object.assign(new Error('Connection lost'), { name: 'ConnectionError' });
  const fetchErr = new TypeError('Failed to fetch');
  const http503 = Object.assign(new Error('Route C Host request failed 503: busy'), { status: 503 });

  assert.equal(isTransientProviderCheckError(abortErr), true);
  assert.equal(isTransientProviderCheckError(connErr), true);
  assert.equal(isTransientProviderCheckError(fetchErr), true);
  assert.equal(isTransientProviderCheckError(http503), false);
});

test('P806 case 1: transient failure followed by successful silent retry shows NO error notice', async (t) => {
  hostState.requests.length = 0;
  let providerAttempts = 0;
  hostState.handler = async (reqPath) => {
    if (reqPath === '/providers?view=installation') {
      providerAttempts += 1;
      if (providerAttempts === 1) {
        throw Object.assign(new Error('Connection interrupted'), { name: 'ConnectionError' });
      }
      return {
        providers: [
          { id: 'claude', installation: { state: 'installed' } },
        ],
      };
    }
    return defaultPlanResponse();
  };

  const h = await mountWithShellNotice(true);
  t.after(h.unmount);

  // Wait for silent retry (600ms) + settle
  await act(async () => {
    await sleep(750);
  });

  assert.equal(providerAttempts, 2, 'retried /providers?view=installation exactly once');
  const rendered = treeText(h.tree);
  assert.equal(rendered.includes(USAGE_PROVIDER_CHECK_FAILURE), false, 'no error notice after successful retry');
  assert.equal(rendered.includes('Could not check'), false);
});

test('P806 case 2 & 3: persistent failure shows single concise sentence and clears ONLY Usage notice on unmount without touching unrelated notices', async (t) => {
  hostState.requests.length = 0;
  let providerAttempts = 0;
  hostState.handler = async (reqPath) => {
    if (reqPath === '/providers?view=installation') {
      providerAttempts += 1;
      throw Object.assign(new Error('aborted during reconnect'), { name: 'AbortError' });
    }
    return defaultPlanResponse();
  };

  const h = await mountWithShellNotice(true);
  t.after(async () => {
    resolveOysterunShellNotice('system:unrelated-notice');
    await h.unmount();
  });

  // Also show an unrelated system notice to confirm unmount cleanup does not clear it.
  await act(async () => {
    showOysterunShellNotice('Unrelated system notice stays visible', {
      error: true,
      dedupeKey: 'system:unrelated-notice',
    });
  });

  await act(async () => {
    await sleep(750);
  });

  assert.equal(providerAttempts, 2, 'tried initial + 1 silent retry before showing error');
  let rendered = treeText(h.tree);
  assert.equal(rendered.includes(USAGE_PROVIDER_CHECK_FAILURE), true, 'single concise error sentence shown');
  assert.equal(rendered.includes('Could not check Claude'), false, 'no 5-sentence per-provider concatenation');
  assert.equal(rendered.includes('Could not check Codex'), false);
  assert.equal(rendered.includes('Unrelated system notice stays visible'), true);

  // Leave Usage -> navigate to Chat
  await h.leaveUsage();
  rendered = treeText(h.tree);
  assert.equal(rendered.includes('Chat'), true);
  assert.equal(rendered.includes(USAGE_PROVIDER_CHECK_FAILURE), false, 'Usage provider-check notice cleared on unmount');
  assert.equal(rendered.includes('Unrelated system notice stays visible'), true, 'unrelated notice preserved across navigation');
});

test('P806 case 4: leaving Usage while transient retry is pending cancels retry and never leaks notice onto Chat', async (t) => {
  hostState.requests.length = 0;
  let providerAttempts = 0;
  hostState.handler = async (reqPath) => {
    if (reqPath === '/providers?view=installation') {
      providerAttempts += 1;
      throw new TypeError('Failed to fetch');
    }
    return defaultPlanResponse();
  };

  const h = await mountWithShellNotice(true);
  t.after(h.unmount);

  // Let first attempt reject and enter the 600ms retry delay, then leave Usage immediately.
  await act(async () => {
    await sleep(50);
  });
  assert.equal(providerAttempts, 1);
  await h.leaveUsage();

  // Wait past retry window to verify no retry fires and no notice leaks onto Chat.
  await act(async () => {
    await sleep(750);
  });
  assert.equal(providerAttempts, 1, 'unmounting Usage cancelled the pending retry');
  const rendered = treeText(h.tree);
  assert.equal(rendered.includes(USAGE_PROVIDER_CHECK_FAILURE), false, 'no leaked notice on Chat');
  assert.equal(rendered.includes(USAGE_PROVIDER_CHECK_NOTICE_KEY), false);
});
