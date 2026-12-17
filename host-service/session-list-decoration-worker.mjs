// P719: worker thread for the /sessions/previews decoration reads. The Host
// main thread keeps bindings, roster and serialization; this thread runs only
// SessionListProjectionService.readDecoration on its own read-only Matrix
// SQLite connection, so the synchronous queries no longer block other requests.
import { parentPort, workerData } from "node:worker_threads";

import {
  createCompletedSessionUnreadReader,
  HOST_OWNER_READ_CURSOR_USER_ID,
} from "./completed-session-unread.mjs";
import { readMatrixTranscriptLatestPreview } from "./matrix-transcript-read-adapter.mjs";
import {
  openRouteCMatrixSQLiteReadOnlyStore,
  readRouteCMatrixSQLiteLatestTimelineSeqs,
  withRouteCMatrixSQLiteRoomReadContext,
} from "./routec-matrix-sqlite-store.mjs";
import { SessionListPreviewService } from "./session-list-preview-service.mjs";
import { SessionListProjectionService } from "./session-list-projection-service.mjs";

const { jsonStoragePath } = workerData;
let readState = null;

function getReadState() {
  if (readState) return readState;
  const db = openRouteCMatrixSQLiteReadOnlyStore({ jsonStoragePath });
  const unreadReader = createCompletedSessionUnreadReader(db, {
    hostUserId: HOST_OWNER_READ_CURSOR_USER_ID,
  });
  readState = { db, unreadReader };
  return readState;
}

const previewService = new SessionListPreviewService({
  readCheckpoints: ({ bindings }) =>
    readRouteCMatrixSQLiteLatestTimelineSeqs(getReadState().db, {
      roomIds: bindings.map((binding) => binding.matrix_room_id),
    }),
  // Without a room read context the default reader would open the Host's
  // writable store in this thread; read through this thread's connection.
  readPreview: ({ binding, readContext = null }) =>
    readContext
      ? readMatrixTranscriptLatestPreview({ binding, readContext })
      : withRouteCMatrixSQLiteRoomReadContext(
          getReadState().db,
          { roomId: binding.matrix_room_id },
          (roomReadContext) =>
            readMatrixTranscriptLatestPreview({ binding, readContext: roomReadContext })
        ),
});

const projection = new SessionListProjectionService({
  readBindings: () => {
    throw new Error("Session list decoration worker does not read bindings");
  },
  previewService,
  prepareDecorationRead: () => {
    const { db, unreadReader } = getReadState();
    return {
      schemaVersion: unreadReader.schema_version,
      readUnread: (binding, readContext) => unreadReader.read(binding, readContext),
      withRoomRead: (roomId, read) =>
        withRouteCMatrixSQLiteRoomReadContext(db, { roomId }, read),
    };
  },
});

parentPort.on("message", (message) => {
  if (message.type === "invalidate_room") {
    previewService.invalidateRoom(message.roomId);
    return;
  }
  if (message.type === "close") {
    readState?.db?.close();
    readState = null;
    parentPort.postMessage({ type: "closed" });
    return;
  }
  if (message.type !== "read") {
    throw new Error(`Unknown Session list decoration worker message: ${message.type}`);
  }
  try {
    const { resultByRoomId, unreadBySessionId, unreadSchemaVersion } =
      projection.readDecoration(message.read);
    parentPort.postMessage({
      type: "result",
      id: message.id,
      result: {
        resultByRoomId: [...resultByRoomId],
        unreadBySessionId: [...unreadBySessionId],
        unreadSchemaVersion,
      },
    });
  } catch (error) {
    parentPort.postMessage({
      type: "result",
      id: message.id,
      error: {
        message: error instanceof Error ? error.message : String(error),
        code: error?.code || null,
      },
    });
  }
});
