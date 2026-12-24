import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Appearance, useColorScheme } from 'react-native';
import * as SplashScreen from 'expo-splash-screen';

import { AppColors, ColorSchemes, ThemeMode } from '@/constants/theme';
import { getThemeMode, setThemeMode as persistThemeMode } from '../../settings';

SplashScreen.preventAutoHideAsync().catch(() => {});

type AppThemeContextValue = {
  colors: AppColors;
  isDark: boolean;
  /** User preference: 'system' | 'light' | 'dark'. */
  mode: ThemeMode;
  /** Resolved appearance actually applied: 'light' | 'dark'. */
  resolvedMode: 'light' | 'dark';
  setMode: (mode: ThemeMode) => Promise<void>;
  toggleMode: () => Promise<void>;
};

const AppThemeContext = createContext<AppThemeContextValue | null>(null);

function applyAppearance(nextMode: ThemeMode) {
  // 'unspecified' lets RN follow the OS color scheme when mode === 'system'.
  Appearance.setColorScheme(nextMode === 'system' ? 'unspecified' : nextMode);
}

export function AppThemeProvider({ children }: { children: React.ReactNode }) {
  const systemScheme = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode | null>(null);

  useEffect(() => {
    let mounted = true;
    const safetyTimer = setTimeout(() => {
      if (mounted) setModeState((prev) => prev ?? 'system');
    }, 1500);

    getThemeMode()
      .then((savedMode: ThemeMode) => {
        if (!mounted) return;
        const normalized: ThemeMode =
          savedMode === 'dark' || savedMode === 'light' || savedMode === 'system'
            ? savedMode
            : 'system';
        setModeState(normalized);
        applyAppearance(normalized);
      })
      .catch(() => {
        if (!mounted) return;
        setModeState('system');
        applyAppearance('system');
      })
      .finally(() => {
        clearTimeout(safetyTimer);
      });

    return () => {
      mounted = false;
      clearTimeout(safetyTimer);
    };
  }, []);

  useEffect(() => {
    if (!mode) return;
    SplashScreen.hideAsync().catch(() => {});
  }, [mode]);

  const setMode = useCallback(async (nextMode: ThemeMode) => {
    setModeState(nextMode);
    applyAppearance(nextMode);
    await persistThemeMode(nextMode);
  }, []);

  const resolvedMode: 'light' | 'dark' =
    mode === 'dark'
      ? 'dark'
      : mode === 'light'
        ? 'light'
        : systemScheme === 'dark'
          ? 'dark'
          : 'light';

  const toggleMode = useCallback(async () => {
    if (!mode) return;
    await setMode(resolvedMode === 'dark' ? 'light' : 'dark');
  }, [mode, resolvedMode, setMode]);

  const value = useMemo(
    () =>
      mode
        ? {
            colors: ColorSchemes[resolvedMode],
            isDark: resolvedMode === 'dark',
            mode,
            resolvedMode,
            setMode,
            toggleMode,
          }
        : null,
    [mode, resolvedMode, setMode, toggleMode],
  );

  // Keep splash visible until persisted theme is applied — avoids light→dark flash.
  if (!value) {
    return null;
  }

  return <AppThemeContext.Provider value={value}>{children}</AppThemeContext.Provider>;
}

export function useAppTheme() {
  const value = useContext(AppThemeContext);
  if (!value) {
    throw new Error('useAppTheme must be used inside AppThemeProvider');
  }
  return value;
}
