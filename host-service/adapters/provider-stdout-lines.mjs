// P366: the one stdout line reader for provider adapters. Each received chunk
// is scanned once; the unfinished end of a line is kept as pieces and joined
// once when its newline arrives, so reading a single very long line costs time
// in proportion to its length. Lines are passed on exactly as received (no
// trimming); each adapter keeps its own rules for blank and unparseable lines.
export class ProviderStdoutLines {
  constructor(onLine) {
    if (typeof onLine !== "function") {
      throw new Error("ProviderStdoutLines requires an onLine callback");
    }
    this.onLine = onLine;
    this.pieces = [];
  }

  push(chunk) {
    const text = String(chunk ?? "");
    let start = 0;
    let newline = text.indexOf("\n");
    while (newline >= 0) {
      const tail = text.slice(start, newline);
      let line = tail;
      if (this.pieces.length > 0) {
        this.pieces.push(tail);
        line = this.pieces.join("");
        this.pieces = [];
      }
      this.onLine(line);
      start = newline + 1;
      newline = text.indexOf("\n", start);
    }
    if (start < text.length) this.pieces.push(text.slice(start));
  }

  // The received text after the last newline.
  pending() {
    return this.pieces.join("");
  }
}
