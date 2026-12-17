import {
  CLOUD_IDENTITY_KEYS,
  DEBUG_CONFIG_KEYS,
} from "./config-storage-shape.mjs";
import {
  normalizeCloudIdentity,
  hasCloudIdentityValue,
} from "./cloud-identity-envelope.mjs";
import { rebindStorageJson } from "./storage-references.mjs";
import { hashDashboardPassword, verifyDashboardPassword } from "./dashboard-password.mjs";
import { rebindStorageDatabase } from "./storage-database.mjs";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  writeSync,
} from "node:fs";
import { dirname, join, relative, resolve, basename, isAbsolute, sep } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import {
  HOST_STORAGE_FAMILIES,
  STORAGE_JOURNAL,
  STORAGE_PROGRESS,
  STORAGE_LAYOUT_SCHEMA,
  STORAGE_LAYOUT_VERSION,
  STORAGE_MANIFEST,
  assertStoragePath,
  assertStorageRoot,
  resolveHostStorage,
  storageRelativePath,
  legacyStorageRelativePath,
  rebindableLifecycleReceipt,
  unparsedLifecycleHistory,
} from "./storage-layout.mjs";
import {
  copyAtomicPrivateFile,
  hashStorageFile,
  syncStorageDirectory,
  writeAtomicJsonFile,
  writeAtomicTextFile,
} from "./atomic-file.mjs";
import { withStorageLock, hostStorageLockPath } from "./storage-lock.mjs";

const DASHBOARD_KEYS = ["dashboard_user", "dashboard_password_hash"];
const CATEGORIES = [
  "credentials",
  "config",
  "data",
  "state",
  "logs",
  "cache",
  "runtime",
];
const structuredReferences = (file) =>
  file.endsWith(".json") &&
  !file.startsWith("uploads/") &&
  (!file.startsWith("matrix/media/") ||
    file === "matrix/media/media-index.json") &&
  !file.startsWith("operation_logs/continuity-") &&
  file !== "config.json";
const digest = (body) => createHash("sha256").update(body).digest("hex");
function privateDirectory(path) {
  assertStorageRoot(path);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}
function readObject(path) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("Invalid Host storage JSON object");
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid Host storage JSON object");
  return value;
}
// Only the key explicitly referenced by the legacy APNs envelope is owned.
// External overrides and unrelated key-looking files retain their owner.
export function storageMigrationApnsKey(root) {
  const path = join(root, "apns.local.json");
  if (!existsSync(path)) return null;
  assertStoragePath(path);
  const original = readObject(path).key_path;
  if (typeof original !== "string" || !original.trim()) return null;
  const source = resolve(root, original.trim());
  const tail = relative(root, source);
  if (!tail || tail === ".." || tail.startsWith(".." + sep) || isAbsolute(tail)) return null;
  if (!existsSync(source)) return null; // Preserve the existing unconfigured result.
  assertStorageRoot(dirname(source));
  assertStoragePath(source);
  if (lstatSync(source).nlink !== 1) throw new Error("APNs key must have one invoking-user owner");
  if (storageRelativePath(tail) !== tail) throw new Error("APNs key overlaps another Host storage family");
  return { legacy: tail, current: join("credentials/apns", basename(source)), original };
}
function apnsKeyDestination(root, key, file) {
  if (!key || file !== key.legacy) return storageRelativePath(file);
  if (typeof key.legacy !== "string" || resolve(root, key.legacy) !== join(root, key.legacy) ||
      key.legacy.split(/[\\/]/).some(part => part === ".." || part === ".") ||
      key.current !== join("credentials/apns", basename(key.legacy)))
    throw new Error("Invalid APNs migration key binding");
  return key.current;
}

