import { Capacitor, registerPlugin } from '@capacitor/core';
import { useEffect, useState } from 'react';
import {
  isMouseContextMenuEventValue,
  isOysterunTouchPlatformValue,
} from './OysterunDevicePolicy';
export {
  getOysterunLayoutTier,
  getOysterunPinnedSidebarWidth,
  isOysterunPinnedSidebarLayout,
  OYSTERUN_DESKTOP_MIN_WIDTH,
  OYSTERUN_PHONE_MAX_HEIGHT,
  OYSTERUN_PHONE_MAX_WIDTH,
  OYSTERUN_PINNED_SIDEBAR_COMPACT_WIDTH,
  OYSTERUN_PINNED_SIDEBAR_DESKTOP_WIDTH,
  OYSTERUN_PINNED_SIDEBAR_MIN_WIDTH,
} from './OysterunDevicePolicy';

export function isOysterunNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

export function isOysterunDesktopBrowser(): boolean {
  return !isOysterunNativeApp() && !isOysterunTouchPlatformValue(navigator);
}

export function isOysterunIOSApp(): boolean {
  return isOysterunNativeApp() && Capacitor.getPlatform() === 'ios';
}

export function isOysterunAndroidApp(): boolean {
  return isOysterunNativeApp() && Capacitor.getPlatform() === 'android';
}

// P794: a browser on Android (Chrome and other Chromium browsers), outside the App. Chrome's "Desktop site" mode
// reports a desktop user agent and is treated as a desktop browser.
export function isOysterunAndroidBrowser(navigatorValue: Pick<Navigator, 'userAgent'> = navigator): boolean {
  return !isOysterunNativeApp() && /\bAndroid\b/i.test(navigatorValue.userAgent);
}

// P598: the App's own start screen (its sign-in page). Capacitor serves the bundled pages from
// capacitor://localhost on iOS and https://localhost on Android.
export function getOysterunAppStartPageUrl(): string {
  if (isOysterunIOSApp()) return 'capacitor://localhost/index.html';
  if (isOysterunAndroidApp()) return 'https://localhost/index.html';
  throw new Error('The App start page exists only inside the Oysterun App.');
}

export function isOysterunTouchPlatform(navigatorValue: Navigator = navigator): boolean {
  return isOysterunTouchPlatformValue({
    ...navigatorValue,
    userAgent: navigatorValue.userAgent,
    platform: navigatorValue.platform,
    maxTouchPoints: navigatorValue.maxTouchPoints,
    primaryPointerCoarse: window.matchMedia('(pointer: coarse)').matches,
  });
}

export function isMouseContextMenuEvent(
  event: {
    nativeEvent?: { pointerType?: string; detail?: number; clientX?: number; clientY?: number };
    pointerType?: string;
    detail?: number;
    clientX?: number;
    clientY?: number;
  },
  lastPointerType?: string
): boolean {
  const nativeEvent = event.nativeEvent ?? event;
  return isMouseContextMenuEventValue(
    event.nativeEvent?.pointerType ?? event.pointerType,
    lastPointerType,
    nativeEvent.detail === 0 && nativeEvent.clientX === 0 && nativeEvent.clientY === 0
  );
}

type KeyboardStatus = { hardwareKeyboard: boolean };
type KeyboardListener = { remove: () => Promise<void> };
type KeyboardPlugin = {
  status: () => Promise<KeyboardStatus>;
  allowProgrammaticKeyboard: () => Promise<{ installed: boolean }>;
  revealComposer: () => Promise<void>;
  addListener: (name: 'hardwareKeyboardChanged', listener: (status: KeyboardStatus) => void) => Promise<KeyboardListener>;
};

const Keyboard = registerPlugin<KeyboardPlugin>('OysterunKeyboard');

type EditMenuPlugin = {
  present: (options: { x: number; y: number; caret?: boolean }) => Promise<void>;
  dismiss?: () => Promise<void>;
};
const EditMenu = registerPlugin<EditMenuPlugin>('OysterunEditMenu');

