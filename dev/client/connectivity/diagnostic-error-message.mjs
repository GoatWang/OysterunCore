// P482: a failed Session switch is reported with its error message so the
// monitoring can tell authentication, not-permitted and connection errors
// apart. The message is bounded and scrubbed of anything that can carry a
// secret: bearer values, JWTs, Oysterun tokens, long opaque strings, query
// strings and URL credentials. Used by the browser and again by the Host.
const MAX_LENGTH = 160;

export function boundedDiagnosticErrorMessage(value) {
  if (typeof value !== "string") return undefined;
  const scrubbed = value
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\boysterun_[A-Za-z0-9_-]{6,}/gi, "[redacted]")
    .replace(/\/\/[^/\s:@]+:[^/\s@]+@/g, "//[redacted]@")
    .replace(/\?[^\s#]*/g, "?[redacted]")
    .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, "[redacted]")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_LENGTH);
  return scrubbed || undefined;
}
