import { Worker } from "node:worker_threads";

// P719: main-thread side of session-list-decoration-worker.mjs. One lazily
// started worker serves every /sessions/previews request in arrival order. A
// worker failure fails the pending requests; the next request starts a new
// worker. There is no main-thread fallback.
export class SessionListDecorationWorkerClient {
  constructor({
    jsonStoragePath,
    workerUrl = new URL("./session-list-decoration-worker.mjs", import.meta.url),
  }) {
    if (typeof jsonStoragePath !== "string" || !jsonStoragePath) {
      throw new Error("Session list decoration worker requires the Matrix storage path");
    }
    this.jsonStoragePath = jsonStoragePath;
    this.workerUrl = workerUrl;
    this.worker = null;
    this.pending = new Map();
    this.sequence = 0;
    this.closed = false;
  }

  start() {
    if (this.closed) {
      throw new Error("Session list decoration worker is closed");
    }
    if (this.worker) return this.worker;
    const worker = new Worker(this.workerUrl, {
      workerData: { jsonStoragePath: this.jsonStoragePath },
    });
    worker.unref();
    worker.on("message", (message) => {
      if (message.type !== "result") return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) {
        const error = new Error(message.error.message);
        if (message.error.code) error.code = message.error.code;
        pending.reject(error);
        return;
      }
      pending.resolve({
        resultByRoomId: new Map(message.result.resultByRoomId),
        unreadBySessionId: new Map(message.result.unreadBySessionId),
        unreadSchemaVersion: message.result.unreadSchemaVersion,
      });
    });
    const fail = (error) => {
      if (this.worker !== worker) return;
      this.worker = null;
      for (const pending of this.pending.values()) pending.reject(error);
      this.pending.clear();
    };
    worker.on("error", fail);
    worker.on("exit", (code) => {
      fail(new Error(`Session list decoration worker exited with code ${code}`));
    });
    this.worker = worker;
    return worker;
  }

  read(request) {
    const worker = this.start();
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ type: "read", id, read: request });
    });
  }

  // Messages are handled in order, so a later read never sees the stale entry.
  invalidateRoom(roomId) {
    this.worker?.postMessage({ type: "invalidate_room", roomId });
  }

  async close() {
    this.closed = true;
    const worker = this.worker;
    if (!worker) return;
    await new Promise((resolve) => {
      worker.on("message", (message) => {
        if (message.type === "closed") resolve();
      });
      worker.once("exit", resolve);
      worker.postMessage({ type: "close" });
    });
    this.worker = null;
    await worker.terminate();
  }
}
