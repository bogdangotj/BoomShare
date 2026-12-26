import {
  Hct,
  MaterialDynamicColors as M,
  SchemeTonalSpot,
  argbFromHex,
  hexFromArgb,
  type DynamicColor,
} from '@material/material-color-utilities';
import type { ThemeMode } from '../types';
import { isHexColor } from './format';
import { DEFAULT_SEED } from './storage';

const ROLE_VARS: [string, DynamicColor][] = [
  ['primary', M.primary],
  ['on-primary', M.onPrimary],
  ['primary-container', M.primaryContainer],
  ['on-primary-container', M.onPrimaryContainer],
  ['secondary', M.secondary],
  ['on-secondary', M.onSecondary],
  ['secondary-container', M.secondaryContainer],
  ['on-secondary-container', M.onSecondaryContainer],
  ['tertiary', M.tertiary],
  ['on-tertiary', M.onTertiary],
  ['tertiary-container', M.tertiaryContainer],
  ['on-tertiary-container', M.onTertiaryContainer],
  ['error', M.error],
  ['on-error', M.onError],
  ['error-container', M.errorContainer],
  ['on-error-container', M.onErrorContainer],
  ['surface', M.surface],
  ['surface-dim', M.surfaceDim],
  ['surface-bright', M.surfaceBright],
  ['surface-lowest', M.surfaceContainerLowest],
  ['surface-low', M.surfaceContainerLow],
  ['surface-container', M.surfaceContainer],
  ['surface-high', M.surfaceContainerHigh],
  ['surface-highest', M.surfaceContainerHighest],
  ['on-surface', M.onSurface],
  ['on-surface-variant', M.onSurfaceVariant],
  ['surface-variant', M.surfaceVariant],
  ['outline', M.outline],
  ['outline-variant', M.outlineVariant],
  ['inverse-surface', M.inverseSurface],
  ['inverse-on-surface', M.inverseOnSurface],
  ['inverse-primary', M.inversePrimary],
  ['scrim', M.scrim],
];

export interface AppliedTheme {
  isDark: boolean;
  seed: string;
  usedDynamic: boolean;
}

/**
 * Builds a Material 3 color scheme from a seed color and writes it as CSS variables.
 * Android uses the wallpaper seed, Windows uses the system accent color, otherwise a preset seed.
 */
export function applyTheme(options: {
  mode: ThemeMode;
  systemDark: boolean;
  seedColor: string;
  dynamicSeed?: string | null;
  useDynamicColor: boolean;
}): AppliedTheme {
  const isDark = options.mode === 'dark' || (options.mode === 'system' && options.systemDark);
  const usedDynamic = options.useDynamicColor && isHexColor(options.dynamicSeed);
  const seed = usedDynamic ? (options.dynamicSeed as string) : isHexColor(options.seedColor) ? options.seedColor : DEFAULT_SEED;

  const scheme = new SchemeTonalSpot(Hct.fromInt(argbFromHex(seed)), isDark, 0);
  const root = document.documentElement;
  for (const [name, role] of ROLE_VARS) {
    root.style.setProperty(`--${name}`, hexFromArgb(role.getArgb(scheme)));
  }
  root.style.setProperty('--shadow', '#000000');
  root.dataset.theme = isDark ? 'dark' : 'light';
  root.style.colorScheme = isDark ? 'dark' : 'light';

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', hexFromArgb(M.surface.getArgb(scheme)));

  return { isDark, seed, usedDynamic };
}
