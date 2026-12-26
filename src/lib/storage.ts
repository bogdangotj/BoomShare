import type { HistoryEntry, Settings } from '../types';

const SETTINGS_KEY = 'boomshare.settings.v1';
const HISTORY_KEY = 'boomshare.history.v1';
const LAST_EVENT_KEY = 'boomshare.lastEventAt.v1';

export const DEFAULT_SEED = '#A9421C';

export const DEFAULT_SETTINGS: Settings = {
  deviceName: '',
  themeMode: 'system',
  seedColor: DEFAULT_SEED,
  useDynamicColor: true,
  receiveOn: false,
};

export const SEED_PRESETS: { name: string; value: string }[] = [
  { name: 'Терракота', value: '#A9421C' },
  { name: 'Океан', value: '#1E5FA8' },
  { name: 'Лес', value: '#2E6B3F' },
  { name: 'Лаванда', value: '#6750A4' },
  { name: 'Вишня', value: '#A23A5A' },
  { name: 'Графит', value: '#4A5A66' },
];

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const themeMode = parsed.themeMode === 'light' || parsed.themeMode === 'dark' || parsed.themeMode === 'system' ? parsed.themeMode : 'system';
    return {
      deviceName: typeof parsed.deviceName === 'string' ? parsed.deviceName : '',
      themeMode,
      seedColor: typeof parsed.seedColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.seedColor) ? parsed.seedColor : DEFAULT_SEED,
      useDynamicColor: typeof parsed.useDynamicColor === 'boolean' ? parsed.useDynamicColor : true,
      receiveOn: parsed.receiveOn === true,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Storage can be unavailable in private mode. The app still works for this session.
  }
}

export function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as HistoryEntry[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry) => entry && typeof entry.id === 'string' && typeof entry.fileName === 'string').slice(0, 300);
  } catch {
    return [];
  }
}

export function saveHistory(history: HistoryEntry[]): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 300)));
  } catch {
    // Ignore quota errors: history is not critical for transfers.
  }
}

export function loadLastEventAt(): number {
  try {
    const value = Number(localStorage.getItem(LAST_EVENT_KEY));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

export function saveLastEventAt(timestamp: number): void {
  try {
    localStorage.setItem(LAST_EVENT_KEY, String(timestamp));
  } catch {
    // Ignore.
  }
}
