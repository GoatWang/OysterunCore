import { hostStoragePath, resolveHostStorage, hostStackSiblingRoot } from "./storage-layout.mjs";
import { basename, dirname, join } from "node:path";

// Pure path contract shared by storage and lifecycle ownership inspection.
export function routeCMatrixJsonStoragePath(configDir, configuredPath) {
  if (typeof configuredPath === "string" && configuredPath.trim()) return configuredPath.trim();
  const explicit = hostStackSiblingRoot(configDir);
  const stackRoot = explicit || (resolveHostStorage(configDir).version === 1 && basename(configDir) === "host" ? dirname(configDir) : configDir);
  return stackRoot !== configDir ? join(stackRoot, "matrix", "homeserver.db") : hostStoragePath(configDir, "matrix", "homeserver.db");
}

export function routeCMatrixSQLiteStoragePath(jsonStoragePath) {
  return join(dirname(jsonStoragePath), "homeserver.sqlite");
}

export function routeCMatrixAuxiliaryPath(configDir, sqlitePath, suffix) {
  const expected = hostStoragePath(configDir, 'matrix/homeserver.sqlite');
  // A sibling or constructor/explicit store path keeps its established owner.
  if (sqlitePath !== expected || hostStackSiblingRoot(configDir)) return `${sqlitePath}${suffix}`;
  return hostStoragePath(configDir, `matrix/homeserver.sqlite${suffix}`);
}

export function routeCMatrixRecoveryDirectory(configDir, storagePath) {
  if (storagePath !== hostStoragePath(configDir, 'matrix/homeserver.db') || hostStackSiblingRoot(configDir)) return join(dirname(storagePath), 'recovery');
  return hostStoragePath(configDir, 'matrix/recovery');
}
