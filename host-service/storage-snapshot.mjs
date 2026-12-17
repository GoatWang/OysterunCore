import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import {
  HOST_STORAGE_FAMILIES,
  STORAGE_MANIFEST,
  resolveHostStorage,
  assertStorageRoot,
  assertStoragePath,
} from "./storage-layout.mjs";
import { storageMigrationFiles } from "./storage-migration.mjs";
import {
  copyAtomicPrivateFile,
  syncStorageDirectory,
  writeAtomicJsonFile,
  writeAtomicTextFile,
} from "./atomic-file.mjs";

// Collects regular files below `source` into `inputs` (snapshot tail -> source
// path). Symlinks and other entry types are rejected, never followed.
function collectSnapshotInputs(inputs, source, tail) {
  const stat = lstatSync(source, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink())
    throw new Error(
      "Compatibility snapshot cannot follow Host storage symlinks"
    );
  if (stat.isDirectory()) {
    assertStorageRoot(source);
    for (const name of readdirSync(source))
      collectSnapshotInputs(inputs, join(source, name), `${tail}/${name}`);
  } else if (stat.isFile()) {
    assertStoragePath(source);
    inputs.set(tail, source);
  }
  else
    throw new Error("Compatibility snapshot source must be a regular file");
}

function writeSnapshot(layout, inputs, destination) {
  for (const [tail, source] of inputs) {
    if (/\.sqlite-(?:wal|shm)$/.test(tail)) continue;
    const target = join(destination, tail);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    if (tail.endsWith(".sqlite")) {
      const db = new Database(source, { readonly: true });
      try {
        writeAtomicTextFile(target, "");
        db.prepare("VACUUM INTO ?").run(target);
      } finally {
        db.close();
      }
    } else copyAtomicPrivateFile(source, target);
  }
  if (layout.version === 2)
    writeAtomicJsonFile(join(destination, STORAGE_MANIFEST), {
      ...layout.manifest,
      root: destination,
      host_binding: null,
      binding: {
        scope: "compatibility_snapshot",
        source_root: layout.root,
        source_generation: layout.generation,
      },
    });
  return {
    version: layout.version,
    generation: layout.generation,
    files: inputs.size,
  };
}

// Private compatibility input, not a second writable live authority. SQLite's
// online backup API snapshots committed pages consistently with its WAL.
export function snapshotHostStorage(root, destination) {
  const layout = resolveHostStorage(root);
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  const inputs = new Map();
  const collect = (source, tail) => collectSnapshotInputs(inputs, source, tail);
  for (const legacy of Object.keys(HOST_STORAGE_FAMILIES))
    collect(
      layout.path(legacy),
      layout.version === 2 ? HOST_STORAGE_FAMILIES[legacy] : legacy
    );
  if (layout.version === 1)
    for (const legacy of storageMigrationFiles(root))
      collect(join(root, legacy), legacy);
  else {
    collect(
      join(root, "credentials/dashboard.json"),
      "credentials/dashboard.json"
    );
    for (const directory of [
      "credentials/apns",
      "state/lifecycle/operations",
      "credentials/lifecycle",
      "logs/operations",
      "logs/diagnostics",
    ])
      collect(join(root, directory), directory);
  }
  return writeSnapshot(layout, inputs, destination);
}

// The installer's config compatibility check runs the target package's
// readConfig() against a snapshot. That read uses only the Host config, debug
// config, dashboard credential, Cloud identity and (for an invalid port) the
// runtime metadata, plus the v2 storage manifest written below. Only those
// files are copied; databases and other Host data are not.
export const CONFIG_COMPATIBILITY_FAMILIES = Object.freeze([
  "config.json",
  "config.debug.json",
  "cloud_identity.json",
  "run/host-runtime.json",
]);

export function snapshotHostConfigForCompatibility(root, destination) {
  const layout = resolveHostStorage(root);
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  const inputs = new Map();
  for (const legacy of CONFIG_COMPATIBILITY_FAMILIES)
    collectSnapshotInputs(
      inputs,
      layout.path(legacy),
      layout.version === 2 ? HOST_STORAGE_FAMILIES[legacy] : legacy
    );
  if (layout.version === 2)
    collectSnapshotInputs(
      inputs,
      join(root, "credentials/dashboard.json"),
      "credentials/dashboard.json"
    );
  return writeSnapshot(layout, inputs, destination);
}
