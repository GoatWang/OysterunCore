import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { getConfigDir } from "./config.mjs";

export const TELEGRAM_MEDIA_TRANSACTION_SCHEMA =
  "oysterun.telegram_media_transactions.v1";
export const TELEGRAM_IMAGE_FALLBACK = "Please inspect the attached image.";
export const TELEGRAM_IMAGE_MIME_TYPES = Object.freeze([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export class TelegramMediaContractError extends Error {
  constructor(code, message, { transient = false, ambiguous = false } = {}) {
    super(message || code);
    this.name = "TelegramMediaContractError";
    this.code = code;
    this.transient = transient === true;
    this.ambiguous = ambiguous === true;
  }
}

function fail(code, message, options) {
  throw new TelegramMediaContractError(code, message, options);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

export function telegramMediaSha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function readUInt24LE(buffer, offset) {
  return buffer[offset] | (buffer[offset + 1] << 8) | (buffer[offset + 2] << 16);
}

function validatePng(buffer) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buffer.length < 45 || !buffer.subarray(0, 8).equals(signature)) return null;
  let offset = 8;
  let width = null;
  let height = null;
  let sawIend = false;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    if (length > buffer.length - offset - 12) {
      fail("image_validation_failed", "PNG chunk exceeds image byte boundary");
    }
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    if (type === "IHDR") {
      if (offset !== 8 || length !== 13) {
        fail("image_validation_failed", "PNG IHDR is malformed");
      }
      width = buffer.readUInt32BE(offset + 8);
      height = buffer.readUInt32BE(offset + 12);
      if (width < 1 || height < 1) {
        fail("image_validation_failed", "PNG dimensions are invalid");
      }
    }
    if (type === "acTL") {
      fail("unsupported_media", "Animated PNG is not supported");
    }
    offset += length + 12;
    if (type === "IEND") {
      sawIend = true;
      break;
    }
  }
  if (!width || !height || !sawIend || offset !== buffer.length) {
    fail("image_validation_failed", "PNG structure is incomplete");
  }
  return { mimetype: "image/png", extension: ".png", width, height };
}

function validateJpeg(buffer) {
  if (buffer.length < 8 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  if (buffer[buffer.length - 2] !== 0xff || buffer[buffer.length - 1] !== 0xd9) {
    fail("image_validation_failed", "JPEG is missing its terminal marker");
  }
  let offset = 2;
  let width = null;
  let height = null;
  while (offset < buffer.length - 2) {
    while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
    if (offset >= buffer.length) break;
    const marker = buffer[offset++];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (marker === 0xda) break;
    if (offset + 2 > buffer.length) {
      fail("image_validation_failed", "JPEG segment is truncated");
    }
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) {
      fail("image_validation_failed", "JPEG segment length is invalid");
    }
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (length < 8) fail("image_validation_failed", "JPEG frame is malformed");
      height = buffer.readUInt16BE(offset + 3);
      width = buffer.readUInt16BE(offset + 5);
      if (width < 1 || height < 1) {
        fail("image_validation_failed", "JPEG dimensions are invalid");
      }
    }
    offset += length;
  }
  if (!width || !height) {
    fail("image_validation_failed", "JPEG has no supported image frame");
  }
  return { mimetype: "image/jpeg", extension: ".jpg", width, height };
}

function validateWebp(buffer) {
  if (
    buffer.length < 30 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WEBP"
  ) {
    return null;
  }
  const declaredLength = buffer.readUInt32LE(4) + 8;
  if (declaredLength !== buffer.length) {
    fail("image_validation_failed", "WebP RIFF length is invalid");
  }
  if (buffer.includes(Buffer.from("ANIM")) || buffer.includes(Buffer.from("ANMF"))) {
    fail("unsupported_media", "Animated WebP is not supported");
  }
  const kind = buffer.toString("ascii", 12, 16);
  let width = null;
  let height = null;
  if (kind === "VP8X") {
    width = 1 + readUInt24LE(buffer, 24);
    height = 1 + readUInt24LE(buffer, 27);
  } else if (kind === "VP8L") {
    if (buffer[20] !== 0x2f) fail("image_validation_failed", "WebP lossless header is invalid");
    const bits = buffer.readUInt32LE(21);
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
  } else if (kind === "VP8 ") {
    const frameOffset = buffer.indexOf(Buffer.from([0x9d, 0x01, 0x2a]), 20);
    if (frameOffset < 0 || frameOffset + 7 > buffer.length) {
      fail("image_validation_failed", "WebP lossy frame header is invalid");
    }
    width = buffer.readUInt16LE(frameOffset + 3) & 0x3fff;
    height = buffer.readUInt16LE(frameOffset + 5) & 0x3fff;
  } else {
    fail("image_validation_failed", "WebP image chunk is unsupported");
  }
  if (!width || !height) fail("image_validation_failed", "WebP dimensions are invalid");
  return { mimetype: "image/webp", extension: ".webp", width, height };
}

