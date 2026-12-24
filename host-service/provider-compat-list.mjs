// P741: the provider compatibility list comes from the Cloud and is signed with
// an Ed25519 key whose public half ships in this package. A list that fails
// verification is never used; the last verified list stays in effect, and with
// none there is nothing to offer.
import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { writeAtomicJsonFile } from "./atomic-file.mjs";
import { assertCloudDestinationSafe, CloudIsolationGuardError } from "./connectivity/cloud-isolation-guard.mjs";

// key_id -> SPKI PEM. Rotation ships the next public key here before the Cloud
// signs with it; a retired key is removed in a later release. The production key
// is created with tool_scripts/cloud_backend.sh provider-compat-secrets:init.
export const providerCompatPublicKeys = Object.freeze({
  "provider-compat-v1": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEABL7kqNYABqWNqNlavAhZvmiUG23JYGR4ysFkNPpdEpk=\n-----END PUBLIC KEY-----\n",
});

export const PROVIDER_COMPAT_LIST_PATH = "/api/provider-compat";
const stable = /^\d+\.\d+\.\d+$/;
const decode = value => Buffer.from(String(value), "base64url");

export function verifyProviderCompatList(envelope, { publicKeys = providerCompatPublicKeys, stage }) {
  const pem = Object.hasOwn(publicKeys, envelope?.key_id) ? publicKeys[envelope.key_id] : null;
  if (!pem || typeof envelope.payload !== "string" || typeof envelope.signature !== "string") throw Error("Unknown signing key");
  const payload = decode(envelope.payload);
  if (!verify(null, payload, createPublicKey(pem), decode(envelope.signature))) throw Error("Signature check failed");
  const list = JSON.parse(payload.toString("utf8"));
  if (list.schema !== 1 || list.stage !== stage || !Number.isInteger(list.revision) || list.revision < 0 ||
      !list.providers || typeof list.providers !== "object" || Array.isArray(list.providers)) throw Error("Unexpected list content");
  for (const versions of Object.values(list.providers))
    if (!Array.isArray(versions) || !versions.every(v => stable.test(v))) throw Error("Unexpected list content");
  return list;
}

// Returns { list, source: "cloud" | "cache" | "none", error }.
export async function loadProviderCompatList({ url, stage, cacheFile, fetchList = fetch, publicKeys, lookupFn }) {
  let cached = null;
  try { cached = verifyProviderCompatList(JSON.parse(readFileSync(cacheFile, "utf8")), { publicKeys, stage }); }
  catch {}
  let error;
  try {
    await assertCloudDestinationSafe({
      url,
      effectiveBackendUrl: new URL(url).origin,
      ...(lookupFn ? { lookupFn } : {}),
      source: "provider_compat_list",
    });
    const response = await fetchList(url, { redirect: "error", signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw Error("Cloud list unavailable");
    const envelope = await response.json();
    const list = verifyProviderCompatList(envelope, { publicKeys, stage });
    // A replayed older list must not withdraw later approvals.
    if (cached && list.revision < cached.revision) throw Error("Older list than the cached one");
    writeAtomicJsonFile(cacheFile, envelope);
    return { list, source: "cloud" };
  } catch (failure) {
    if (failure instanceof CloudIsolationGuardError) {
      throw failure;
    }
    error = failure.message;
  }
  return cached ? { list: cached, source: "cache", error } : { list: null, source: "none", error };
}

// One Cloud read serves every provider row of a weekly check.
export function createProviderCompatListSource({ location, cacheFile, fetchList, publicKeys, now = Date.now, reuseMs = 5 * 60000 }) {
  let last = null;
  return () => {
    if (!last || now() - last.at > reuseMs) {
      const { url, stage } = location();
      last = { at: now(), result: loadProviderCompatList({ url, stage, cacheFile, fetchList, publicKeys }) };
    }
    return last.result;
  };
}
