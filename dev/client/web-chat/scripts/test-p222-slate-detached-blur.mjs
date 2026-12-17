import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dependencyRoot =
  process.env.OYSTERUN_WEB_CHAT_DEPENDENCY_ROOT ??
  new URL('../node_modules', import.meta.url).pathname;
const expectation = process.env.OYSTERUN_P222_EXPECTATION ?? 'candidate';
assert.ok(['before-fix', 'candidate'].includes(expectation), 'invalid P222 expectation');
const requireFromDependencies = createRequire(join(dependencyRoot, 'package.json'));
const { build } = requireFromDependencies('esbuild');
const { chromium } = requireFromDependencies('playwright');
const lifecycleModulePath = new URL(
  '../src/app/components/editor/composerDomLifecycle.ts',
  import.meta.url
).pathname;

const workDir = await mkdtemp(join(tmpdir(), 'oysterun-p222-slate-lifecycle-'));
const entryPath = join(workDir, 'fixture.tsx');
const bundlePath = join(workDir, 'fixture.js');
const htmlPath = join(workDir, 'index.html');

const fixtureSource = String.raw`
  import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
  import { createRoot } from 'react-dom/client';
  import { createEditor } from 'slate';
  import { Editable, ReactEditor, Slate, withReact } from 'slate-react';
  import {
    releaseCurrentComposerFocus,
  } from ${JSON.stringify(lifecycleModulePath)};

  const candidate = ${JSON.stringify(expectation === 'candidate')};

  const receipt = {
    focused_before_unmount: false,
    editable_connected_at_terminal_cleanup: null,
    editor_children: null,
    detached_dom_call_sequence: [],
    error: null,
    mounted_control: null,
    stale_lifecycle_blur_calls: null,
  };

  const originalBlur = ReactEditor.blur;
  const originalToDOMNode = ReactEditor.toDOMNode;
  ReactEditor.blur = (...args) => {
    receipt.detached_dom_call_sequence.push('blur');
    return originalBlur(...args);
  };
  ReactEditor.toDOMNode = (...args) => {
    receipt.detached_dom_call_sequence.push('toDOMNode');
    return originalToDOMNode(...args);
  };

  let editor;
  let fixtureLifecycle;

  function Fixture() {
    editor = useMemo(() => withReact(createEditor()), []);
    const editableRef = useRef(null);
    const lifecycleRef = useRef(null);
    useLayoutEffect(() => {
      if (!candidate) return undefined;
      const lifecycle = {
        revision: 1,
        roomId: 'room-a',
        editor,
        editable: editableRef.current,
        active: true,
      };
      fixtureLifecycle = lifecycle;
      lifecycleRef.current = lifecycle;
      return () => {
        lifecycle.active = false;
      };
    }, [editor]);
    useEffect(() => {
      return () => {
        const editable = editableRef.current;
        receipt.editable_connected_at_terminal_cleanup = editable?.isConnected ?? false;
        receipt.editor_children = editor.children;
        if (candidate) {
          releaseCurrentComposerFocus({
            current: lifecycleRef.current,
            expected: fixtureLifecycle,
            isFocused: ReactEditor.isFocused,
            blur: ReactEditor.blur,
          });
        } else if (ReactEditor.isFocused(editor)) ReactEditor.blur(editor);
      };
    }, [editor]);
    return (
      <Slate editor={editor} initialValue={[{ type: 'paragraph', children: [{ text: '' }] }]}>
        <Editable ref={editableRef} aria-label="P222 empty editor" />
      </Slate>
    );
  }

  async function run() {
    const fixtureHost = document.querySelector('#fixture');
    const root = createRoot(fixtureHost);
    root.render(<Fixture />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const editable = document.querySelector('[data-slate-editor]');
    editable.focus();
    await new Promise((resolve) => setTimeout(resolve, 0));
    receipt.focused_before_unmount = ReactEditor.isFocused(editor);
    receipt.detached_dom_call_sequence.length = 0;
    try {
      root.unmount();
    } catch (error) {
      receipt.error = {
        name: error.name,
        message: error.message,
        top_frames: String(error.stack)
          .split('\\n')
          .slice(1, 8)
          .map((line) => line.trim()),
      };
    }

    const controlHost = document.querySelector('#control');
    let controlEditor;
    function Control() {
      controlEditor = useMemo(() => withReact(createEditor()), []);
      return (
        <Slate
          editor={controlEditor}
          initialValue={[{ type: 'paragraph', children: [{ text: '' }] }]}
        >
          <Editable aria-label="P222 mounted control" />
        </Slate>
      );
    }
    const controlRoot = createRoot(controlHost);
    controlRoot.render(<Control />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const controlEditable = controlHost.querySelector('[data-slate-editor]');
    controlEditable.focus();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const focusedBeforeBlur = ReactEditor.isFocused(controlEditor);
    const detachedCallSequence = [...receipt.detached_dom_call_sequence];
    receipt.detached_dom_call_sequence.length = 0;
    const controlLifecycle = {
      revision: 2,
      roomId: 'room-control',
      editor: controlEditor,
      editable: controlEditable,
      active: true,
    };
    if (candidate) {
      releaseCurrentComposerFocus({
        current: controlLifecycle,
        expected: controlLifecycle,
        isFocused: ReactEditor.isFocused,
        blur: ReactEditor.blur,
      });
    } else {
      ReactEditor.blur(controlEditor);
    }
    receipt.mounted_control = {
      editable_connected: controlEditable.isConnected,
      focused_before_blur: focusedBeforeBlur,
      focused_after_blur: ReactEditor.isFocused(controlEditor),
      error: null,
    };
    receipt.mounted_control.call_sequence = [...receipt.detached_dom_call_sequence];
    receipt.detached_dom_call_sequence = detachedCallSequence;
    if (candidate) {
      controlEditable.focus();
      const blurCallsBeforeStaleCheck = receipt.detached_dom_call_sequence.filter(
        (call) => call === 'blur'
      ).length;
      releaseCurrentComposerFocus({
        current: controlLifecycle,
        expected: { ...controlLifecycle, revision: 1 },
        isFocused: ReactEditor.isFocused,
        blur: ReactEditor.blur,
      });
      receipt.stale_lifecycle_blur_calls =
        receipt.detached_dom_call_sequence.filter((call) => call === 'blur').length -
        blurCallsBeforeStaleCheck;
    }
    controlRoot.unmount();

    document.querySelector('#result').textContent = JSON.stringify(receipt);
    document.body.dataset.complete = 'true';
  }

  run().catch((error) => {
    document.querySelector('#result').textContent = JSON.stringify({
      harness_error: { name: error.name, message: error.message, stack: String(error.stack) },
    });
    document.body.dataset.complete = 'true';
  });
`;

