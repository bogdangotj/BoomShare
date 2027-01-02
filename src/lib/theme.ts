import type { ThemeMode } from '../types';

export interface AppliedTheme {
  isDark: boolean;
  seed: string;
  usedDynamic: boolean;
}

/** Fixed palette of the Kostyl Studios "Missing Texture" design system. */
export const COLORS = {
  canvas: '#07060A',
  surface1: '#100C18',
  surface2: '#181222',
  surface3: '#22182F',
  hairline: '#2B2038',
  hairlineStrong: '#4A3566',
  ink: '#F7F3FF',
  inkMuted: '#C9BEDB',
  inkSubtle: '#9F91B8',
  primary: '#F23BFF',
  primaryBright: '#FF7DFF',
  primaryViolet: '#B84DFF',
  primarySoft: '#2A1233',
  onPrimary: '#0A0710',
  checkerBlack: '#050408',
  checkerMagenta: '#F23BFF',
  success: '#9EF0B0',
  warning: '#FFD37A',
  error: '#FF7AA8',
} as const;

const CSS_VARS: [string, string][] = [
  ['canvas', COLORS.canvas],
  ['surface-1', COLORS.surface1],
  ['surface-2', COLORS.surface2],
  ['surface-3', COLORS.surface3],
  ['hairline', COLORS.hairline],
  ['hairline-strong', COLORS.hairlineStrong],
  ['ink', COLORS.ink],
  ['ink-muted', COLORS.inkMuted],
  ['ink-subtle', COLORS.inkSubtle],
  ['primary', COLORS.primary],
  ['primary-bright', COLORS.primaryBright],
  ['primary-violet', COLORS.primaryViolet],
  ['primary-soft', COLORS.primarySoft],
  ['on-primary', COLORS.onPrimary],
  ['checker-black', COLORS.checkerBlack],
  ['checker-magenta', COLORS.checkerMagenta],
  ['success', COLORS.success],
  ['warning', COLORS.warning],
  ['error', COLORS.error],
];

/**
 * The app uses one fixed dark theme. Dynamic color and light themes are disabled
 * by design, so the arguments are accepted for compatibility and ignored.
 */
export function applyTheme(_options: {
  mode: ThemeMode;
  systemDark: boolean;
  seedColor: string;
  dynamicSeed?: string | null;
  useDynamicColor: boolean;
}): AppliedTheme {
  const root = document.documentElement;
  for (const [name, value] of CSS_VARS) {
    root.style.setProperty(`--${name}`, value);
  }
  root.dataset.theme = 'dark';
  root.style.colorScheme = 'dark';

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', COLORS.canvas);

  return { isDark: true, seed: COLORS.primary, usedDynamic: false };
}
