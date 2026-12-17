// P562: execute the product declarations/JSX/callback that feed the message
// header, RoomPinMenu empty state, and focus-target error notice. The harness
// uses the repository TypeScript parser like P536; it does not assert source
// spelling or substitute a parallel presentation implementation.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const webChat = path.resolve(import.meta.dirname, '..');
const readProduct = (relative) => readFileSync(path.join(webChat, relative), 'utf8');
const parse = (source, name) =>
  ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function findNode(root, predicate) {
  let result;
  const visit = (node) => {
    if (result) return;
    if (predicate(node)) {
      result = node;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return result;
}

function transpile(source, jsx = false) {
  return ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.None,
      jsx: jsx ? ts.JsxEmit.React : undefined,
    },
  }).outputText;
}

const messageSource = readProduct('src/app/features/room/message/Message.tsx');
const messageFile = parse(messageSource, 'Message.tsx');
const variable = (name) =>
  findNode(
    messageFile,
    (node) => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name,
  );

function renderMessageHeader({ senderId, memberDisplayName }) {
  const declarations = ['memberDisplayName', 'senderRowLabel', 'senderDisplayName']
    .map(variable)
    .filter(Boolean)
    .map((node) => `const ${node.getText(messageFile)};`)
    .join('\n');
  assert.ok(variable('senderDisplayName'), 'Message senderDisplayName product declaration is present');
  const context = vm.createContext({
    getMemberDisplayName: () => memberDisplayName,
    getMxIdLocalPart: (id) => (id.startsWith('@') ? id.slice(1).split(':')[0] : ''),
    getOysterunProviderDisplayName: (_content, fallback) => fallback,
    mEvent: { getContent: () => ({}) },
    projectOysterunSchedulerVisibleAttribution: () => undefined,
    room: {},
    senderId,
  });
  vm.runInContext(transpile(`${declarations}\nglobalThis.__header = senderDisplayName;`), context);
  return context.__header;
}

test('P562 real Message header renders a raw Matrix display name as its localpart', () => {
  assert.equal(
    renderMessageHeader({
      senderId: '@owner:oysterun.local',
      memberDisplayName: '@owner:oysterun.local',
    }),
    'owner',
  );
});

test('P562 real Message header renders Unknown user when member identity is absent', () => {
  assert.equal(renderMessageHeader({ senderId: '', memberDisplayName: undefined }), 'Unknown user');
});

const pinSource = readProduct('src/app/features/room/room-pin-menu/RoomPinMenu.tsx');
const pinFile = parse(pinSource, 'RoomPinMenu.tsx');
const pinConditional = findNode(
  pinFile,
  (node) =>
    ts.isConditionalExpression(node) &&
    node.condition.getText(pinFile).includes('sortedPinnedEvent.length > 0'),
);
assert.ok(pinConditional, 'RoomPinMenu pinned/empty render conditional is present');

function flattenRendered(node) {
  if (node === null || node === undefined || node === false) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(flattenRendered).join('');
  return flattenRendered(node.children);
}

function renderPinnedEmptyState() {
  const presentationPath = path.join(webChat, 'src/oysterun/OysterunChatPresentation.ts');
  let emptyDescription;
  if (existsSync(presentationPath)) {
    const source = readFileSync(presentationPath, 'utf8');
    const file = parse(source, 'OysterunChatPresentation.ts');
    const declaration = findNode(
      file,
      (node) =>
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'OYSTERUN_PINNED_MESSAGES_EMPTY_DESCRIPTION',
    );
    emptyDescription = declaration?.initializer && vm.runInNewContext(declaration.initializer.getText(file));
  }
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  };
  const context = vm.createContext({
    Box: 'Box',
    ContainerColor: () => 'surface',
    Icon: 'Icon',
    Icons: { Pin: 'pin' },
    OYSTERUN_PINNED_MESSAGES_EMPTY_DESCRIPTION: emptyDescription,
    React,
    Text: 'Text',
    config: { radii: { R300: 3 }, space: { S200: 2, S400: 4, S700: 7 } },
    toRem: (value) => `${value}rem`,
  });
  vm.runInContext(
    transpile(`globalThis.__empty = ${pinConditional.whenFalse.getText(pinFile)};`, true),
    context,
  );
  return flattenRendered(context.__empty);
}

test('P562 real RoomPinMenu empty branch renders plain Pinned Messages guidance', () => {
  const rendered = renderPinnedEmptyState();
  assert.match(rendered, /No Pinned Messages/);
  assert.match(rendered, /Pin a message from its menu to keep it easy to find here\./);
  assert.doesNotMatch(rendered, /power level|pin a messages/i);
});

const timelineSource = readProduct('src/app/features/room/RoomTimeline.tsx');
const timelineFile = parse(timelineSource, 'RoomTimeline.tsx');
const loaderDeclaration = findNode(
  timelineFile,
  (node) =>
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.name.text === 'loadEventTimeline' &&
    ts.isCallExpression(node.initializer) &&
    ts.isIdentifier(node.initializer.expression) &&
    node.initializer.expression.text === 'useEventTimelineLoader',
);
const loaderCall = loaderDeclaration?.initializer;
assert.ok(loaderCall, 'RoomTimeline loadEventTimeline product call is present');
const errorCallbackArgument = loaderCall.arguments[4];
const errorCallback =
  ts.isCallExpression(errorCallbackArgument) && errorCallbackArgument.arguments.length > 0
    ? errorCallbackArgument.arguments[0]
    : errorCallbackArgument;

function runFocusLoadErrors() {
  const notices = [];
  const context = vm.createContext({
    alive: () => true,
    exports: {},
    getInitialTimeline: () => ({}),
    room: {},
    scrollToBottomRef: { current: { count: 0, smooth: true } },
    setTimeline: () => undefined,
    showOysterunShellNotice: (message, options) => notices.push({ message, error: options.error }),
  });
  const presentationPath = path.join(webChat, 'src/oysterun/OysterunChatPresentation.ts');
  if (existsSync(presentationPath)) {
    vm.runInContext(transpile(readFileSync(presentationPath, 'utf8')), context);
    Object.assign(context, context.exports);
  }
  vm.runInContext(
    transpile(`globalThis.__onError = ${errorCallback.getText(timelineFile)};`),
    context,
  );
  context.__onError(Object.assign(new Error('missing'), { errcode: 'M_NOT_FOUND' }));
  context.__onError(new Error('network unavailable'));
  return notices;
}

test('P562 real RoomTimeline error callback reserves Message not found for genuine not-found errors', () => {
  assert.deepEqual(runFocusLoadErrors(), [
    { message: 'Message not found.', error: true },
    { message: 'Unable to load message.', error: true },
  ]);
});