await writeFile(entryPath, fixtureSource);
await writeFile(
  htmlPath,
  '<!doctype html><html><body><div id="fixture"></div><div id="control"></div><pre id="result"></pre><script type="module" src="/fixture.js"></script></body></html>'
);

await build({
  entryPoints: [entryPath],
  bundle: true,
  outfile: bundlePath,
  platform: 'browser',
  format: 'esm',
  nodePaths: [dependencyRoot],
});

const server = createServer(async (request, response) => {
  const filePath = request.url === '/fixture.js' ? bundlePath : htmlPath;
  response.setHeader(
    'content-type',
    request.url === '/fixture.js' ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8'
  );
  response.end(await readFile(filePath));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert.equal(typeof address, 'object');

const chromePath = chromium.executablePath();
const chromeProfile = join(workDir, 'chrome-profile');
const chrome = spawn(
  chromePath,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${chromeProfile}`,
    '--remote-debugging-port=0',
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'pipe'] }
);

let stderr = '';
chrome.stderr.setEncoding('utf8');
chrome.stderr.on('data', (chunk) => {
  stderr += chunk;
});

const devToolsPortPath = join(chromeProfile, 'DevToolsActivePort');
let devToolsPort;
for (let attempt = 0; attempt < 100; attempt += 1) {
  try {
    devToolsPort = Number((await readFile(devToolsPortPath, 'utf8')).split('\n')[0]);
    break;
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
assert.ok(Number.isInteger(devToolsPort), `Chrome DevTools did not start: ${stderr}`);

const target = await fetch(
  `http://127.0.0.1:${devToolsPort}/json/new?${encodeURIComponent(
    `http://127.0.0.1:${address.port}/`
  )}`,
  { method: 'PUT' }
).then((response) => response.json());
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let nextCommandId = 0;
const pendingCommands = new Map();
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (!message.id) return;
  const pending = pendingCommands.get(message.id);
  if (!pending) return;
  pendingCommands.delete(message.id);
  if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
  else pending.resolve(message.result);
});
const sendCommand = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextCommandId;
    pendingCommands.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });

let receipt;
try {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await sendCommand('Runtime.evaluate', {
      expression:
        "document.body?.dataset.complete === 'true' ? document.querySelector('#result')?.textContent : null",
      returnByValue: true,
    });
    if (result.result.value) {
      receipt = JSON.parse(result.result.value);
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
} finally {
  socket.close();
  chrome.kill('SIGTERM');
  await new Promise((resolve) => chrome.once('exit', resolve));
  server.close();
}

try {
  assert.ok(receipt, `Missing receipt from Chrome: ${stderr}`);
  console.log(JSON.stringify(receipt, null, 2));
  assert.equal(receipt.focused_before_unmount, true);
  assert.equal(receipt.editable_connected_at_terminal_cleanup, false);
  if (expectation === 'before-fix') {
    assert.match(receipt.error?.message ?? '', /Cannot resolve a DOM node from Slate node/);
    assert.deepEqual(receipt.detached_dom_call_sequence.slice(0, 2), ['blur', 'toDOMNode']);
  } else {
    assert.equal(receipt.error, null);
    assert.equal(
      receipt.detached_dom_call_sequence.filter((call) => call === 'blur').length,
      0
    );
    assert.equal(receipt.stale_lifecycle_blur_calls, 0);
  }
  assert.deepEqual(receipt.editor_children, [
    { type: 'paragraph', children: [{ text: '' }] },
  ]);
  assert.deepEqual(receipt.mounted_control, {
    editable_connected: true,
    focused_before_blur: true,
    focused_after_blur: false,
    error: null,
    call_sequence: receipt.mounted_control.call_sequence,
  });
  assert.deepEqual(receipt.mounted_control.call_sequence.slice(0, 2), ['blur', 'toDOMNode']);
} finally {
  await rm(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
