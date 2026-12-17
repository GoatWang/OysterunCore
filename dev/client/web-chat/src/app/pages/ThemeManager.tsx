import React, { ReactNode, useEffect, useLayoutEffect, useState } from 'react';
import { configClass, varsClass } from 'folds';
import { useLocation } from 'react-router-dom';
import {
  DarkTheme,
  LightTheme,
  OysterunTheme,
  ThemeContextProvider,
  ThemeKind,
  useActiveTheme,
  useSystemThemeKind,
} from '../hooks/useTheme';
import type { Theme } from '../hooks/useTheme';
import { useSetting } from '../state/hooks/settings';
import type { ChatTheme } from '../state/settings';
import { settingsAtom } from '../state/settings';
import { hasOysterunHostSessionRoute } from '../../oysterun/OysterunHostClient';
import { isOysterunMessageSearchPath } from '../../oysterun/messageSearchPaths';
import { scheduleOysterunAndroidSystemBarsSync } from '../../oysterun/OysterunAndroidSystemBars';

function getOysterunRouteCTheme(
  activeTheme: Theme,
  chatTheme: ChatTheme,
  pathname: string
): Theme {
  // Route C owns its default theme and does not inherit browser/system light mode.
  // P421: every /app page shows the same Session sidebar as Chat, so it keeps
  // the Chat theme there too.
  if (
    !hasOysterunHostSessionRoute() &&
    !isOysterunMessageSearchPath(pathname) &&
    !pathname.startsWith('/app/') &&
    !pathname.startsWith('/oysterun-no-session/')
  ) {
    return activeTheme;
  }
  if (chatTheme === 'dark') return DarkTheme;
  if (chatTheme === 'light') return LightTheme;
  return OysterunTheme;
}

export function UnAuthRouteThemeManager() {
  const systemThemeKind = useSystemThemeKind();

  useEffect(() => {
    document.body.className = '';
    document.body.classList.add(configClass, varsClass);
    if (systemThemeKind === ThemeKind.Dark) {
      document.body.classList.add(...DarkTheme.classNames);
    }
    if (systemThemeKind === ThemeKind.Light) {
      document.body.classList.add(...LightTheme.classNames);
    }
  }, [systemThemeKind]);
  useEffect(() => scheduleOysterunAndroidSystemBarsSync(), [systemThemeKind]);

  return null;
}

export function AuthRouteThemeManager({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const activeTheme = useActiveTheme();
  const [chatTheme] = useSetting(settingsAtom, 'chat_theme');
  const routeScopedTheme = getOysterunRouteCTheme(activeTheme, chatTheme, pathname);
  const [monochromeMode] = useSetting(settingsAtom, 'monochromeMode');

  // Before paint: entering Chat must not paint one frame in the previous
  // (e.g. dark system) theme before the Oysterun theme (R1027-OW12).
  useLayoutEffect(() => {
    document.body.className = '';
    document.body.classList.add(configClass, varsClass);

    document.body.classList.add(...routeScopedTheme.classNames);

    if (monochromeMode) {
      document.body.style.filter = 'grayscale(1)';
    } else {
      document.body.style.filter = '';
    }
  }, [routeScopedTheme, monochromeMode]);
  // P598: Android status/gesture bar icons follow the page shown after a route or theme change.
  useEffect(() => scheduleOysterunAndroidSystemBarsSync(), [routeScopedTheme, pathname]);

  return <ThemeContextProvider value={routeScopedTheme}>{children}</ThemeContextProvider>;
}

/**
 * A page without a Chat (Message Search opened from Sessions) gets the same
 * Route C theme as the Chat; leaving it gives the body back the classes it had,
 * so the Sessions page is unchanged.
 */
export function OysterunSessionlessThemeManager({ children }: { children: ReactNode }) {
  // Read before the theme manager below changes the body.
  const [previous] = useState(() => ({
    className: document.body.className,
    filter: document.body.style.filter,
  }));
  useLayoutEffect(
    () => () => {
      document.body.className = previous.className;
      document.body.style.filter = previous.filter;
    },
    [previous]
  );
  return <AuthRouteThemeManager>{children}</AuthRouteThemeManager>;
}