function manifest(root, generation, binding, apnsKey = null) {
  return {
    schema: STORAGE_LAYOUT_SCHEMA,
    version: STORAGE_LAYOUT_VERSION,
    root,
    generation,
    commit_state: "committed",
    binding,
    paths: HOST_STORAGE_FAMILIES,
    ...(apnsKey ? { apns_key: apnsKey } : {}),
  };
}
function walk(root, directory = root, acceptFile = null) {
  if (!existsSync(directory)) return [];
  assertStorageRoot(directory);
  const files = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    const stat = lstatSync(path);
    if (stat.isDirectory()) files.push(...walk(root, path, acceptFile));
    else {
      if (acceptFile && !acceptFile(relative(root, path))) continue;
      if (stat.isSymbolicLink())
        throw new Error("Symlink in Host storage migration family");
      assertStoragePath(path);
      files.push(relative(root, path));
    }
  }
  return files;
}
export function storageMigrationFiles(root) {
  root = assertStorageRoot(root);
  const files = new Set();
  for (const old of Object.keys(HOST_STORAGE_FAMILIES)) {
    const source = join(root, old);
    if (!existsSync(source)) continue;
    const stat = lstatSync(source);
    if (stat.isDirectory())
      for (const tail of walk(source)) files.add(`${old}/${tail}`);
    else {
      assertStoragePath(source);
      files.add(old);
    }
    if (old.endsWith(".sqlite"))
      for (const suffix of ["-wal", "-shm"])
        if (existsSync(source + suffix)) files.add(old + suffix);
  }
  // These directories mix known products and unknown historical evidence.
  for (const directory of ["operation_logs", "run", "frp", "telemetry"]) {
    for (const tail of walk(join(root, directory))) {
      const old = `${directory}/${tail}`;
      if (storageRelativePath(old) !== old) files.add(old);
    }
  }
  const apnsKey = storageMigrationApnsKey(root);
  if (apnsKey) files.add(apnsKey.legacy);
  return [...files].sort();
}

export function initializeHostStorage(root, { binding = {} } = {}) {
  root = assertStorageRoot(root);
  if (existsSync(join(root, STORAGE_MANIFEST))) return resolveHostStorage(root);
  if (storageMigrationFiles(root).length)
    throw new Error("Existing Host requires a coordinated storage migration");
  privateDirectory(root);
  for (const category of CATEGORIES) privateDirectory(join(root, category));
  return withStorageLock(hostStorageLockPath(root), () => {
    if (!existsSync(join(root, STORAGE_MANIFEST)))
      writeAtomicJsonFile(
        join(root, STORAGE_MANIFEST),
        manifest(root, randomUUID(), binding)
      );
    return resolveHostStorage(root);
  });
}

// A claim on a destination is one appended line, written and synced for a
// batch of files before any of them is copied, so its cost per file is fixed.
// The journal absorbs these records at its next full write. A torn final line
// claims nothing; every file is copied again when a generation resumes.
// A batch holds at most COPY_BATCH files and COPY_BATCH_BYTES of prepared
// (transformed) content.
const COPY_BATCH = 256;
const COPY_BATCH_BYTES = 64 * 1024 * 1024;
function readProgress(root, generation) {
  const path = join(root, STORAGE_PROGRESS);
  if (!existsSync(path)) return [];
  assertStoragePath(path);
  const lines = readFileSync(path, "utf8").split("\n");
  lines.pop();
  const files = [];
  for (const line of lines) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      throw new Error("Invalid Host storage migration progress");
    }
    if (
      !record ||
      typeof record.generation !== "string" ||
      typeof record.file !== "string"
    )
      throw new Error("Invalid Host storage migration progress");
    if (record.generation === generation) files.push(record.file);
  }
  return files;
}
function readJournal(root, journalPath) {
  const journal = readObject(journalPath);
  if (Array.isArray(journal.files) && typeof journal.generation === "string") {
    const owned = new Set(journal.files);
    for (const file of readProgress(root, journal.generation))
      if (!owned.has(file)) {
        owned.add(file);
        journal.files.push(file);
      }
  }
  return journal;
}
function progressRecorder(root, generation) {
  const path = join(root, STORAGE_PROGRESS);
  assertStoragePath(path);
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW,
    0o600
  );
  syncStorageDirectory(dirname(path));
  return {
    record(files) {
      if (!files.length) return;
      const lines = Buffer.from(
        files.map((file) => JSON.stringify({ generation, file }) + "\n").join("")
      );
      for (let offset = 0; offset < lines.length; )
        offset += writeSync(fd, lines, offset);
      fsyncSync(fd);
    },
    close: () => closeSync(fd),
  };
}
// Syncs each written directory and every ancestor up to the root once.
function syncStorageTree(root, directories) {
  const pending = new Set();
  for (let directory of directories)
    for (; directory.startsWith(root + sep); directory = dirname(directory))
      pending.add(directory);
  for (const directory of pending) syncStorageDirectory(directory);
  syncStorageDirectory(root);
}
function clearProgress(root) {
  const path = join(root, STORAGE_PROGRESS);
  if (!existsSync(path)) return;
  assertStoragePath(path);
  rmSync(path);
  syncStorageDirectory(dirname(path));
}

