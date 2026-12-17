import {
  closeSync,
  chmodSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { syncStorageDirectory } from "./atomic-file.mjs";
import { assertStorageRoot, assertStoragePath } from "./storage-layout.mjs";

function processIdentity(pid) {
  return execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, LC_ALL: "C", LANG: "C" },
  }).trim();
}

// A read-only readiness probe and acquisition use the same process identity.
// Unknown birth encodings never authorize taking a live PID's lock.
export function storageLockOwnerIsAbsent(owner) {
  if (!Number.isInteger(owner?.pid) || owner.pid < 1) throw new Error("Invalid storage lock record");
  try { process.kill(owner.pid, 0); }
  catch (probe) { if (probe.code === "ESRCH") return true; throw probe; }
  if (owner.process_start_encoding !== "ps_lstart_C_v1" || !owner.start) return false;
  try { return processIdentity(owner.pid) !== owner.start; }
  catch {
    try { process.kill(owner.pid, 0); }
    catch (probe) { if (probe.code === "ESRCH") return true; throw probe; }
    throw new Error("Cannot verify storage writer process identity");
  }
}

// No timeout takeover: a live or unverifiable owner always wins. Recovered
// dead-owner records remain available to the transaction's recovery journal.
function canonicalLockPath(path) {
  let parent = resolve(dirname(path));
  if (process.platform === "darwin" && (parent.startsWith("/var/") || parent.startsWith("/tmp/"))) parent = "/private" + parent;
  let existing = parent;
  while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing);
  if (realpathSync(existing) !== existing) throw new Error("Storage lock parent must be a canonical path");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  return join(parent, basename(path));
}

// Validate every existing namespace boundary before the lock creates parents.
// External CLI profile locks deliberately retain their separate file authority.
export function hostStorageLockPath(root) {
  root = assertStorageRoot(root);
  assertStoragePath(join(root, "state"), { directory: true });
  const directory = assertStorageRoot(join(root, "state/migrations"));
  return join(directory, "storage.lock");
}

export function acquireStorageLock(path, { metadata = {}, acceptLegacyOwner = null, validateOwner = null } = {}) {
  path = canonicalLockPath(path);
  const owner = {
    ...metadata,
    pid: process.pid,
    start: processIdentity(process.pid),
    id: randomUUID(),
    process_start_encoding: "ps_lstart_C_v1",
  };
  if (!owner.start) throw new Error("Cannot identify storage writer");
  let fd;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fd = openSync(path, "wx", 0o600);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const stat = lstatSync(path);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.nlink !== 1 ||
        (process.getuid && stat.uid !== process.getuid())
      )
        throw new Error("Invalid storage lock owner");
      const previousBytes = readFileSync(path, "utf8");
      let previous;
      try { previous = JSON.parse(previousBytes); } catch { throw new Error("Invalid storage lock record"); }
      if (!previous || typeof previous !== "object" || Array.isArray(previous)) throw new Error("Invalid storage lock record");
      if (validateOwner && !validateOwner(previous)) throw new Error("Storage lock target binding mismatch");
      const legacy = !previous.start && !previous.id && acceptLegacyOwner?.(previous) === true;
      if (
        !Number.isInteger(previous.pid) ||
        previous.pid < 1 ||
        (!legacy && (!previous.start || !previous.id))
      )
        throw new Error("Invalid storage lock record");
      const absent = storageLockOwnerIsAbsent(previous);
      if (!absent)
        throw Object.assign(
          new Error("Host storage is in use by another writer"),
          { code: "EBUSY" }
        );
      // Serialize dead-owner reclamation itself. Without this exact guard,
      // two reclaimers could rename a newly acquired live lock after a race.
      const recoveryGuard = `${path}.recovery`;
      try {
        mkdirSync(recoveryGuard, { mode: 0o700 });
      } catch (guard) {
        if (guard.code === "EEXIST")
          throw Object.assign(
            new Error("Storage lock recovery already has an owner"),
            { code: "EBUSY" }
          );
        throw guard;
      }
      try {
        const current = lstatSync(path);
        if (
          current.ino !== stat.ino ||
          readFileSync(path, "utf8") !== previousBytes
        )
          throw new Error("Storage lock identity changed");
        const recovered = `${path}.recovered-${owner.id}`;
        renameSync(path, recovered);
        chmodSync(recovered, 0o600);
        syncStorageDirectory(dirname(path));
      } finally {
        rmdirSync(recoveryGuard);
      }
    }
  }
  if (fd === undefined) throw new Error("Cannot acquire Host storage lock");
  try {
    writeFileSync(fd, JSON.stringify(owner));
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    syncStorageDirectory(dirname(path));
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    throw error;
  }
  let released = false;
  return () => {
    if (released) return;
    if (
      existsSync(path) &&
      JSON.parse(readFileSync(path, "utf8")).id === owner.id
    ) {
      unlinkSync(path);
      syncStorageDirectory(dirname(path));
    }
    released = true;
  };
}

const heldLocks = new Set();
export function withStorageLock(path, action) {
  path = canonicalLockPath(path);
  if (heldLocks.has(path)) return action();
  const release = acquireStorageLock(path);
  heldLocks.add(path);
  try {
    const result = action();
    if (result && typeof result.then === "function")
      throw new Error("Storage lock action must be synchronous");
    return result;
  } finally {
    heldLocks.delete(path);
    release();
  }
}
