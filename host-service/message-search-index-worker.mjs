import { parentPort, workerData } from "node:worker_threads";
import { MessageSearchIndex } from "./message-search-index.mjs";

let index;
try {
  index = new MessageSearchIndex(workerData);
  let indexed = 0;
  let result;
  do {
    result = index.buildBatch();
    indexed += result.indexed;
    if (result.blocked) break;
    await new Promise((resolve) => setImmediate(resolve));
  } while (!result.complete);
  const watermark = Number(index.db.prepare("SELECT value FROM meta WHERE key='source_stream_seq'").get()?.value || 0);
  index.close();
  parentPort.postMessage({ ...result, reason: result.reason || (result.complete ? "complete" : "error"), watermark, indexed });
} catch (error) {
  try { index?.close(); } catch {}
  parentPort.postMessage({ reason: "error", complete: false, blocked: false, indexed: 0, error: error instanceof Error ? error.message : String(error) });
}