function forwardJournal(root, binding) {
  const journalPath = join(root, STORAGE_JOURNAL);
  const journal = existsSync(journalPath)
    ? readJournal(root, journalPath)
    : {
        schema: "oysterun_storage_migration",
        version: 1,
        root,
        generation: randomUUID(),
        binding,
        phase: "prepare",
        files: [],
      };
  if (
    journal.schema !== "oysterun_storage_migration" ||
    journal.version !== 1 ||
    journal.root !== root ||
    JSON.stringify(journal.binding) !== JSON.stringify(binding)
  )
    throw new Error("Storage migration journal binding mismatch");
  if (journal.phase === "rolled-back")
    return {
      ...journal,
      previous_generation: journal.generation,
      generation: randomUUID(),
      direction: "forward",
      phase: "prepare",
      rebuild_owned_paths: true,
    };
  return journal;
}
const rebuildsOwnedPaths = (journal) =>
  journal.rebuild_owned_paths === true &&
  typeof journal.previous_generation === "string";
// After a rollback the retired v2 tree may still receive writes from a
// lifecycle writer that resolved its path before the reverse projection.
// Only a destination the rolled-back generation projected back may be
// rebuilt; its stale bytes stay private evidence, never a second authority.
const mayRebuildDestination = (journal, file) =>
  rebuildsOwnedPaths(journal) &&
  Object.hasOwn(journal.reverse_writes || {}, file);
// A resumed generation is not finished: its earlier copies are never adopted.
// Every surviving legacy source is copied again, so only a destination this
// lineage wrote whose legacy source has since been deleted needs retiring.
function staleDestinations(root, journal, files, apnsKey) {
  const current = new Set(files);
  return [...new Set([...journal.files, ...Object.keys(journal.reverse_writes || {})])]
    .filter((file) => !current.has(file) && !existsSync(join(root, file)))
    .filter((file) => existsSync(join(root, apnsKeyDestination(root, apnsKey, file))))
    .sort();
}
// The config split destinations were written by this generation once its
// config.json copy completed; a resumed generation recomputes them from the
// current legacy config instead of treating its own output as a conflict.
const ownsSplitDestinations = (journal) =>
  rebuildsOwnedPaths(journal) || journal.files.includes("config.json");
function migrationApnsKey(root, journal) {
  const apnsKey = storageMigrationApnsKey(root);
  if (journal.apns_key && JSON.stringify(journal.apns_key) !== JSON.stringify(apnsKey) && !rebuildsOwnedPaths(journal))
    throw new Error("APNs migration key binding changed before commit");
  return apnsKey;
}
// Space for what this generation must newly write. A destination this lineage
// already owns is replaced in place, so only its growth counts, plus one staged
// copy of the largest such file while it is replaced.
function assertMigrationCapacity(root, files, owned, apnsKey) {
  let bytes = 0n,
    staged = 0n;
  for (const file of files) {
    const size = BigInt(lstatSync(join(root, file)).size);
    const existing = owned.has(file)
      ? lstatSync(join(root, apnsKeyDestination(root, apnsKey, file)), {
          throwIfNoEntry: false,
        })
      : null;
    if (existing?.isFile()) {
      const prior = BigInt(existing.size);
      if (size > prior) bytes += size - prior;
      if (size > staged) staged = size;
    } else bytes += size;
  }
  const capacity = statfsSync(root, { bigint: true });
  if (capacity.bavail * capacity.bsize < bytes * 2n + staged + 1048576n)
    throw new Error("Insufficient free space for Host storage snapshot");
}
function migrationPaths(root, apnsKey, file) {
  const source = join(root, file),
    destination = join(root, apnsKeyDestination(root, apnsKey, file));
  assertStorageRoot(dirname(source));
  assertStorageRoot(dirname(destination));
  assertStoragePath(source);
  assertStoragePath(destination);
  return { source, destination, executable: /^frp\/[^/]+\/frpc$/.test(file) };
}
// Every other family, including unparsed continuity history, is an exact copy.
const transformedFamily = (file) =>
  structuredReferences(file) ||
  Boolean(rebindableLifecycleReceipt(file)) ||
  file === "config.json";
