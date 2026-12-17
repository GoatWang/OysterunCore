// Owned by one negotiated peer. Credit stays charged after cancellation until
// the receiver acknowledges the bytes that were already handed to SCTP.
export const PHOTO_CHUNK_BYTES = 48 * 1024;
const WINDOW_CHUNKS = 2;

export function isPhotoRead(request) {
  return request.method === "GET" &&
    /^\/_matrix\/media\/v3\/download\/[^/?]+\/[^/?]+(?:\?|$)/.test(request.path);
}

export class PhotoSendWindow {
  constructor() {
    this.chunks = new Map();
    this.waiters = new Set();
  }

  async reserve(id, signal) {
    while (this.chunks.size >= WINDOW_CHUNKS && !signal.aborted) {
      await new Promise((resolve) => {
        const wake = () => {
          this.waiters.delete(wake);
          signal.removeEventListener("abort", wake);
          resolve();
        };
        this.waiters.add(wake);
        signal.addEventListener("abort", wake, { once: true });
      });
    }
    if (signal.aborted) throw new DOMException("Photo cancelled", "AbortError");
    this.chunks.set(id, 0);
  }

  release(id) {
    if (!this.chunks.delete(id)) return;
    for (const wake of this.waiters) wake();
  }

  get bytes() {
    let total = 0;
    for (const size of this.chunks.values()) total += size;
    return total;
  }
}

// A source read starts only with a free receive credit. HTTP implementations
// choose their own read size, so slice each read into bounded wire payloads.
export async function sendPhotoStream({ requestId, result, window, signal, send, maxBytes }) {
  const { stream, recordBytes, ...response } = result;
  const reader = stream.getReader();
  let remainder;
  let total = 0;
  let sequence = 0;
  const cancelReader = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancelReader, { once: true });
  try {
    for (;;) {
      const key = requestId + ":" + sequence;
      await window.reserve(key, signal);
      try {
        while (!remainder?.length) {
          const read = await reader.read();
          if (signal.aborted) throw new DOMException("Photo cancelled", "AbortError");
          if (read.done) {
            window.release(key);
            await send("photo_end", { total_bytes: total, sequence }, response);
            return;
          }
          remainder = read.value;
        }
        const payload = remainder.subarray(0, PHOTO_CHUNK_BYTES);
        remainder = remainder.subarray(payload.length);
        if (total + payload.length > maxBytes) throw new Error("Photo exceeds the bounded limit");
        window.chunks.set(key, payload.length);
        await send("photo_chunk", { sequence }, payload);
        total += payload.length;
        sequence += 1;
      } catch (error) {
        window.release(key);
        throw error;
      }
    }
  } finally {
    signal.removeEventListener("abort", cancelReader);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    recordBytes?.(total);
  }
}
