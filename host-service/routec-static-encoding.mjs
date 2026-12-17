import { brotliCompressSync, constants, gzipSync } from "node:zlib";

// R1027-OW24: Node's default Brotli quality (11) spent ~16 s of synchronous CPU
// on the 5.2 MB web-chat bundle on a 1 vCPU Host, for every request, before the
// signed-out page could show sign-in. Measured on 1 vCPU for that bundle:
// q4 0.27 s / 1.28 MB, q5 0.41 s / 1.19 MB, q6 0.50 s / 1.17 MB, q11 16.1 s / 1.03 MB.
export const ROUTEC_STATIC_BROTLI_QUALITY = 5;

// Every content-hashed web-chat asset of one build is about 3.5 MB encoded
// (Brotli plus gzip); the bound leaves room for a rebuilt dist while running.
export const ROUTEC_STATIC_ENCODED_CACHE_MAX_BYTES = 32 * 1024 * 1024;

const encodedCache = new Map();
let encodedCacheBytes = 0;

function compress(rawBody, encoding) {
  if (encoding === "br") {
    return brotliCompressSync(rawBody, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: ROUTEC_STATIC_BROTLI_QUALITY,
        [constants.BROTLI_PARAM_SIZE_HINT]: rawBody.length,
      },
    });
  }
  if (encoding === "gzip") return gzipSync(rawBody);
  throw new Error(`Unsupported static content encoding: ${encoding}`);
}

/**
 * Encodes a static response body. `cacheKey` is given only for content-hashed
 * immutable files: their encoded bytes are kept for the Host process, so each
 * is compressed once. Every other body is compressed per request.
 */
export function encodeRouteCStaticBody(rawBody, encoding, { cacheKey = null } = {}) {
  if (!cacheKey) return compress(rawBody, encoding);
  const key = `${encoding}\0${cacheKey}`;
  const cached = encodedCache.get(key);
  if (cached) {
    encodedCache.delete(key);
    encodedCache.set(key, cached);
    return cached;
  }
  const encoded = compress(rawBody, encoding);
  if (encoded.length > ROUTEC_STATIC_ENCODED_CACHE_MAX_BYTES) return encoded;
  encodedCache.set(key, encoded);
  encodedCacheBytes += encoded.length;
  for (const [oldestKey, oldest] of encodedCache) {
    if (encodedCacheBytes <= ROUTEC_STATIC_ENCODED_CACHE_MAX_BYTES) break;
    encodedCache.delete(oldestKey);
    encodedCacheBytes -= oldest.length;
  }
  return encoded;
}

export function getRouteCStaticEncodedCacheStats() {
  return { entries: encodedCache.size, bytes: encodedCacheBytes };
}

export function clearRouteCStaticEncodedCache() {
  encodedCache.clear();
  encodedCacheBytes = 0;
}