// Computes the migrated bytes without writing; `writes` are the split config
// destinations, already checked for conflicts.
function transformLegacyFile({
  root,
  file,
  source,
  body,
  apnsKey,
  rebuildingOwnedPaths,
  ownsSplit,
  rebind,
  generation,
  binding,
}) {
  const writes = [];
  let next = body;
  if (structuredReferences(file)) next = rebindStorageJson(body, root);
  if (file === "apns.local.json" && apnsKey)
    next = Buffer.from(JSON.stringify({ ...JSON.parse(next), key_path: apnsKey.current }, null, 2) + "\n");
  if (file === "cloud_identity.json")
    next = Buffer.from(
      JSON.stringify(normalizeCloudIdentity(readObject(source)), null, 2) +
        "\n"
    );
  if (file === "config.json") {
    const config = readObject(source),
      credentials = {};
    const cloudPath = join(root, "cloud_identity.json");
    const existingCloud = existsSync(cloudPath)
      ? normalizeCloudIdentity(readObject(cloudPath))
      : {};
    const cloud = hasCloudIdentityValue(existingCloud)
      ? existingCloud
      : normalizeCloudIdentity(
          Object.fromEntries(
            CLOUD_IDENTITY_KEYS.filter((key) =>
              Object.hasOwn(config, key)
            ).map((key) => [key, config[key]])
          )
        );
    for (const key of CLOUD_IDENTITY_KEYS) delete config[key];
    if (hasCloudIdentityValue(cloud)) {
      const destination = join(root, "credentials/cloud_identity.json");
      if (
        existsSync(destination) &&
        !ownsSplit &&
        JSON.stringify(readObject(destination)) !== JSON.stringify(cloud)
      )
        throw new Error("Conflicting Host Cloud destination");
      writes.push([destination, cloud]);
    }
    const debugPath = join(root, "config.debug.json");
    const debug = Object.fromEntries(
      DEBUG_CONFIG_KEYS.filter((key) => Object.hasOwn(config, key)).map(
        (key) => [key, config[key]]
      )
    );
    if (existsSync(debugPath)) Object.assign(debug, readObject(debugPath));
    for (const key of DEBUG_CONFIG_KEYS) delete config[key];
    if (Object.keys(debug).length) {
      const destination = join(root, "config/debug.json");
      if (
        existsSync(destination) &&
        !ownsSplit &&
        JSON.stringify(readObject(destination)) !== JSON.stringify(debug)
      )
        throw new Error("Conflicting Host debug destination");
      writes.push([destination, debug]);
    }
    for (const key of DASHBOARD_KEYS) {
      if (Object.hasOwn(config, key)) credentials[key] = config[key];
      delete config[key];
    }
    const grant = join(root, "credentials/dashboard.json");
    const legacyPassword = config.dashboard_password;
    delete config.dashboard_password;
    if ((!credentials.dashboard_password_hash ||
         (typeof credentials.dashboard_password_hash === "string" && !credentials.dashboard_password_hash.trim())) &&
        typeof legacyPassword === "string" && legacyPassword.trim()) {
      // Reuse an already staged hash on crash retry. Hashing with a new salt
      // would make the same credential appear to conflict with itself.
      const stagedHash = existsSync(grant) && !rebuildingOwnedPaths
        ? readObject(grant).dashboard_password_hash : null;
      if (stagedHash && verifyDashboardPassword(legacyPassword, stagedHash))
        credentials.dashboard_password_hash = stagedHash;
      else if (stagedHash && !ownsSplit)
        throw new Error("Conflicting Host dashboard destination");
      else credentials.dashboard_password_hash = hashDashboardPassword(legacyPassword);
    }
    if (
      existsSync(grant) &&
      !ownsSplit &&
      JSON.stringify(readObject(grant)) !== JSON.stringify(credentials)
    )
      throw new Error("Conflicting Host dashboard destination");
    writes.push([grant, credentials]);
    next = Buffer.from(JSON.stringify(config, null, 2) + "\n");
  }
  if (rebindableLifecycleReceipt(file)) {
    if (typeof rebind !== "function")
      throw new Error(
        "Lifecycle receipt requires verified coordinator rebind"
      );
    next = rebind({
      root,
      file,
      body: next,
      generation,
      binding,
    });
    if (!Buffer.isBuffer(next) && typeof next !== "string")
      throw new Error("Invalid lifecycle receipt rebind");
  }
  return { next, writes };
}

