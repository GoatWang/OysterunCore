import { createHmac, randomBytes, timingSafeEqual } from "crypto";

export const MANAGED_HOST_ORIGIN_HEADER =
  "x-oysterun-authenticated-host-origin";
export const MANAGED_HOST_ORIGIN_SIGNATURE_HEADER =
  "x-oysterun-authenticated-host-origin-signature";

const replayAuthorityKey = randomBytes(32);

function firstHeaderValue(value) {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (typeof candidate !== "string") return "";
  return candidate.split(",")[0].trim();
}

function normalizeManagedHostOrigin(value) {
  let origin;
  try {
    origin = new URL(value);
  } catch {
    throw new Error("Managed Host replay origin is invalid");
  }
  if (
    origin.protocol !== "https:" ||
    !origin.hostname ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    throw new Error("Managed Host replay origin is invalid");
  }
  return origin.origin;
}

function signManagedHostOrigin(origin) {
  return createHmac("sha256", replayAuthorityKey).update(origin).digest("hex");
}

export function createManagedHostOriginReplayHeaders(value) {
  const origin = normalizeManagedHostOrigin(value);
  return {
    [MANAGED_HOST_ORIGIN_HEADER]: origin,
    [MANAGED_HOST_ORIGIN_SIGNATURE_HEADER]: signManagedHostOrigin(origin),
  };
}

export function readAuthenticatedManagedHostOrigin(headers) {
  if (firstHeaderValue(headers?.["x-oysterun-logical-transport"]) !== "webrtc") {
    return null;
  }
  const origin = normalizeManagedHostOrigin(
    firstHeaderValue(headers?.[MANAGED_HOST_ORIGIN_HEADER])
  );
  const providedSignature = firstHeaderValue(
    headers?.[MANAGED_HOST_ORIGIN_SIGNATURE_HEADER]
  );
  const expectedSignature = signManagedHostOrigin(origin);
  if (
    !/^[0-9a-f]{64}$/.test(providedSignature) ||
    !timingSafeEqual(
      Buffer.from(providedSignature, "hex"),
      Buffer.from(expectedSignature, "hex")
    )
  ) {
    throw new Error("Managed Host replay origin authority is invalid");
  }
  return origin;
}
