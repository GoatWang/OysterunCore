// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import vm from "node:vm";
import ts from "../dev/client/web-chat/node_modules/typescript/lib/typescript.js";

const revisions = {
  original: "d991edc00322e49184ad6b31c688a1d7f3e66ab5",
  uat: "443bdb0d28b34884e30a027e950a0acd1210cf18",
  fixed: "a2eb89ec0b7c6194ebd1056513e8fd588ee12197",
};

const readRevision = (revision, path) =>
  execFileSync("git", ["show", `${revision}:${path}`], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });

const compileCommonJs = (source, fileName) =>
  ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
    fileName,
  }).outputText;

const loadLoopList = (revision) => {
  const path = "dev/client/web-chat/src/oysterun/OysterunHostClient.ts";
  const source = readRevision(revision, path);
  const match = source.match(
    /export async function listOysterunSessionLoops[\s\S]*?\n}\n\n(?=export async function createOysterunSessionLoop)/
  );
  assert.ok(match, `listOysterunSessionLoops missing at ${revision}`);
  const compiled = compileCommonJs(
    `let response;\nconst requiredHostSessionRoute = () => ({ sessionId: 'session-1' });\n` +
      `const hostJson = async () => response;\n${match[0]}\n` +
      `export const setResponse = (value: unknown) => { response = value; };`,
    `${revision}:${path}`
  );
  const loaded = { exports: {} };
  vm.runInNewContext(compiled, {
    Error,
    URLSearchParams,
    exports: loaded.exports,
    module: loaded,
  });
  return loaded.exports;
};

const loadOriginalLoopDraft = () => {
  const path = "dev/client/web/src/index.template.html";
  const source = readRevision(revisions.original, path);
  const parse = source.match(
    /function parseSessionLoopIntervalToken[\s\S]*?\n      }\n/
  );
  const create = source.match(
    /function createSessionLoopDraft[\s\S]*?\n      }\n/
  );
  assert.ok(parse && create, "original Loop draft functions missing");
  const context = { Date };
  vm.runInNewContext(
    `${parse[0]}\n${create[0]}\nthis.createDraft = createSessionLoopDraft;`,
    context
  );
  return context.createDraft;
};

const loadLoopModel = (revision) => {
  const path = "dev/client/web-chat/src/oysterun/surfaces/loop/loopModel.ts";
  const source = readRevision(revision, path);
  const compiled = compileCommonJs(source, `${revision}:${path}`);
  const loaded = { exports: {} };
  vm.runInNewContext(compiled, {
    Date,
    Error,
    Number,
    String,
    exports: loaded.exports,
    module: loaded,
  });
  return loaded.exports;
};

const loadDraftPersistence = (revision, storage) => {
  const path = "dev/client/web-chat/src/app/state/room/roomInputDrafts.ts";
  const source = readRevision(revision, path);
  const start = source.indexOf("export type TUploadMetadata");
  const end = source.indexOf("export type IReplyDraft");
  assert.ok(
    start >= 0 && end > start,
    `draft persistence boundary missing at ${revision}`
  );
  const boundary = `
    const atom = () => ({});
    const atomFamily = () => () => ({});
    const createListAtom = () => ({});
    const createUploadAtomFamily = () => () => ({});
    ${source.slice(start, end)}
  `;
  const compiled = compileCommonJs(boundary, `${revision}:${path}`);
  const loaded = { exports: {} };
  const localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  vm.runInNewContext(compiled, {
    Array,
    console,
    Date,
    Error,
    exports: loaded.exports,
    JSON,
    module: loaded,
    Object,
    window: { localStorage },
  });
  return loaded.exports;
};

test("L02 original and fixed accept non-array schedules as [] while all revisions reject session mismatch", async () => {
  const originalSource = readRevision(
    revisions.original,
    "dev/client/web/src/index.template.html"
  );
  assert.match(
    originalSource,
    /rows: Array\.isArray\(data\.schedules\) \? data\.schedules : \[\]/
  );
  const originalSchedules = (data) =>
    Array.isArray(data.schedules) ? data.schedules : [];
  assert.deepEqual(originalSchedules({ schedules: null }), []);

  const uat = loadLoopList(revisions.uat);
  uat.setResponse({ session_id: "session-1", schedules: null });
  await assert.rejects(uat.listOysterunSessionLoops(), /mismatched session_id/);

  const fixed = loadLoopList(revisions.fixed);
  fixed.setResponse({ session_id: "session-1", schedules: null });
  assert.equal((await fixed.listOysterunSessionLoops()).length, 0);
  for (const implementation of [uat, fixed]) {
    implementation.setResponse({ session_id: "other", schedules: [] });
    await assert.rejects(
      implementation.listOysterunSessionLoops(),
      /mismatched session_id/
    );
  }
});

test("L08 fixed restores original || defaults for empty persisted Loop fields", () => {
  const row = {
    id: "",
    interval_token: "",
    command_text: "",
    start_at: "",
    end_at: "",
    enabled: false,
  };
  const original = loadOriginalLoopDraft()(row);
  const uat = loadLoopModel(revisions.uat).createLoopDraft(row);
  const fixed = loadLoopModel(revisions.fixed).createLoopDraft(row);
  assert.equal(original.id, "__new__");
  assert.equal(fixed.id, original.id);
  assert.notEqual(original.startAt, "");
  assert.equal(uat.id, "");
  assert.equal(uat.startAt, "");
  assert.notEqual(fixed.startAt, "");
});

test("S07 original, UAT, and fixed restore an unsent draft after document recreation", () => {
  const path = "dev/client/web-chat/src/app/state/room/roomInputDrafts.ts";
  const blobs = Object.values(revisions).map((revision) =>
    execFileSync("git", ["rev-parse", `${revision}:${path}`], {
      encoding: "utf8",
    }).trim()
  );
  assert.equal(
    new Set(blobs).size,
    1,
    "draft persistence source must be identical"
  );
  for (const [name, revision] of Object.entries(revisions)) {
    const storage = new Map();
    const firstDocument = loadDraftPersistence(revision, storage);
    const scope = firstDocument.createRouteCComposerDraftScope(
      "host-session",
      "!room:local"
    );
    const draft = [{ type: "p", children: [{ text: `${name} unsent draft` }] }];
    firstDocument.writeRouteCComposerDraft(scope, draft);
    const nextDocument = loadDraftPersistence(revision, storage);
    assert.deepEqual(
      JSON.parse(JSON.stringify(nextDocument.readRouteCComposerDraft(scope))),
      draft
    );
  }
});
