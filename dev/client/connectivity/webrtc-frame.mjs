const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export const OYSTERUN_WEBRTC_FRAME_SCHEMA = "oysterun.webrtc.frame.v1";
export const OYSTERUN_WEBRTC_CHANNELS = Object.freeze([
  "control",
  "events",
  "bulk",
]);
export const OYSTERUN_WEBRTC_MAX_HEADER_BYTES = 64 * 1024;
export const OYSTERUN_WEBRTC_MAX_FRAME_BYTES = 1024 * 1024;

function assertPlainObject(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name} must be an object`);
  }
}

export function encodeWebRtcFrame(header, payload = new Uint8Array()) {
  assertPlainObject(header, "frame header");
  if (!OYSTERUN_WEBRTC_CHANNELS.includes(header.channel)) {
    throw new Error(`Unsupported WebRTC frame channel: ${header.channel}`);
  }
  if (typeof header.type !== "string" || !header.type) {
    throw new Error("WebRTC frame type is required");
  }
  const payloadBytes =
    payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  const normalizedHeader = {
    ...header,
    schema: OYSTERUN_WEBRTC_FRAME_SCHEMA,
    payload_bytes: payloadBytes.byteLength,
  };
  const headerBytes = encoder.encode(JSON.stringify(normalizedHeader));
  if (headerBytes.byteLength > OYSTERUN_WEBRTC_MAX_HEADER_BYTES) {
    throw new Error("WebRTC frame header exceeds the bounded limit");
  }
  const frameBytes = 4 + headerBytes.byteLength + payloadBytes.byteLength;
  if (frameBytes > OYSTERUN_WEBRTC_MAX_FRAME_BYTES) {
    throw new Error("WebRTC frame exceeds the bounded limit");
  }
  const frame = new Uint8Array(frameBytes);
  new DataView(frame.buffer).setUint32(0, headerBytes.byteLength, false);
  frame.set(headerBytes, 4);
  frame.set(payloadBytes, 4 + headerBytes.byteLength);
  return frame;
}

export function decodeWebRtcFrame(input) {
  const frame = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (frame.byteLength < 4 || frame.byteLength > OYSTERUN_WEBRTC_MAX_FRAME_BYTES) {
    throw new Error("WebRTC frame size is invalid");
  }
  const headerLength = new DataView(
    frame.buffer,
    frame.byteOffset,
    frame.byteLength
  ).getUint32(0, false);
  if (
    headerLength <= 0 ||
    headerLength > OYSTERUN_WEBRTC_MAX_HEADER_BYTES ||
    4 + headerLength > frame.byteLength
  ) {
    throw new Error("WebRTC frame header length is invalid");
  }
  const header = JSON.parse(decoder.decode(frame.subarray(4, 4 + headerLength)));
  assertPlainObject(header, "frame header");
  if (header.schema !== OYSTERUN_WEBRTC_FRAME_SCHEMA) {
    throw new Error("WebRTC frame schema is unsupported");
  }
  if (!OYSTERUN_WEBRTC_CHANNELS.includes(header.channel)) {
    throw new Error("WebRTC frame channel is unsupported");
  }
  const payload = frame.subarray(4 + headerLength);
  if (header.payload_bytes !== payload.byteLength) {
    throw new Error("WebRTC frame payload length does not match its header");
  }
  return { header, payload };
}

export function encodeJsonPayload(value) {
  return encoder.encode(JSON.stringify(value));
}

export function decodeJsonPayload(payload) {
  return JSON.parse(decoder.decode(payload));
}
