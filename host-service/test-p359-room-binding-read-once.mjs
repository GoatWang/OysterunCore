// P359: the Route C room-binding file is parsed once and kept in memory.
// Host writes update the kept store; another process's change is read once.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs, {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "oysterun-p359-binding-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");

const bindingModule = await import(`./matrix-room-binding.mjs?p359=${Date.now()}`);
const {
  createRouteCMatrixRoomBinding,
  getRouteCMatrixBindingStorePath,
  getRouteCMatrixRoomBinding,
  getRouteCMatrixRoomBindings,
  getRouteCMatrixSessionIdentity,
} = bindingModule;

const bindingPath = getRouteCMatrixBindingStorePath();
let bindingReads = 0;
const originalReadFileSync = fs.readFileSync;
fs.readFileSync = function countingReadFileSync(path, ...rest) {
  if (String(path) === bindingPath) bindingReads += 1;
  return originalReadFileSync.call(this, path, ...rest);
};
syncBuiltinESMExports();
test.after(() => {
  fs.readFileSync = originalReadFileSync;
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

function create(index) {
  return createRouteCMatrixRoomBinding({
    session: {
      id: `p359-session-${index}`,
      sessionName: `P359 ${index}`,
      provider: "claude",
    },
    agentId: `p359-agent-${index}`,
  });
}

function readsDuring(action) {
  const before = bindingReads;
  const result = action();
  return { reads: bindingReads - before, result };
}

function rewriteStoreExternally(mutate, { atomic }) {
  const store = JSON.parse(originalReadFileSync(bindingPath, "utf-8"));
  mutate(store);
  const text = `${JSON.stringify(store, null, 2)}\n`;
  if (atomic) {
    const staged = `${bindingPath}.external`;
    writeFileSync(staged, text);
    renameSync(staged, bindingPath);
  } else {
    writeFileSync(bindingPath, text);
  }
}

test("missing file reads as no binding", () => {
  assert.equal(getRouteCMatrixRoomBinding("p359-session-0"), null);
  assert.deepEqual([...getRouteCMatrixRoomBindings(["p359-session-0"])], [
    ["p359-session-0", null],
  ]);
});

test("Host writes keep the memory store current without another read", () => {
  const created = [];
  const { reads } = readsDuring(() => {
    for (let index = 0; index < 20; index += 1) created.push(create(index));
  });
  // The first create reads nothing (no file); later creates reuse memory.
  assert.equal(reads, 0);
  const lookups = readsDuring(() =>
    created.map((binding) => getRouteCMatrixRoomBinding(binding.host_session_id))
  );
  assert.equal(lookups.reads, 0);
  assert.deepEqual(lookups.result, created);
  assert.deepEqual(
    JSON.parse(readFileSync(bindingPath, "utf-8"))["p359-session-7"],
    created[7]
  );
});

test("a collection-sized burst of lookups parses the file at most once", () => {
  rewriteStoreExternally(() => {}, { atomic: true });
  const ids = Array.from({ length: 20 }, (_, index) => `p359-session-${index}`);
  const { reads, result } = readsDuring(() => {
    const live = ids.slice(0, 8).map((id) => getRouteCMatrixRoomBinding(id));
    const batch = getRouteCMatrixRoomBindings(ids.slice(0, 8));
    const history = ids.slice(8).map((id) => getRouteCMatrixRoomBinding(id));
    const identity = getRouteCMatrixSessionIdentity({
      session: { id: ids[0] },
      agentId: "p359-agent-0",
    });
    return { live, batch, history, identity };
  });
  assert.equal(reads, 1);
  const onDisk = JSON.parse(readFileSync(bindingPath, "utf-8"));
  assert.deepEqual(result.live, ids.slice(0, 8).map((id) => onDisk[id]));
  assert.deepEqual(result.history, ids.slice(8).map((id) => onDisk[id]));
  assert.deepEqual(
    [...result.batch],
    ids.slice(0, 8).map((id) => [id, onDisk[id]])
  );
  assert.equal(result.identity.matrix_room_id, onDisk[ids[0]].matrix_room_id);
});

test("callers receive copies and cannot change the kept store", () => {
  const first = getRouteCMatrixRoomBinding("p359-session-1");
  first.matrix_room_id = "!changed:oysterun.local";
  first.routec_matrix_actor_registry.actors.length = 0;
  getRouteCMatrixRoomBindings(["p359-session-1"]).get(
    "p359-session-1"
  ).host_agent_id = "changed";
  const again = getRouteCMatrixRoomBinding("p359-session-1");
  assert.equal(again.matrix_room_id, "!oysterun-routec-p359-session-1:oysterun.local");
  assert.equal(again.host_agent_id, "p359-agent-1");
  assert.ok(again.routec_matrix_actor_registry.actors.length > 0);
  const created = create(1);
  created.matrix_room_id = "!changed-after-create:oysterun.local";
  assert.equal(
    getRouteCMatrixRoomBinding("p359-session-1").matrix_room_id,
    "!oysterun-routec-p359-session-1:oysterun.local"
  );
});

for (const atomic of [true, false]) {
  test(`an outside ${atomic ? "atomic replace" : "in-place write"} is seen by the next lookup`, () => {
    getRouteCMatrixRoomBinding("p359-session-2");
    const roomId = `!outside-${atomic ? "atomic" : "inplace"}:oysterun.local`;
    rewriteStoreExternally((store) => {
      store["p359-session-2"].matrix_room_id = roomId;
      delete store["p359-session-3"];
    }, { atomic });
    const { reads, result } = readsDuring(() => [
      getRouteCMatrixRoomBinding("p359-session-2"),
      getRouteCMatrixRoomBinding("p359-session-3"),
      getRouteCMatrixRoomBinding("p359-session-2"),
    ]);
    assert.equal(reads, 1);
    assert.equal(result[0].matrix_room_id, roomId);
    assert.equal(result[1], null);
    assert.equal(result[2].matrix_room_id, roomId);
    // Restore session 3 for the next case through the normal Host write.
    create(3);
  });
}

test("a Host write after an outside change keeps the outside entries", () => {
  rewriteStoreExternally((store) => {
    store["p359-outside-only"] = {
      ...store["p359-session-4"],
      host_session_id: "p359-outside-only",
    };
  }, { atomic: true });
  create(20);
  const onDisk = JSON.parse(readFileSync(bindingPath, "utf-8"));
  assert.equal(onDisk["p359-outside-only"].host_session_id, "p359-outside-only");
  assert.equal(onDisk["p359-session-20"].host_session_id, "p359-session-20");
  const { reads, result } = readsDuring(() =>
    getRouteCMatrixRoomBinding("p359-outside-only")
  );
  assert.equal(reads, 0);
  assert.equal(result.host_session_id, "p359-outside-only");
});

test("a removed file reads as no binding and a recreated file is read", () => {
  const saved = originalReadFileSync(bindingPath, "utf-8");
  rmSync(bindingPath);
  assert.equal(getRouteCMatrixRoomBinding("p359-session-5"), null);
  writeFileSync(bindingPath, saved);
  assert.equal(
    getRouteCMatrixRoomBinding("p359-session-5").host_session_id,
    "p359-session-5"
  );
});

test("an invalid outside store still fails instead of serving the old copy", () => {
  writeFileSync(bindingPath, "[]\n");
  assert.throws(
    () => getRouteCMatrixRoomBinding("p359-session-5"),
    /Invalid Route C matrix binding store/
  );
});
