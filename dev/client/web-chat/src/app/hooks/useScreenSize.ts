import { createContext, useCallback, useContext, useState } from 'react';
import { useElementSizeObserver } from './useElementSizeObserver';
import {
  getOysterunLayoutTier,
  OYSTERUN_DESKTOP_MIN_WIDTH,
  OYSTERUN_PHONE_MAX_WIDTH,
} from '../../oysterun/device/OysterunDevice';

export const TABLET_BREAKPOINT = OYSTERUN_DESKTOP_MIN_WIDTH - 1;
export const MOBILE_BREAKPOINT = OYSTERUN_PHONE_MAX_WIDTH;

export enum ScreenSize {
  Desktop = 'Desktop',
  Tablet = 'Tablet',
  Mobile = 'Mobile',
}

export const getScreenSize = (width: number, height = document.body.clientHeight): ScreenSize => {
  const tier = getOysterunLayoutTier(width, height);
  if (tier === 'desktop') return ScreenSize.Desktop;
  if (tier === 'tablet') return ScreenSize.Tablet;
  return ScreenSize.Mobile;
};

export const useScreenSize = (): ScreenSize => {
  const [size, setSize] = useState<ScreenSize>(
    getScreenSize(document.body.clientWidth, document.body.clientHeight)
  );

  useElementSizeObserver(
    useCallback(() => document.body, []),
    useCallback((width, height) => setSize(getScreenSize(width, height)), [])
  );

  return size;
};

const ScreenSizeContext = createContext<ScreenSize | null>(null);
export const ScreenSizeProvider = ScreenSizeContext.Provider;

export const useScreenSizeContext = (): ScreenSize => {
  const screenSize = useContext(ScreenSizeContext);
  if (screenSize === null) {
    throw new Error('Screen size not provided!');
  }
  return screenSize;
};
