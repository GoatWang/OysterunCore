function toUint8Array(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (globalThis.Buffer?.isBuffer(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new Error("DataChannel message must be binary");
}

export function adaptBrowserDataChannel(channel) {
  const messageListeners = new Set();
  const openListeners = new Set();
  const bufferedLowListeners = new Set();
  const closeListeners = new Set();
  const errorListeners = new Set();
  channel.binaryType = "arraybuffer";

  channel.addEventListener("message", (event) => {
    try {
      const bytes = toUint8Array(event.data);
      for (const listener of messageListeners) listener(bytes);
    } catch (error) {
      for (const listener of errorListeners) listener(error);
    }
  });
  channel.addEventListener("open", () => {
    for (const listener of openListeners) listener();
  });
  channel.addEventListener("bufferedamountlow", () => {
    for (const listener of bufferedLowListeners) listener();
  });
  channel.addEventListener("close", () => {
    for (const listener of closeListeners) listener();
  });
  channel.addEventListener("error", (event) => {
    const error = new Error(event?.error?.message || "Browser DataChannel error");
    for (const listener of errorListeners) listener(error);
  });

  return {
    label: channel.label,
    isOpen: () => channel.readyState === "open",
    bufferedAmount: () => channel.bufferedAmount,
    setBufferedAmountLowThreshold(bytes) {
      channel.bufferedAmountLowThreshold = bytes;
    },
    sendBinary(bytes) {
      channel.send(bytes);
      return { buffered: channel.bufferedAmount > 0 };
    },
    onMessage(listener) {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
    onOpen(listener) {
      openListeners.add(listener);
      return () => openListeners.delete(listener);
    },
    onBufferedAmountLow(listener) {
      bufferedLowListeners.add(listener);
      return () => bufferedLowListeners.delete(listener);
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    onError(listener) {
      errorListeners.add(listener);
      return () => errorListeners.delete(listener);
    },
    close() {
      channel.close();
    },
  };
}

export function adaptNodeDataChannel(channel) {
  const messageListeners = new Set();
  const openListeners = new Set();
  const bufferedLowListeners = new Set();
  const closeListeners = new Set();
  const errorListeners = new Set();

  channel.onMessage((message) => {
    if (typeof message === "string") {
      for (const listener of errorListeners) {
        listener(new Error("Oysterun transport rejects text DataChannel frames"));
      }
      return;
    }
    const bytes = toUint8Array(message);
    for (const listener of messageListeners) listener(bytes);
  });
  channel.onOpen(() => {
    for (const listener of openListeners) listener();
  });
  channel.onBufferedAmountLow(() => {
    for (const listener of bufferedLowListeners) listener();
  });
  channel.onClosed(() => {
    for (const listener of closeListeners) listener();
  });
  channel.onError((message) => {
    const error = new Error(String(message));
    for (const listener of errorListeners) listener(error);
  });

  return {
    label: channel.getLabel(),
    isOpen: () => channel.isOpen(),
    bufferedAmount: () => channel.bufferedAmount(),
    setBufferedAmountLowThreshold: (bytes) =>
      channel.setBufferedAmountLowThreshold(bytes),
    sendBinary(bytes) {
      // False means the message was accepted into the native send buffer.
      // Retrying on false duplicates the frame.
      return {
        buffered:
          channel.sendMessageBinary(globalThis.Buffer.from(bytes)) === false,
      };
    },
    onMessage(listener) {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
    onOpen(listener) {
      openListeners.add(listener);
      return () => openListeners.delete(listener);
    },
    onBufferedAmountLow(listener) {
      bufferedLowListeners.add(listener);
      return () => bufferedLowListeners.delete(listener);
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    onError(listener) {
      errorListeners.add(listener);
      return () => errorListeners.delete(listener);
    },
    close() {
      channel.close();
    },
  };
}