// No-write pre-check for the update coordinator: the same classification,
// path, conflict, JSON and receipt-rebind checks as migrateHostStorage, read
// against the live folder before the selected Host is stopped. It takes no
// lock and needs no quiescence because it never writes.
export function planHostStorageMigration(root, { binding, rebind = null } = {}) {
  root = assertStorageRoot(root);
  if (!binding || typeof binding !== "object")
    throw new Error("Storage migration pre-check requires the exact binding");
  if (resolveHostStorage(root).version === 2)
    return { required: false, files: 0, unparsed_lifecycle_history: [], stale_destinations: [] };
  const journal = forwardJournal(root, binding);
  const rebuildingOwnedPaths = rebuildsOwnedPaths(journal);
  const apnsKey = migrationApnsKey(root, journal);
  const files = storageMigrationFiles(root);
  const stale = staleDestinations(root, journal, files, apnsKey);
  const owned = new Set(journal.files);
  assertMigrationCapacity(root, files, owned, apnsKey);
  for (const file of files) {
    try {
      const { source, destination } = migrationPaths(root, apnsKey, file);
      let next = null;
      if (transformedFamily(file))
        next = transformLegacyFile({
          root,
          file,
          source,
          body: readFileSync(source),
          apnsKey,
          rebuildingOwnedPaths,
          ownsSplit: ownsSplitDestinations(journal),
          rebind,
          generation: journal.generation,
          binding,
        }).next;
      if (
        existsSync(destination) &&
        !owned.has(file) &&
        (next === null
          ? hashStorageFile(destination) !== hashStorageFile(source)
          : digest(readFileSync(destination)) !== digest(next)) &&
        !mayRebuildDestination(journal, file)
      )
        throw new Error("Conflicting Host storage destination");
    } catch (error) {
      // A JSON parser message can quote file content; name the rule only.
      const reason =
        error instanceof SyntaxError ? "Invalid Host storage JSON" : error.message;
      throw Object.assign(new Error(`${file}: ${reason}`), {
        code: "OYSTERUN_STORAGE_MIGRATION_PRECHECK_FAILED",
        storage_file: file,
      });
    }
  }
  return {
    required: true,
    files: files.length,
    unparsed_lifecycle_history: files.filter(unparsedLifecycleHistory),
    stale_destinations: stale,
  };
}

