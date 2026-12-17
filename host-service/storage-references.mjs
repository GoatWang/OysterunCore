import { join, relative, resolve, sep } from "node:path";
import {
  legacyStorageRelativePath,
  storageRelativePath,
} from "./storage-layout.mjs";

// Deliberately narrow: message text, provider-owned paths, Browser Root and
// AgentFolder fields are content/other owners, never path-migration targets.
const REFERENCE_KEYS = new Set([
  "saved_path",
  "storage_path",
  "db_path",
  "database_path",
  "transcript_path",
  "upload_path",
  "media_path",
  "config_path",
  "state_path",
  "runtime_identity_path",
  "node_npm_identity_path",
  "service_definition_authority_path",
  "restart_restore_state_path",
  "receipt_path",
  "probe_path",
  "continuity_path",
  "result_path",
  "reconciliation_receipt_path",
  "operation_log_path",
  "source_service_bundle_path",
]);
export function isStorageReferenceKey(key) {
  return REFERENCE_KEYS.has(key);
}
export function rebindStorageReference(value, root, { reverse = false } = {}) {
  if (typeof value !== "string") return value;
  root = resolve(root);
  if (!value.startsWith(root + sep)) return value;
  const tail = relative(root, value).split(sep).join("/");
  if (!reverse) {
    const next = storageRelativePath(tail);
    return next === tail ? value : join(root, next);
  }
  // The reverse transformation must not guess from a basename. Only the exact
  // mapped family and its suffix can be reversed.
  const old = legacyStorageRelativePath(tail);
  if (old !== tail) return join(root, old);
  return value;
}
export function rebindStorageObject(value, root, options = {}) {
  if (Array.isArray(value))
    return value.map((item) => rebindStorageObject(item, root, options));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      REFERENCE_KEYS.has(key) && typeof item === "string"
        ? rebindStorageReference(item, root, options)
        : rebindStorageObject(item, root, options),
    ])
  );
}
export function rebindStorageJson(bytes, root, options = {}) {
  let value;
  try {
    value = JSON.parse(bytes.toString());
  } catch {
    throw new Error("Invalid structured Host storage reference file");
  }
  return Buffer.from(
    JSON.stringify(rebindStorageObject(value, root, options), null, 2) + "\n"
  );
}