// P618 / P779: in the iOS App, WebKit's own edit menu (Copy / Paste, no Cut) for a selection the page made, at a page point.
// Elsewhere, and in an App built before P618, nothing happens; the user taps the selection for the menu.
// P756: `caret` asks for the menu at a caret (no selection), where it offers Paste.
export async function presentOysterunEditMenu(point: { x: number; y: number; caret?: boolean }): Promise<void> {
  if (!isOysterunIOSApp()) return;
  await EditMenu.present(point).catch(() => undefined);
}

export async function dismissOysterunEditMenu(): Promise<void> {
  if (!isOysterunIOSApp()) return;
  await EditMenu.dismiss?.().catch(() => undefined);
}

type SystemBrowserPlugin = { open: (options: { url: string }) => Promise<void> };
const SystemBrowser = registerPlugin<SystemBrowserPlugin>('OysterunSystemBrowser');

// P674 (Owner 2026-11-27): open an address in the phone's own browser (iPhone Safari, Android default browser), not in
// a page floating over the App. iPhone: a new window is handed to Safari by Capacitor. Android: the App keeps a new
// window for its Host inside the App (P629), so its OysterunSystemBrowser plugin opens the browser.
export async function openOysterunSystemBrowser(url: string): Promise<void> {
  if (isOysterunAndroidApp()) {
    await SystemBrowser.open({ url });
    return;
  }
  window.open(url, '_blank', 'noopener');
}

// P490: on the iOS App the next focus the page sets shows the on-screen keyboard.
// An App built before P490 has no such method: the focus then still lands, and
// the keyboard waits for a tap as before.
export async function allowOysterunProgrammaticKeyboard(): Promise<void> {
  if (!isOysterunIOSApp()) return;
  await Keyboard.allowProgrammaticKeyboard().catch(() => undefined);
}

// P677: the page focused the chat composer by itself while the keyboard was already shown; the iOS App moves it above
// the keyboard (or the ∧∨✓ bar) if it is covered. An App built before P677 has no such method: nothing happens.
export async function revealOysterunComposer(): Promise<void> {
  if (!isOysterunIOSApp()) return;
  await Keyboard.revealComposer().catch(() => undefined);
}

// P492: one value for every open composer. A status read or a native change
// updates them all, so a composer opened earlier never keeps an old answer.
let hardwareKeyboardValue = false;
let hardwareKeyboardListening = false;
const hardwareKeyboardSubscribers = new Set<(value: boolean) => void>();

function publishHardwareKeyboard(value: boolean): void {
  if (value === hardwareKeyboardValue) return;
  hardwareKeyboardValue = value;
  hardwareKeyboardSubscribers.forEach((subscriber) => subscriber(value));
}

// P598 item 12: the Android App has the same OysterunKeyboard plugin, so a physical keyboard switches Enter there too.
export function refreshOysterunHardwareKeyboard(): void {
  if (!isOysterunNativeApp()) return;
  void Keyboard.status()
    .then((value) => publishHardwareKeyboard(value.hardwareKeyboard === true))
    .catch(() => undefined);
}

function listenToHardwareKeyboard(): void {
  if (hardwareKeyboardListening) return;
  hardwareKeyboardListening = true;
  void Keyboard.addListener('hardwareKeyboardChanged', (value) =>
    publishHardwareKeyboard(value.hardwareKeyboard === true)
  ).catch(() => {
    hardwareKeyboardListening = false;
  });
}

export function useOysterunHardwareKeyboard(): boolean {
  const [hardwareKeyboard, setHardwareKeyboard] = useState(hardwareKeyboardValue);

  useEffect(() => {
    if (!isOysterunNativeApp()) return undefined;
    hardwareKeyboardSubscribers.add(setHardwareKeyboard);
    setHardwareKeyboard(hardwareKeyboardValue);
    listenToHardwareKeyboard();
    refreshOysterunHardwareKeyboard();
    return () => {
      hardwareKeyboardSubscribers.delete(setHardwareKeyboard);
    };
  }, []);

  return hardwareKeyboard;
}