// Lifecycle owns quiescence, process/service identity, package compatibility and
// production exclusion. This engine never stops a Host or infers those grants.
// assertQuiescent must remain valid until this synchronous transaction returns.
export function migrateHostStorage(
  root,
  {
    assertQuiescent,
    binding,
    checkpoint = () => {},
    rebind = null,
    finalize = () => {},
  } = {}
) {
  root = assertStorageRoot(root);
  if (
    typeof assertQuiescent !== "function" ||
    !binding ||
    typeof binding !== "object"
  )
    throw new Error(
      "Storage migration requires lifecycle quiescence and exact binding"
    );
  assertQuiescent(root, binding);
  privateDirectory(root);
  privateDirectory(join(root, "state/migrations"));
  return withStorageLock(hostStorageLockPath(root), () => {
    const current = resolveHostStorage(root);
    const journalPath = join(root, STORAGE_JOURNAL);
    if (current.version === 2) {
      if (existsSync(journalPath)) {
        const pending = readObject(journalPath);
        if (
          pending.schema !== "oysterun_storage_migration" ||
          pending.version !== 1 ||
          pending.root !== root ||
          pending.generation !== current.generation ||
          JSON.stringify(pending.binding) !== JSON.stringify(binding)
        )
          throw new Error("Committed Host storage journal binding mismatch");
        if (pending.direction === "reverse")
          throw new Error(
            "Host storage rollback requires its retained recovery continuation"
          );
        if (pending.phase !== "committed") {
          assertQuiescent(root, binding);
          finalize({ root, layout: current, transaction: pending });
          checkpoint("service-reference-finalize");
          writeAtomicJsonFile(journalPath, { ...pending, phase: "committed" });
        }
      }
      return current;
    }
    const journal = forwardJournal(root, binding);
    const rebuildingOwnedPaths = rebuildsOwnedPaths(journal);
    const save = (phase) => {
      journal.phase = phase;
      writeAtomicJsonFile(journalPath, journal);
      checkpoint(phase);
    };
    const retireConflictingDestination = (file, destination) => {
      if (!mayRebuildDestination(journal, file))
        throw new Error("Conflicting Host storage destination");
      const prior = journal.retired_destination_writes?.[file] || [];
      const observed = hashStorageFile(destination);
      if (
        prior.some(
          (path) =>
            existsSync(join(root, path)) &&
            hashStorageFile(join(root, path)) === observed
        )
      )
        return;
      const retained = join(
        "credentials/migrations/storage-v2-retired-writes",
        journal.previous_generation,
        `${relative(root, destination)}.${randomUUID()}`
      );
      copyAtomicPrivateFile(destination, join(root, retained));
      journal.retired_destination_writes = {
        ...(journal.retired_destination_writes || {}),
        [file]: [...prior, retained],
      };
      writeAtomicJsonFile(journalPath, journal);
    };
    const apnsKey = migrationApnsKey(root, journal);
    journal.apns_key = apnsKey;
    save("prepare");
    // The journal now holds every absorbed record, so a new record never
    // continues a torn line.
    clearProgress(root);
    const files = storageMigrationFiles(root);
    // Unparsed continuity history is copied byte-for-byte; the record lists it.
    journal.unparsed_lifecycle_history = files.filter(unparsedLifecycleHistory);
    assertMigrationCapacity(root, files, new Set(journal.files), apnsKey);
    for (const file of staleDestinations(root, journal, files, apnsKey)) {
      const destination = join(root, apnsKeyDestination(root, apnsKey, file));
      assertStoragePath(destination);
      const retained = join(
        "credentials/migrations/storage-v2-retired-writes",
        journal.generation,
        `${relative(root, destination)}.${randomUUID()}`
      );
      mkdirSync(dirname(join(root, retained)), { recursive: true, mode: 0o700 });
      renameSync(destination, join(root, retained));
      journal.retired_stale_destinations = {
        ...(journal.retired_stale_destinations || {}),
        [file]: retained,
      };
      journal.files = journal.files.filter((name) => name !== file);
      save(`retire:${file}`);
    }
    const ownsSplit = ownsSplitDestinations(journal);
    for (const category of CATEGORIES) privateDirectory(join(root, category));
    const transform = (file, source) => {
      const body = readFileSync(source);
      return {
        body,
        ...transformLegacyFile({
          root,
          file,
          source,
          body,
          apnsKey,
          rebuildingOwnedPaths,
          ownsSplit,
          rebind,
          generation: journal.generation,
          binding,
        }),
      };
    };
    // Each source is read once here; its digest is the bytes written. The
    // proof before commit reads every source again to detect a later change.
    const sourceDigests = new Map();
    const owned = new Set(journal.files);
    const progress = progressRecorder(root, journal.generation);
    const written = new Set();
    try {
      for (let start = 0; start < files.length; ) {
        const batch = [];
        let preparedBytes = 0;
        while (
          start < files.length &&
          batch.length < COPY_BATCH &&
          preparedBytes < COPY_BATCH_BYTES
        ) {
          const file = files[start++];
          const paths = migrationPaths(root, apnsKey, file);
          chmodSync(paths.source, paths.executable ? 0o755 : 0o600);
          let prepared = null;
          // Every check runs before the generation claims the file below: a
          // transformed file's own destination and, for config.json, its split
          // credential, Cloud and debug destinations (ownsSplitDestinations
          // trusts a claimed config.json). A destination this generation does
          // not own is retired when it differs.
          if (transformedFamily(file)) {
            prepared = transform(file, paths.source);
            preparedBytes += prepared.body.length + Buffer.byteLength(prepared.next);
            if (
              existsSync(paths.destination) &&
              !owned.has(file) &&
              digest(readFileSync(paths.destination)) !== digest(prepared.next)
            )
              retireConflictingDestination(file, paths.destination);
          } else if (
            existsSync(paths.destination) &&
            !owned.has(file) &&
            hashStorageFile(paths.destination) !== hashStorageFile(paths.source)
          )
            retireConflictingDestination(file, paths.destination);
          batch.push({ file, paths, prepared });
        }
        // One durable claim for the batch precedes any write it covers. Every
        // claimed file is copied again on resume, so a claim never adopts bytes.
        // config.json is claimed only after its split destinations are written,
        // because ownsSplitDestinations reads that claim as "written".
        const claim = (files) => {
          const claims = files.filter((file) => !owned.has(file));
          progress.record(claims);
          for (const file of claims) {
            owned.add(file);
            journal.files.push(file);
          }
        };
        claim(batch.map(({ file }) => file).filter((file) => file !== "config.json"));
        for (const { file, paths, prepared } of batch) {
          const { source, destination, executable } = paths;
          if (!transformedFamily(file)) {
            const copied = copyAtomicPrivateFile(source, destination, {
              mode: executable ? 0o755 : 0o600,
              syncDirectory: false,
            });
            sourceDigests.set(file, copied.sha256);
          } else {
            const { body, next, writes } = prepared;
            sourceDigests.set(file, digest(body));
            for (const [path, value] of writes) writeAtomicJsonFile(path, value);
            writeAtomicTextFile(destination, next, "utf8", { syncDirectory: false });
            if (executable) chmodSync(destination, 0o755);
            if (file === "config.json") claim([file]);
          }
          written.add(dirname(destination));
          checkpoint(`copy:${file}`);
        }
      }
    } finally {
      progress.close();
    }
    for (const file of files.filter((file) => file.endsWith(".sqlite")))
      rebindStorageDatabase(join(root, storageRelativePath(file)), root);
    save("rebind");
    clearProgress(root);
    // Copies skipped their per-file directory sync; every new entry is durable
    // before the manifest can commit.
    syncStorageTree(root, written);
    for (const [file, originalDigest] of sourceDigests)
      if (hashStorageFile(join(root, file)) !== originalDigest)
        throw new Error("Host storage changed before authority commit");
    assertQuiescent(root, binding);
    journal.legacy_sources = Object.fromEntries(sourceDigests);
    writeAtomicJsonFile(journalPath, journal);
    checkpoint("legacy-source-proof");
    checkpoint("before-commit");
    writeAtomicJsonFile(
      join(root, STORAGE_MANIFEST),
      manifest(root, journal.generation, binding, apnsKey)
    );
    checkpoint("after-commit");
    finalize({ root, layout: resolveHostStorage(root), transaction: journal });
    checkpoint("service-reference-finalize");
    save("committed");
    // Old snapshots remain recovery evidence, never a second read/write source.
    // Their exact retirement belongs to lifecycle's no-consumer/no-evidence gate.
    return resolveHostStorage(root);
  });
}

