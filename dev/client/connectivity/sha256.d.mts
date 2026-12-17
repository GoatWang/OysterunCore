export function sha256BytesFallback(input: Uint8Array | ArrayBuffer | ArrayBufferView | string): Uint8Array;
export function sha256HexSync(input: Uint8Array | ArrayBuffer | ArrayBufferView | string): string;
export function sha256Hex(
  input: Uint8Array | ArrayBuffer | ArrayBufferView | string,
  cryptoImpl?: Crypto | null
): Promise<string>;
