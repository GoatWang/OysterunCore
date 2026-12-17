import { registerPlugin } from '@capacitor/core';
import { isOysterunAndroidApp } from './device/OysterunDevice';

// P598 item 11 (Owner Q3 A): save a file the page already downloaded (with its Host sign-in). A browser saves it
// through <a download>; the Android App's WebView ignores that, so the bytes go to the native Downloads folder in
// chunks. The result says where the file went, for the page's own confirmation.

type DownloadsPlugin = {
  begin(options: { filename: string; mimeType: string }): Promise<{ id: string }>;
  append(options: { id: string; dataBase64: string }): Promise<void>;
  finish(options: { id: string }): Promise<{ filename: string; location: string }>;
  cancel(options: { id: string }): Promise<void>;
};

const Downloads = registerPlugin<DownloadsPlugin>('OysterunDownloads');
const CHUNK_BYTES = 512 * 1024;

export type OysterunSavedFile = { where: 'browser' } | { where: 'downloads'; filename: string };

function cleanName(filename: string): string {
  return filename.replace(/[\\/\r\n"]/g, '_').trim() || 'download';
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

export async function saveOysterunFile(blob: Blob, filename: string): Promise<OysterunSavedFile> {
  if (!isOysterunAndroidApp()) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = cleanName(filename);
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    return { where: 'browser' };
  }
  const { id } = await Downloads.begin({
    filename: cleanName(filename),
    mimeType: blob.type || 'application/octet-stream',
  });
  try {
    for (let offset = 0; offset < blob.size; offset += CHUNK_BYTES) {
      const chunk = new Uint8Array(await blob.slice(offset, offset + CHUNK_BYTES).arrayBuffer());
      await Downloads.append({ id, dataBase64: base64(chunk) });
    }
    const saved = await Downloads.finish({ id });
    return { where: 'downloads', filename: saved.filename };
  } catch (error) {
    await Downloads.cancel({ id }).catch(() => undefined);
    throw error;
  }
}

export type OysterunShareResult = 'shared' | 'cancelled' | 'needs_tap' | 'unsupported';

// P621 (Owner 2026-11-20, regression since P273): in the iPhone App a hidden <a download href=blob:> does nothing (the
// App's web view hands the blob address to iOS, which cancels it), so a Preview file goes to the iOS share sheet
// ("Save to Files"), as the P118 preview did. iOS asks for the share soon after the tap: when the download took too
// long it refuses (NotAllowedError), and the page keeps the file and asks for one more tap.
export async function shareOysterunFileInIOSApp(blob: Blob, filename: string): Promise<OysterunShareResult> {
  const file = new File([blob], cleanName(filename), { type: blob.type || 'application/octet-stream' });
  if (typeof navigator.share !== 'function' || !navigator.canShare?.({ files: [file] })) return 'unsupported';
  try {
    await navigator.share({ files: [file] });
    return 'shared';
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (name === 'AbortError') return 'cancelled';
    if (name === 'NotAllowedError') return 'needs_tap';
    throw error;
  }
}