// Reverse copies the current v2 contents, including writes made after commit.
// It deliberately requires the same external stopped-writer guard and verified
// reference rebind as forward migration; it never restores a stale snapshot.
export function rollbackHostStorage(
  root,
  {
    assertQuiescent,
    binding,
    rebind = null,
    checkpoint = () => {},
    finalizeReverse = () => {},
  } = {}
) {
  root = assertStorageRoot(root);
  if (typeof assertQuiescent !== "function" || !binding)
    throw new Error(
      "Storage rollback requires lifecycle quiescence and exact binding"
    );
  assertQuiescent(root, binding);
  return withStorageLock(hostStorageLockPath(root), () => {
    const current = resolveHostStorage(root);
    if (
      current.version !== 2 ||
      JSON.stringify(current.manifest.binding) !== JSON.stringify(binding)
    )
      throw new Error("Storage rollback generation binding mismatch");
    const journal = readObject(join(root, STORAGE_JOURNAL));
    if (journal.generation !== current.generation)
      throw new Error("Storage rollback journal generation mismatch");
    if (JSON.stringify(journal.apns_key || null) !== JSON.stringify(current.manifest.apns_key || null))
      throw new Error("APNs rollback key binding mismatch");
    const apnsKey = journal.apns_key;
    journal.direction = "reverse";
    journal.phase = "reverse-prepared";
    writeAtomicJsonFile(join(root, STORAGE_JOURNAL), journal);
    // Include newly created files in every known v2 family, not just the snapshot.
    const files = new Set(journal.files);
    for (const [old, next] of Object.entries(HOST_STORAGE_FAMILIES)) {
      const destination = join(root, next);
      if (!existsSync(destination)) continue;
      if (lstatSync(destination).isDirectory())
        for (const tail of walk(destination)) files.add(`${old}/${tail}`);
      else files.add(old);
    }
    for (const area of [
      "credentials/lifecycle",
      "state/lifecycle/operations",
      "logs/operations",
      "logs/diagnostics",
      "runtime",
      "cache/frp",
      "state/telemetry",
    ]) {
      for (const tail of walk(
        join(root, area),
        join(root, area),
        area === "runtime"
          ? (tail) =>
              legacyStorageRelativePath(`${area}/${tail}`) !== `${area}/${tail}`
          : null
      )) {
        const active = `${area}/${tail}`;
        const old = legacyStorageRelativePath(active);
        if (old !== active) files.add(old);
      }
    }
    const staged = [];
    for (const old of files) {
      const source = join(root, apnsKeyDestination(root, apnsKey, old));
      if (!existsSync(source)) {
        staged.push({ old, deleted: true });
        continue;
      }
      if (!transformedFamily(old)) {
        staged.push({ old, source });
        continue;
      }
      let body = readFileSync(source);
      if (structuredReferences(old))
        body = rebindStorageJson(body, root, { reverse: true });
      if (old === "apns.local.json" && apnsKey) {
        const apns = JSON.parse(body);
        if (apns.key_path === apnsKey.current || apns.key_path === join(root, apnsKey.current))
          apns.key_path = apnsKey.original;
        body = JSON.stringify(apns, null, 2) + "\n";
      }
      if (old === "config.json")
        body =
          JSON.stringify(
            {
              ...readObject(source),
              ...readObject(join(root, "credentials/dashboard.json")),
            },
            null,
            2
          ) + "\n";
      if (rebindableLifecycleReceipt(old)) {
        if (!rebind)
          throw new Error(
            "Rollback receipt requires verified coordinator rebind"
          );
        body = rebind({ root, file: old, body, generation: "legacy", binding });
      }
      staged.push({ old, body });
    }
    checkpoint("reverse-prepared");
    // Digest of the bytes each copy wrote; only the database group changes
    // again afterwards, in the reference rewrite below.
    const written = new Map();
    const touched = new Set();
    for (const file of staged) {
      const legacy = join(root, file.old);
      assertStorageRoot(dirname(legacy));
      assertStoragePath(legacy);
      // An uncooperative v1 binary may have written a retired path. Preserve
      // those bytes privately before projecting the latest authoritative v2
      // data back to v1; they never become a second import/write authority.
      if (existsSync(legacy)) {
        const observed = hashStorageFile(legacy);
        const expected = [
          journal.legacy_sources?.[file.old],
          journal.reverse_writes?.[file.old],
        ];
        if (journal.legacy_sources && !expected.includes(observed)) {
          const prior = journal.legacy_anomalies?.[file.old] || [];
          if (
            !prior.some(
              (path) =>
                existsSync(join(root, path)) &&
                hashStorageFile(join(root, path)) === observed
            )
          ) {
            const retained = join(
              "credentials/migrations/storage-v2-legacy-writes",
              current.generation,
              `${file.old}.${randomUUID()}`
            );
            copyAtomicPrivateFile(legacy, join(root, retained));
            journal.legacy_anomalies ||= {};
            journal.legacy_anomalies[file.old] = [...prior, retained];
            writeAtomicJsonFile(join(root, STORAGE_JOURNAL), journal);
          }
        }
      }
      touched.add(dirname(legacy));
      if (file.deleted) rmSync(join(root, file.old), { force: true });
      else {
        if (file.source)
          written.set(
            file.old,
            copyAtomicPrivateFile(file.source, join(root, file.old), {
              mode: /^frp\/[^/]+\/frpc$/.test(file.old) ? 0o755 : 0o600,
              syncDirectory: false,
            }).sha256
          );
        else {
          writeAtomicTextFile(join(root, file.old), file.body, "utf8", { syncDirectory: false });
          written.set(file.old, digest(file.body));
        }
        if (/^frp\/[^/]+\/frpc$/.test(file.old))
          chmodSync(join(root, file.old), 0o755);
      }
    }
    for (const file of files)
      if (file.endsWith(".sqlite") && existsSync(join(root, file)))
        rebindStorageDatabase(join(root, file), root, { reverse: true });
    // Every projected legacy entry is durable before the manifest is removed.
    syncStorageTree(root, touched);
    const rewritten = (file) =>
      /\.sqlite(?:-wal|-shm)?$/.test(file) || !written.has(file);
    journal.reverse_writes = Object.fromEntries(
      [...files]
        .filter((file) => existsSync(join(root, file)))
        .map((file) => [
          file,
          rewritten(file) ? hashStorageFile(join(root, file)) : written.get(file),
        ])
    );
    writeAtomicJsonFile(join(root, STORAGE_JOURNAL), journal);
    assertQuiescent(root, binding);
    checkpoint("before-reverse-commit");
    finalizeReverse({ root, layout: current, transaction: journal });
    checkpoint("reverse-service-finalized");
    rmSync(join(root, STORAGE_MANIFEST));
    syncStorageDirectory(dirname(join(root, STORAGE_MANIFEST)));
    writeAtomicJsonFile(join(root, STORAGE_JOURNAL), {
      ...journal,
      phase: "rolled-back",
    });
    checkpoint("after-reverse-commit");
    return resolveHostStorage(root);
  });
}
