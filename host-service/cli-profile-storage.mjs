import { existsSync, readdirSync, readFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { assertStorageRoot, assertStoragePath, resolveHostStorage, STORAGE_JOURNAL, STORAGE_PROGRESS } from "./storage-layout.mjs";
import {
  initializeHostStorage,
  migrateHostStorage,
} from "./storage-migration.mjs";
import { withStorageLock, hostStorageLockPath } from "./storage-lock.mjs";

function ownsProfileMigration(root) {
  const path = join(root, STORAGE_JOURNAL);
  if (!existsSync(path)) return false;
  assertStoragePath(path);
  let journal;
  try { journal = JSON.parse(readFileSync(path, "utf8")); }
  catch { throw new Error("Invalid global profile migration journal"); }
  return journal.schema === "oysterun_storage_migration" && journal.version === 1 && journal.root === root &&
    journal.binding?.scope === "global_cli_profiles" && journal.binding.root === root &&
    Object.keys(journal.binding).length === 2 && Array.isArray(journal.files) &&
    journal.files.every(file => file === "cli-profiles.json") && !journal.apns_key &&
    Object.keys(journal.legacy_sources || {}).every(file => file === "cli-profiles.json");
}
function profileOnlyRoot(root) {
  const resuming = ownsProfileMigration(root);
  const directories = new Set(["state", "state/migrations", ...(resuming ? ["credentials", "config", "data", "logs", "cache", "runtime"] : [])]);
  const files = new Set(["cli-profiles.json", "state/migrations/storage.lock", ...(resuming ? [STORAGE_JOURNAL, STORAGE_PROGRESS, "credentials/cli-profiles.json"] : [])]);
  const visit = (directory, prefix = "") => {
    assertStorageRoot(directory);
    for (const name of readdirSync(directory)) {
      const tail = prefix ? prefix + "/" + name : name, path = join(root, tail), stat = lstatSync(path);
      if (stat.isDirectory()) { if (!directories.has(tail) || !visit(path, tail)) return false; }
      else {
        assertStoragePath(path);
        if (!files.has(tail) && !/^state\/migrations\/storage\.lock\.recovered-[0-9a-f-]{36}$/.test(tail)) return false;
      }
    }
    return true;
  };
  return visit(root);
}

// A CLI-only user root can migrate without controlling a Host. An existing
// Host root keeps its own current manifest/legacy authority until its normal
// stopped-writer lifecycle performs the complete Host transaction.
export function prepareGlobalCliProfileStorage(
  env = process.env,
  home = homedir()
) {
  if (
    typeof env.OYSTERUN_CLI_PROFILE_PATH === "string" &&
    env.OYSTERUN_CLI_PROFILE_PATH.trim()
  )
    return;
  const root = assertStorageRoot(join(home, ".oysterun"));
  return withStorageLock(hostStorageLockPath(root), () => {
    if (resolveHostStorage(root).version === 2) return;
    if (!profileOnlyRoot(root)) return;
    const binding = { scope: "global_cli_profiles", root };
    if (existsSync(join(root, "cli-profiles.json")))
      return migrateHostStorage(root, {
        binding,
        assertQuiescent: () => {
          if (!profileOnlyRoot(root)) throw new Error("Global profile root acquired another owner");
        },
      });
    return initializeHostStorage(root, { binding });
  });
}
