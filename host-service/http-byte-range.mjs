// P603 (Owner 2026-11-19 "A"): single-range HTTP byte requests for website files, so a plain
// <video src="clip.mp4"> plays and seeks in iPhone Safari and the iOS App (RFC 9110 section 14).

// Returns { kind: "full" } when the whole file is sent (no Range, a malformed Range or several
// ranges, which RFC 9110 lets a server ignore), { kind: "partial", start, end } for one satisfiable
// range (end inclusive) and { kind: "unsatisfiable" } for a valid range outside the file (416).
export function resolveSingleByteRange(rangeHeader, size) {
  if (typeof rangeHeader !== "string" || !rangeHeader.trim()) {
    return { kind: "full" };
  }
  const match = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(rangeHeader);
  if (!match || (match[1] === "" && match[2] === "")) {
    return { kind: "full" };
  }
  if (match[1] === "") {
    const suffixLength = Number(match[2]);
    if (suffixLength === 0 || size === 0) {
      return { kind: "unsatisfiable" };
    }
    return { kind: "partial", start: Math.max(0, size - suffixLength), end: size - 1 };
  }
  const start = Number(match[1]);
  if (match[2] !== "" && Number(match[2]) < start) {
    return { kind: "full" };
  }
  if (start >= size) {
    return { kind: "unsatisfiable" };
  }
  const end = match[2] === "" ? size - 1 : Number(match[2]);
  return { kind: "partial", start, end: Math.min(end, size - 1) };
}