export function validateTelegramImageBytes(value, { maxBytes = null } = {}) {
  if (!Buffer.isBuffer(value) || value.length === 0) {
    fail("image_validation_failed", "Image bytes are required");
  }
  if (Number.isSafeInteger(maxBytes) && maxBytes > 0 && value.length > maxBytes) {
    fail("media_too_large", `Image exceeds the ${maxBytes} byte limit`);
  }
  const proof = validatePng(value) || validateJpeg(value) || validateWebp(value);
  if (!proof) fail("image_validation_failed", "Unsupported or invalid image bytes");
  return {
    ...proof,
    byte_size: value.length,
    sha256: telegramMediaSha256(value),
    animated: false,
    byte_level_validated: true,
  };
}

export function sanitizeTelegramMediaFilename(filename, fallback = "telegram-image") {
  const leaf = basename(String(filename || "").replaceAll("\\", "/"));
  const cleaned = leaf
    .replace(/[^A-Za-z0-9_.-]/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 120);
  return cleaned || fallback;
}

function defaultStore() {
  const now = new Date().toISOString();
  return {
    schema: TELEGRAM_MEDIA_TRANSACTION_SCHEMA,
    created_at: now,
    updated_at: now,
    sessions: {},
    inbound: {},
    outbound: {},
    albums: {},
  };
}

function validateRecordMap(value, field) {
  if (!isObject(value)) throw new Error(`Telegram media store ${field} must be an object`);
}

function validateStore(store) {
  if (!isObject(store)) throw new Error("Telegram media transaction store must be an object");
  if (store.schema !== TELEGRAM_MEDIA_TRANSACTION_SCHEMA) {
    throw new Error("Telegram media transaction store schema mismatch");
  }
  for (const key of ["sessions", "inbound", "outbound", "albums"]) {
    validateRecordMap(store[key], key);
  }
  const serialized = JSON.stringify(store);
  if (/\/(?:file\/)?bot\d+:[A-Za-z0-9_-]{20,}\//.test(serialized)) {
    throw new Error("Telegram media transaction store contains a token-bearing URL");
  }
  if (/"bot_token"\s*:/.test(serialized)) {
    throw new Error("Telegram media transaction store contains a bot token field");
  }
  return store;
}

function defaultTransactionPath() {
  return join(getConfigDir(), "telegram-media-transactions.json");
}

export class TelegramMediaTransactionStore {
  constructor({ filePath = defaultTransactionPath() } = {}) {
    if (typeof filePath !== "string" || !filePath.trim()) {
      throw new Error("TelegramMediaTransactionStore requires filePath");
    }
    this.filePath = filePath;
  }

  read() {
    if (!existsSync(this.filePath)) return defaultStore();
    return validateStore(JSON.parse(readFileSync(this.filePath, "utf8")));
  }

  write(store) {
    validateStore(store);
    store.updated_at = new Date().toISOString();
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temporary = `${this.filePath}.tmp-${process.pid}-${randomUUID()}`;
    writeFileSync(temporary, `${JSON.stringify(store, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    chmodSync(temporary, 0o600);
    renameSync(temporary, this.filePath);
    chmodSync(this.filePath, 0o600);
  }

  mutate(callback) {
    const store = this.read();
    const result = callback(store);
    this.write(store);
    return clone(result);
  }

  getSession(sessionId) {
    return clone(this.read().sessions[sessionId] || null);
  }

  putSession(sessionId, value) {
    return this.mutate((store) => {
      store.sessions[sessionId] = clone(value);
      return store.sessions[sessionId];
    });
  }

  getInbound(identity) {
    return clone(this.read().inbound[identity] || null);
  }

  putInbound(identity, value) {
    return this.mutate((store) => {
      store.inbound[identity] = clone(value);
      return store.inbound[identity];
    });
  }

  getOutbound(identity) {
    return clone(this.read().outbound[identity] || null);
  }

  putOutbound(identity, value) {
    return this.mutate((store) => {
      store.outbound[identity] = clone(value);
      return store.outbound[identity];
    });
  }

  getAlbum(identity) {
    return clone(this.read().albums[identity] || null);
  }

  putAlbum(identity, value) {
    return this.mutate((store) => {
      store.albums[identity] = clone(value);
      return store.albums[identity];
    });
  }

  listAlbumsForSession(sessionId) {
    return Object.entries(this.read().albums)
      .filter(([, album]) => album?.session_id === sessionId)
      .map(([identity, album]) => ({ identity, ...clone(album) }));
  }
}
