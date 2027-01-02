import type { HistoryEntry, Settings } from '../types';

const SETTINGS_KEY = 'boomshare.settings.v1';
const HISTORY_KEY = 'boomshare.history.v1';
const LAST_EVENT_KEY = 'boomshare.lastEventAt.v1';

export const APP_VERSION = typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : '1.3.1';

export const DEFAULT_SEED = '#A9421C';

export const DEFAULT_SETTINGS: Settings = {
  deviceName: '',
  themeMode: 'system',
  seedColor: DEFAULT_SEED,
  useDynamicColor: true,
  receiveOn: false,
  autoAccept: false,
  autoReceive: false,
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
      deviceName: typeof parsed.deviceName === 'string' ? parsed.deviceName.slice(0, 40) : '',
      themeMode,
      seedColor: typeof parsed.seedColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.seedColor) ? parsed.seedColor : DEFAULT_SEED,
      useDynamicColor: typeof parsed.useDynamicColor === 'boolean' ? parsed.useDynamicColor : true,
      receiveOn: parsed.receiveOn === true,
      autoAccept: parsed.autoAccept === true,
      autoReceive: parsed.autoReceive === true,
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
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const validStatuses = new Set(['offered', 'queued', 'started', 'progress', 'done', 'error', 'cancelled']);
    const valid: HistoryEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Partial<HistoryEntry>;
      if (typeof entry.id !== 'string' || !entry.id || typeof entry.fileName !== 'string') continue;
      const direction = entry.direction === 'send' || entry.direction === 'receive' ? entry.direction : 'receive';
      const transport = entry.transport === 'bluetooth' ? 'bluetooth' : 'wifi';
      const status = typeof entry.status === 'string' && validStatuses.has(entry.status) ? entry.status : 'done';
      valid.push({
        id: entry.id,
        direction,
        transport,
        status,
        fileName: entry.fileName,
        fileSize: Number.isFinite(entry.fileSize) && (entry.fileSize as number) >= 0 ? (entry.fileSize as number) : 0,
        bytes: Number.isFinite(entry.bytes) && (entry.bytes as number) >= 0 ? (entry.bytes as number) : 0,
        mime: typeof entry.mime === 'string' ? entry.mime : undefined,
        peerName: typeof entry.peerName === 'string' && entry.peerName ? entry.peerName : 'Устройство',
        uri: typeof entry.uri === 'string' ? entry.uri : undefined,
        path: typeof entry.path === 'string' ? entry.path : undefined,
        error: typeof entry.error === 'string' ? entry.error : undefined,
        timestamp: Number.isFinite(entry.timestamp) && (entry.timestamp as number) > 0 ? (entry.timestamp as number) : Date.now(),
      });
      if (valid.length >= 300) break;
    }
    return valid;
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
