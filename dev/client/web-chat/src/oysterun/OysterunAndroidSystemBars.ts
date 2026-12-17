import { SystemBars, SystemBarsStyle } from '@capacitor/core';
import { isOysterunAndroidApp } from './device/OysterunDevice';

// P598: Android draws the App edge to edge, so the status and gesture bar icons sit on the page. They follow the
// colour the page actually shows under the status bar (Verifier D2: with the stored dark theme only Chat is dark, the
// other pages stay light), not the phone's dark mode or the stored theme alone. The bundled start screen sets its own
// style (light page, dark camera view while scanning a QR code).

type Rgba = { r: number; g: number; b: number; a: number };

function parseColor(value: string): Rgba | null {
  const match = value.match(
    /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/
  );
  if (!match) return null;
  const alphaText = match[4];
  let a = 1;
  if (alphaText !== undefined)
    a = alphaText.endsWith('%') ? parseFloat(alphaText) / 100 : parseFloat(alphaText);
  return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a };
}

/** The first opaque colour painted behind the point: a background colour, or the first stop of a gradient. */
export function oysterunPaintedColorAt(doc: Document, x: number, y: number): Rgba | null {
  let element: Element | null = doc.elementFromPoint(x, y);
  while (element) {
    const style = doc.defaultView?.getComputedStyle(element);
    if (style) {
      const background = parseColor(style.backgroundColor);
      if (background && background.a >= 0.5) return background;
      if (style.backgroundImage.includes('gradient')) {
        const stop = parseColor(style.backgroundImage);
        if (stop && stop.a >= 0.5) return stop;
      }
    }
    element = element.parentElement;
  }
  return null;
}

export function isOysterunDarkColor(color: Rgba | null): boolean {
  if (!color) return false;
  // Relative luminance (sRGB approximation): dark when below the middle grey.
  const luminance = (0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b) / 255;
  return luminance < 0.5;
}

let lastDark: boolean | null = null;

export function syncOysterunAndroidSystemBars(): void {
  if (!isOysterunAndroidApp()) return;
  // Sample just below the status bar, in the middle of the page header.
  const dark = isOysterunDarkColor(oysterunPaintedColorAt(document, window.innerWidth / 2, 2));
  if (dark === lastDark) return;
  lastDark = dark;
  SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(
    (error) => {
      lastDark = null;
      console.error('[oysterun-system-bars] could not set the Android system bar style', error);
    }
  );
}

/**
 * After a route or theme change the new page paints a moment later (a cold Chat load paints its dark header after
 * more than 400 ms), so sample several times; also when the App returns to the foreground.
 */
export function scheduleOysterunAndroidSystemBarsSync(): () => void {
  if (!isOysterunAndroidApp()) return () => undefined;
  const timers = [50, 400, 1500, 4000].map((ms) =>
    window.setTimeout(syncOysterunAndroidSystemBars, ms)
  );
  const onVisible = () => {
    if (document.visibilityState === 'visible') syncOysterunAndroidSystemBars();
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    timers.forEach((timer) => window.clearTimeout(timer));
    document.removeEventListener('visibilitychange', onVisible);
  };
}
