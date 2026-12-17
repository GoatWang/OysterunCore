import { isOysterunNativeApp, isOysterunTouchPlatform } from './device/OysterunDevice';

// The App (iOS, and Android since P598 item 12) knows whether a physical keyboard is in use: then Enter sends.
export function shouldOysterunEnterInsertNewline(hardwareKeyboard = false): boolean {
  if (isOysterunNativeApp()) return !hardwareKeyboard;
  if (typeof navigator === 'undefined') return false;
  return isOysterunTouchPlatform();
}

export const isOysterunPhoneComposerMode = shouldOysterunEnterInsertNewline;
