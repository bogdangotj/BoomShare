import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import {
  detectBridgeKind,
  getBridge,
  getCapabilities,
  type BridgeKind,
} from '../lib/bridge';
import {
  formatBytes,
  makeId,
  plural,
  sanitizeErrorMessage,
  transportLabel,
} from '../lib/format';
import {
  APP_VERSION,
  loadHistory,
  loadLastEventAt,
  loadSettings,
  saveHistory,
  saveLastEventAt,
  saveSettings,
} from '../lib/storage';
import { applyTheme } from '../lib/theme';
import type {
  BluetoothState,
  FileRef,
  HistoryEntry,
  InitResult,
  NetworkInfo,
  Peer,
  ReceiveStartResult,
  ReceiveStateEvent,
  Screen,
  Settings,
  SnackbarState,
  TransferEvent,
  TransferItem,
  TransferStatus,
  UiTransfer,
  UpdateInfo,
} from '../types';

const STATUS_RANK: Record<TransferStatus, number> = {
  offered: 0,
  queued: 1,
  started: 2,
  progress: 3,
  done: 4,
  error: 4,
  cancelled: 4,
};
const TERMINAL_RANK = STATUS_RANK.done;

function errorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    return String((error as { code: unknown }).code ?? '');
  }
  return '';
}

function humanError(error: unknown, fallback = 'Что-то пошло не так.'): string {
  const code = errorCode(error);
  const message = sanitizeErrorMessage(error).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');
  if (code === 'UNSUPPORTED') return message;
  if (code === 'LOCAL_NETWORK_PERMISSION' || code === 'PERMISSION_DENIED') {
    return 'Нужно разрешение. Откройте настройки приложения и разрешите доступ.';
  }
  if (code === 'BLUETOOTH_OFF') return 'Bluetooth выключен.';
  if (code === 'BLUETOOTH_UNSUPPORTED') return 'На этом устройстве нет Bluetooth.';
  if (code === 'NOT_PAIRED') return 'Сначала сопрягите устройство в Bluetooth.';
  if (code === 'NO_RECEIVER') return 'Устройство не отвечает. Включён ли на нём приём?';
  if (message && message !== 'Unsupported' && !message.startsWith('Unable to')) return message;
  return fallback;
}

function friendlyTransferError(raw?: string): string {
  if (!raw) return 'Не удалось передать файл.';
  if (raw.includes('ECONNREFUSED') || raw.includes('Connection refused')) return 'Устройство не отвечает. Включён ли на нём приём?';
  if (raw.includes('ETIMEDOUT') || raw.includes('timed out') || raw.includes('Timeout')) return 'Время ожидания истекло. Проверьте соединение.';
  if (raw.includes('ENOSPC') || raw.includes('No space')) return 'На устройстве недостаточно места.';
  if (raw.includes('EPERM') || raw.includes('Permission denied')) return 'Нет доступа к сети или файлу.';
  return raw;
}

function mergePeers(base: Peer[], incoming: Peer[]): Peer[] {
  const map = new Map<string, Peer>();
  for (const peer of base) map.set(peer.id, peer);
  for (const peer of incoming) map.set(peer.id, { ...map.get(peer.id), ...peer });
  return [...map.values()];
}

function mergeBluetoothPeers(base: Peer[], incoming: Peer[]): Peer[] {
  const map = new Map<string, Peer>();
  for (const peer of base) map.set(peer.id, peer);
  for (const peer of incoming) {
    const previous = map.get(peer.id);
    map.set(peer.id, { ...previous, ...peer, paired: peer.paired ?? previous?.paired ?? false });
  }
  return [...map.values()].sort((a, b) => {
    if (Boolean(a.paired) !== Boolean(b.paired)) return a.paired ? -1 : 1;
    return a.name.localeCompare(b.name, 'ru');
  });
}

function useSystemDark(): boolean {
  const [dark, setDark] = useState(() => typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const listener = (event: MediaQueryListEvent) => setDark(event.matches);
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, []);
  return dark;
}

export function useBoomShare() {
  const bridgeKind: BridgeKind = useMemo(() => detectBridgeKind(), []);
  const bridge = useMemo(() => getBridge(), []);
  const capabilities = useMemo(() => getCapabilities(bridgeKind), [bridgeKind]);

  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory());
  const [info, setInfo] = useState<InitResult | null>(null);
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>('home');
  const [receiveRunning, setReceiveRunning] = useState(false);
  const [receiveBusy, setReceiveBusy] = useState(false);
  const [network, setNetwork] = useState<NetworkInfo>({ ips: [], port: 47821 });
  const [wifiPeers, setWifiPeers] = useState<Peer[]>([]);
  const [manualPeers, setManualPeers] = useState<Peer[]>([]);
  const [btPeers, setBtPeers] = useState<Peer[]>([]);
  const [btSupported, setBtSupported] = useState(capabilities.bluetooth);
  const [btEnabled, setBtEnabled] = useState(false);
  const [btScanning, setBtScanning] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [wifiBlocked, setWifiBlocked] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<FileRef[]>([]);
  const [picking, setPicking] = useState(false);
  const [transfers, setTransfers] = useState<Record<string, UiTransfer>>({});
  const [snackbar, setSnackbar] = useState<SnackbarState | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);

  const systemDark = useSystemDark();

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const infoRef = useRef(info);
  infoRef.current = info;
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const selectedRef = useRef(selectedFiles);
  selectedRef.current = selectedFiles;
  const transfersRef = useRef(transfers);
  transfersRef.current = transfers;

  const historyInitializedRef = useRef(false);
  const finishedIdsRef = useRef<Set<string>>(new Set());
  if (!historyInitializedRef.current) {
    historyInitializedRef.current = true;
    finishedIdsRef.current = new Set(history.map((entry) => entry.id));
  }
  const statusRankRef = useRef<Map<string, TransferStatus>>(new Map());
  const cancelledRef = useRef<Set<string>>(new Set());
  const timersRef = useRef<Map<string, number>>(new Map());
  const lastEventAtRef = useRef<number>(loadLastEventAt());
  const lastEventSaveRef = useRef<number | null>(null);
  const discoveringRef = useRef(false);
  const permissionDeniedRef = useRef(false);
  const btInitializedRef = useRef(false);
  const readyRef = useRef(false);
  readyRef.current = ready;
  const updateBusyRef = useRef(false);
  const installBusyRef = useRef(false);
  const autoUpdateCheckedRef = useRef(false);
  const autoReceiveDoneRef = useRef(false);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const showSnackbar = useCallback(
    (text: string, actionLabel?: string, action?: () => void, tone: 'default' | 'error' = 'default') => {
      setSnackbar({ key: Date.now() + Math.random(), text, actionLabel, action, tone });
    },
    [],
  );

  const currentName = useCallback((): string => {
    return settingsRef.current.deviceName.trim() || infoRef.current?.defaultName || 'KostylShare';
  }, []);

  const scheduleLastEventSave = useCallback(() => {
    if (lastEventSaveRef.current !== null) return;
    lastEventSaveRef.current = window.setTimeout(() => {
      lastEventSaveRef.current = null;
      saveLastEventAt(lastEventAtRef.current);
    }, 350);
  }, []);

  const removeTransferLater = useCallback((id: string, delay: number) => {
    const existing = timersRef.current.get(id);
    if (existing) window.clearTimeout(existing);
    const timer = window.setTimeout(() => {
      timersRef.current.delete(id);
      setTransfers((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }, delay);
    timersRef.current.set(id, timer);
  }, []);

  const addHistoryEntry = useCallback((entry: HistoryEntry) => {
    if (finishedIdsRef.current.has(entry.id)) return;
    finishedIdsRef.current.add(entry.id);
    setHistory((prev) => [entry, ...prev.filter((item) => item.id !== entry.id)].slice(0, 300));
  }, []);

  const openReceived = useCallback(
    async (params: { uri?: string; path?: string; mime?: string; name?: string }) => {
      try {
        await bridge.openFile(params);
      } catch (error) {
        showSnackbar(humanError(error, 'Не удалось открыть файл.'), undefined, undefined, 'error');
      }
    },
    [bridge, showSnackbar],
  );

  const processTransferEvent = useCallback(
    (raw: TransferEvent) => {
      if (!raw || typeof raw.id !== 'string' || !raw.status) return;
      const rank = STATUS_RANK[raw.status];
      if (rank === undefined) return;
      const previousStatus = statusRankRef.current.get(raw.id);
      const previousRank = previousStatus === undefined ? -1 : STATUS_RANK[previousStatus];
      if (rank < previousRank) return;
      if (rank >= TERMINAL_RANK && previousRank >= TERMINAL_RANK) return;
      statusRankRef.current.set(raw.id, raw.status);
      if (statusRankRef.current.size > 500) {
        for (const key of statusRankRef.current.keys()) {
          if (statusRankRef.current.size <= 350) break;
          if (!transfersRef.current[key]) statusRankRef.current.delete(key);
        }
      }

      const now = Date.now();
      const timestamp = Number.isFinite(raw.timestamp) && raw.timestamp > 0 ? raw.timestamp : now;
      if (raw.timestamp) {
        lastEventAtRef.current = Math.max(lastEventAtRef.current, timestamp);
        scheduleLastEventSave();
      }
      const event: TransferEvent = { ...raw, timestamp };

      setTransfers((prev) => {
        const old = prev[event.id];
        const isFirstByte =
          event.status === 'progress' &&
          event.bytes > 0 &&
          (!old || old.bytes === 0 || old.status === 'started' || old.status === 'queued' || old.waiting);
        const startedAt = old?.startedAt ?? (rank >= 1 ? timestamp : now);
        let speed = isFirstByte ? 0 : (old?.speed ?? 0);
        let lastSampleAt = isFirstByte ? now : (old?.lastSampleAt ?? now);
        if (event.status === 'progress' && event.bytes > 0 && !isFirstByte) {
          const elapsed = (now - lastSampleAt) / 1000;
          if (elapsed >= 0.2) {
            const instant = Math.max(0, (event.bytes - (old?.bytes ?? 0)) / elapsed);
            speed = old && old.speed > 0 ? old.speed * 0.55 + instant * 0.45 : instant;
            lastSampleAt = now;
          }
        }
        const next: UiTransfer = {
          ...event,
          waiting: event.status === 'started' ? Boolean(event.waiting) : false,
          speed: event.status === 'progress' || event.status === 'started' ? speed : 0,
          startedAt,
          lastSampleAt,
        };
        return { ...prev, [event.id]: next };
      });

      if (rank >= TERMINAL_RANK) {
        cancelledRef.current.delete(event.id);
        const wasOffer = previousStatus === 'offered';
        if (!(wasOffer && event.status === 'cancelled')) {
          addHistoryEntry({
            id: event.id,
            direction: event.direction,
            transport: event.transport,
            status: event.status,
            fileName: event.fileName,
            fileSize: event.fileSize,
            bytes: event.bytes,
            mime: event.mime,
            peerName: event.peerName,
            uri: event.uri,
            path: event.path,
            error: event.error,
            timestamp,
          });
        }
        removeTransferLater(event.id, event.status === 'error' ? 16000 : 7000);

        if (event.status === 'done') {
          if (event.direction === 'receive') {
            showSnackbar(
              `«${event.fileName}» получен`,
              event.uri || event.path ? 'Открыть' : undefined,
              event.uri || event.path
                ? () => {
                    void openReceived({ uri: event.uri, path: event.path, mime: event.mime, name: event.fileName });
                  }
                : undefined,
            );
          }
        } else if (event.status === 'error') {
          const prefix = event.direction === 'receive' ? 'Ошибка приёма' : 'Ошибка отправки';
          showSnackbar(`${prefix}: ${friendlyTransferError(event.error)}`, undefined, undefined, 'error');
        } else if (event.status === 'cancelled') {
          if (wasOffer) {
            showSnackbar(event.error ? `«${event.fileName}»: ${event.error}` : 'Входящий файл отклонён');
          } else {
            showSnackbar(`Передача «${event.fileName}» отменена`);
          }
        }
      }
    },
    [addHistoryEntry, openReceived, removeTransferLater, scheduleLastEventSave, showSnackbar],
  );

  const upsertBluetoothPeers = useCallback((devices: Peer[] | undefined) => {
    if (!devices || devices.length === 0) return;
    setBtPeers((prev) => mergeBluetoothPeers(prev, devices));
  }, []);

  const applyBluetoothState = useCallback(
    (state: BluetoothState) => {
      setBtSupported(state.supported);
      setBtEnabled(state.enabled);
      if (state.scanning !== undefined) setBtScanning(state.scanning);
      if (state.devices) upsertBluetoothPeers(state.devices);
      if (state.error) showSnackbar(state.error, undefined, undefined, 'error');
    },
    [showSnackbar, upsertBluetoothPeers],
  );

  const refreshPeers = useCallback(
    async (manual = false) => {
      if (bridgeKind === 'web' || discoveringRef.current) return;
      if (!manual && permissionDeniedRef.current) return;
      if (manual) permissionDeniedRef.current = false;
      discoveringRef.current = true;
      setDiscovering(true);
      try {
        const found = await bridge.discover(currentName());
        setWifiPeers(found);
        permissionDeniedRef.current = false;
        setWifiBlocked(false);
      } catch (error) {
        const code = errorCode(error);
        if (code === 'PERMISSION_DENIED' || code === 'LOCAL_NETWORK_PERMISSION') {
          permissionDeniedRef.current = true;
          setWifiBlocked(true);
          if (manual) {
            showSnackbar('Разрешите доступ к локальной сети в настройках приложения.', 'Настройки', () => {
              void bridge.openAppSettings().catch(() => {});
            }, 'error');
          }
        } else if (manual) {
          showSnackbar(humanError(error, 'Не удалось выполнить поиск устройств.'), undefined, undefined, 'error');
        }
      } finally {
        discoveringRef.current = false;
        setDiscovering(false);
      }
    },
    [bridge, bridgeKind, currentName, showSnackbar],
  );

  const refreshBluetooth = useCallback(
    async (scan = false) => {
      if (!capabilities.bluetooth) return;
      try {
        const state = scan ? await bridge.startBluetoothScan() : await bridge.getBluetoothState();
        btInitializedRef.current = true;
        applyBluetoothState(state);
        if (scan && state.supported && state.enabled) setBtScanning(true);
      } catch (error) {
        const code = errorCode(error);
        if (code === 'PERMISSION_DENIED') {
          showSnackbar('Разрешите доступ к устройствам рядом, чтобы использовать Bluetooth.', undefined, undefined, 'error');
        } else {
          showSnackbar(humanError(error, 'Не удалось запустить Bluetooth.'), undefined, undefined, 'error');
        }
      }
    },
    [applyBluetoothState, bridge, capabilities.bluetooth, showSnackbar],
  );

  const stopBluetoothScan = useCallback(async () => {
    try {
      await bridge.stopBluetoothScan();
    } catch {
      // Ignore: scanning stops by itself after the system timeout.
    }
    setBtScanning(false);
  }, [bridge]);

  // Register native event listeners once.
  useEffect(() => {
    const offTransfer = bridge.onTransferEvent(processTransferEvent);
    const offReceive = bridge.onReceiveState((state: ReceiveStateEvent) => {
      setReceiveRunning(state.running);
      if (state.network) {
        setNetwork((prev) => ({
          ...prev,
          ...state.network,
          ips: state.network?.ips?.length ? state.network.ips : prev.ips,
          downloadDir: state.network?.downloadDir ?? prev.downloadDir,
        }));
      }
      if (state.error) showSnackbar(state.error, undefined, undefined, 'error');
      if (!state.running) {
        updateSettings({ receiveOn: false });
      }
    });
    const offBtPeers = bridge.onBluetoothPeers((event) => {
      upsertBluetoothPeers(event.devices);
    });
    const offBtState = bridge.onBluetoothState((state) => {
      btInitializedRef.current = true;
      applyBluetoothState(state);
    });
    return () => {
      offTransfer();
      offReceive();
      offBtPeers();
      offBtState();
    };
  }, [applyBluetoothState, bridge, processTransferEvent, showSnackbar, updateSettings, upsertBluetoothPeers]);

  // Initial load.
  useEffect(() => {
    let disposed = false;
    (async () => {
      try {
        const result = await bridge.init();
        if (disposed) return;
        setInfo(result);
        setNetwork((prev) => ({
          ...prev,
          ...result.network,
          ips: result.network.ips?.length ? result.network.ips : prev.ips,
          downloadDir: result.network.downloadDir ?? prev.downloadDir,
        }));
        setReceiveRunning(result.receiveRunning);

        if (!settingsRef.current.deviceName.trim() && result.defaultName) {
          const next = { ...settingsRef.current, deviceName: result.defaultName };
          settingsRef.current = next;
          setSettings(next);
          saveSettings(next);
        }
        if (typeof result.autoAccept === 'boolean' && result.autoAccept !== settingsRef.current.autoAccept) {
          const next = { ...settingsRef.current, autoAccept: result.autoAccept };
          settingsRef.current = next;
          setSettings(next);
          saveSettings(next);
        }

        try {
          const missed = await bridge.getEventsSince(Math.max(0, lastEventAtRef.current - 1000));
          missed.forEach(processTransferEvent);
        } catch {
          // Event replay is best-effort.
        }

        const name = currentName();
        if (!result.receiveRunning && settingsRef.current.receiveOn && !settingsRef.current.autoReceive) {
          // Receiving is only restarted automatically when the user opted into autoReceive.
          updateSettings({ receiveOn: false });
        }
        if (result.receiveRunning) {
          void bridge.setDeviceName(name).catch(() => {});
        }
        if (!disposed) setReady(true);
      } catch (error) {
        if (!disposed) {
          setInitError(humanError(error, 'Не удалось запустить KostylShare.'));
          setReady(true);
        }
      }
    })();
    return () => {
      disposed = true;
    };
  }, [bridge, currentName, processTransferEvent, updateSettings]);

  // Keep the native device name in sync.
  useEffect(() => {
    if (!ready) return;
    const name = settings.deviceName.trim();
    if (!name) return;
    const timer = window.setTimeout(async () => {
      try {
        await bridge.setDeviceName(name);
        if (bridgeKind !== 'web') {
          const fresh = await bridge.getNetworkInfo(name);
          setNetwork((prev) => ({
            ...prev,
            ...fresh,
            ips: fresh.ips?.length ? fresh.ips : prev.ips,
            downloadDir: fresh.downloadDir ?? prev.downloadDir,
          }));
        }
      } catch {
        // The name change is applied on the next explicit action.
      }
    }, 500);
    return () => window.clearTimeout(timer);
  }, [bridge, bridgeKind, ready, settings.deviceName]);

  // Apply the fixed dark theme.
  useEffect(() => {
    applyTheme({
      mode: settings.themeMode,
      systemDark,
      seedColor: settings.seedColor,
      dynamicSeed: info?.dynamicSeed,
      useDynamicColor: settings.useDynamicColor,
    });
  }, [info?.dynamicSeed, settings.seedColor, settings.themeMode, settings.useDynamicColor, systemDark]);

  // Persist history.
  useEffect(() => {
    saveHistory(history);
  }, [history]);

  // Periodic Wi-Fi discovery while the Home screen is visible.
  useEffect(() => {
    if (!ready || bridgeKind === 'web' || screen !== 'home') return;
    let disposed = false;
    const run = (manual = false) => {
      if (disposed || document.visibilityState !== 'visible') return;
      void refreshPeers(manual);
    };
    run(false);
    const interval = window.setInterval(() => run(false), 15000);
    const onVisibility = () => run(false);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [bridgeKind, ready, screen, refreshPeers]);

  // Refresh after returning from background; replay events that finished while paused.
  useEffect(() => {
    if (bridgeKind === 'web') return;
    let removed = false;
    let removeListener: (() => Promise<void>) | null = null;

    const resume = async () => {
      try {
        const missed = await bridge.getEventsSince(Math.max(0, lastEventAtRef.current - 1000));
        missed.forEach(processTransferEvent);
      } catch {
        // Ignore replay errors.
      }
      try {
        const fresh = await bridge.getNetworkInfo(currentName());
        setNetwork((prev) => ({
          ...prev,
          ...fresh,
          ips: fresh.ips?.length ? fresh.ips : prev.ips,
          downloadDir: fresh.downloadDir ?? prev.downloadDir,
        }));
      } catch {
        // Ignore.
      }
      if (screenRef.current === 'home') void refreshPeers(false);
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') void resume();
    };
    document.addEventListener('visibilitychange', onVisibility);

    if (bridgeKind === 'android') {
      CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) void resume();
      })
        .then((handle) => {
          if (removed) void handle.remove();
          else removeListener = () => handle.remove();
        })
        .catch(() => {});
    }

    return () => {
      removed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (removeListener) void removeListener();
    };
  }, [bridge, bridgeKind, currentName, processTransferEvent, refreshPeers]);

  // Hardware back button: close the active tab first, then leave the app.
  useEffect(() => {
    if (bridgeKind !== 'android') return;
    let removed = false;
    let removeListener: (() => Promise<void>) | null = null;
    CapacitorApp.addListener('backButton', () => {
      if (screenRef.current !== 'home') {
        setScreen('home');
      } else {
        void CapacitorApp.exitApp();
      }
    })
      .then((handle) => {
        if (removed) void handle.remove();
        else removeListener = () => handle.remove();
      })
      .catch(() => {});
    return () => {
      removed = true;
      if (removeListener) void removeListener();
    };
  }, [bridgeKind]);

  // Clear leftover timers on unmount.
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
      if (lastEventSaveRef.current !== null) window.clearTimeout(lastEventSaveRef.current);
    };
  }, []);

  const startReceive = useCallback(async () => {
    if (receiveBusy) return;
    if (bridgeKind === 'web') {
      showSnackbar('Приём файлов доступен в приложении KostylShare для Android или Windows.');
      return;
    }
    setReceiveBusy(true);
    try {
      const result: ReceiveStartResult = await bridge.startReceive(currentName());
      setNetwork((prev) => ({
        ...prev,
        ...result.network,
        ips: result.network.ips?.length ? result.network.ips : prev.ips,
        downloadDir: result.network.downloadDir ?? prev.downloadDir,
      }));
      setReceiveRunning(result.running);
      if (result.running) {
        updateSettings({ receiveOn: true });
        void refreshPeers(false);
      } else {
        updateSettings({ receiveOn: false });
        showSnackbar(result.error || 'Не удалось включить приём файлов.', undefined, undefined, 'error');
      }
    } catch (error) {
      const code = errorCode(error);
      updateSettings({ receiveOn: false });
      setReceiveRunning(false);
      if (code === 'PERMISSION_DENIED' || code === 'LOCAL_NETWORK_PERMISSION') {
        showSnackbar('Разрешите доступ к локальной сети в настройках приложения.', 'Настройки', () => {
          void bridge.openAppSettings().catch(() => {});
        }, 'error');
      } else {
        showSnackbar(humanError(error, 'Не удалось включить приём файлов.'), undefined, undefined, 'error');
      }
    } finally {
      setReceiveBusy(false);
    }
  }, [bridge, bridgeKind, currentName, receiveBusy, refreshPeers, showSnackbar, updateSettings]);

  const stopReceive = useCallback(async () => {
    if (receiveBusy) return;
    setReceiveBusy(true);
    try {
      await bridge.stopReceive();
      setReceiveRunning(false);
      updateSettings({ receiveOn: false });
    } catch (error) {
      showSnackbar(humanError(error, 'Не удалось выключить приём.'), undefined, undefined, 'error');
    } finally {
      setReceiveBusy(false);
    }
  }, [bridge, receiveBusy, showSnackbar, updateSettings]);

  const toggleReceive = useCallback(() => {
    if (receiveRunning) return stopReceive();
    return startReceive();
  }, [receiveRunning, startReceive, stopReceive]);

  const pickFiles = useCallback(async (): Promise<FileRef[]> => {
    if (bridgeKind === 'web') {
      showSnackbar('Обмен файлами доступен в приложении KostylShare для Android или Windows.');
      return [];
    }
    setPicking(true);
    try {
      const files = await bridge.chooseFiles();
      return files;
    } catch (error) {
      if (errorCode(error) !== 'CANCELLED') {
        showSnackbar(humanError(error, 'Не удалось выбрать файлы.'), undefined, undefined, 'error');
      }
      return [];
    } finally {
      setPicking(false);
    }
  }, [bridge, bridgeKind, showSnackbar]);

  const addSelectedFiles = useCallback((files: FileRef[]) => {
    if (!files.length) return;
    setSelectedFiles((prev) => {
      const keys = new Set(prev.map((file) => file.uri || file.path || file.id));
      const additions = files.filter((file) => !keys.has(file.uri || file.path || file.id));
      return [...prev, ...additions];
    });
  }, []);

  const selectFiles = useCallback(async () => {
    const files = await pickFiles();
    addSelectedFiles(files);
    if (files.length && screenRef.current !== 'home') setScreen('home');
  }, [addSelectedFiles, pickFiles]);

  const addMoreFiles = useCallback(async () => {
    addSelectedFiles(await pickFiles());
  }, [addSelectedFiles, pickFiles]);

  const handleSharedFiles = useCallback(
    async (notify: boolean) => {
      try {
        const files = await bridge.getSharedFiles();
        if (!files.length) return;
        addSelectedFiles(files);
        if (screenRef.current !== 'home') setScreen('home');
        if (notify) showSnackbar('Файлы из другого приложения добавлены. Выберите устройство для отправки.');
      } catch (error) {
        if (notify) showSnackbar(humanError(error, 'Не удалось открыть переданные файлы.'), undefined, undefined, 'error');
      }
    },
    [addSelectedFiles, bridge, showSnackbar],
  );

  // Files shared from other Android apps while KostylShare is running.
  useEffect(() => {
    if (bridgeKind !== 'android') return;
    const offShared = bridge.onSharedFiles(() => {
      void handleSharedFiles(true);
    });
    return () => offShared();
  }, [bridge, bridgeKind, handleSharedFiles]);

  // Files shared from other Android apps that launched KostylShare.
  useEffect(() => {
    if (!ready || bridgeKind !== 'android') return;
    void handleSharedFiles(true);
  }, [bridgeKind, handleSharedFiles, ready]);

  const setAutoAccept = useCallback(
    async (enabled: boolean) => {
      try {
        const applied = await bridge.setAutoAccept(enabled);
        updateSettings({ autoAccept: applied });
      } catch (error) {
        showSnackbar(humanError(error, 'Не удалось изменить настройку автоприёма.'), undefined, undefined, 'error');
      }
    },
    [bridge, showSnackbar, updateSettings],
  );

  const copyText = useCallback(
    async (text: string, message = 'Скопировано.') => {
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        showSnackbar(message);
      } catch {
        try {
          const area = document.createElement('textarea');
          area.value = text;
          area.style.position = 'fixed';
          area.style.opacity = '0';
          document.body.appendChild(area);
          area.select();
          const ok = document.execCommand('copy');
          document.body.removeChild(area);
          if (ok) {
            showSnackbar(message);
            return;
          }
        } catch {
          // Fall through to error snackbar.
        }
        showSnackbar('Не удалось скопировать.', undefined, undefined, 'error');
      }
    },
    [showSnackbar],
  );

  const addDroppedFiles = useCallback(
    async (fileList: FileList | File[]) => {
      if (bridgeKind === 'web') {
        showSnackbar('Перетаскивание файлов доступно в приложении KostylShare для Windows.');
        return;
      }
      const paths: string[] = [];
      for (const file of Array.from(fileList)) {
        const filePath = bridge.getPathForFile(file);
        if (filePath) paths.push(filePath);
      }
      if (!paths.length) {
        showSnackbar('Не удалось определить путь к файлам.');
        return;
      }
      try {
        const resolved = await bridge.resolvePaths(paths);
        if (!resolved.length) {
          showSnackbar('Выберите файлы, а не папки.');
          return;
        }
        addSelectedFiles(resolved);
        if (screenRef.current !== 'home') setScreen('home');
        showSnackbar(`Добавлено: ${resolved.length} ${plural(resolved.length, 'файл', 'файла', 'файлов')}`);
      } catch (error) {
        showSnackbar(humanError(error, 'Не удалось добавить файлы.'), undefined, undefined, 'error');
      }
    },
    [addSelectedFiles, bridge, bridgeKind, showSnackbar],
  );

  const removeSelected = useCallback((id: string) => {
    setSelectedFiles((prev) => prev.filter((file) => file.id !== id));
  }, []);

  const clearSelected = useCallback(() => setSelectedFiles([]), []);

  const finishTransferLocally = useCallback(
    (
      item: { id: string; batchId?: string; name: string; size: number; mime: string; uri?: string; path?: string },
      peer: Peer,
      status: Extract<TransferStatus, 'error' | 'cancelled'>,
      error?: string,
    ) => {
      processTransferEvent({
        id: item.id,
        batchId: item.batchId,
        direction: 'send',
        transport: peer.transport,
        status,
        fileName: item.name,
        fileSize: item.size,
        bytes: 0,
        mime: item.mime,
        peerName: peer.name,
        host: peer.host,
        error,
        timestamp: Date.now(),
      });
    },
    [processTransferEvent],
  );

  const sendFilesToPeer = useCallback(
    async (files: FileRef[], peer: Peer) => {
      if (bridgeKind === 'web') {
        showSnackbar('Обмен файлами доступен в приложении KostylShare для Android или Windows.');
        return;
      }
      if (!files.length) return;
      if (peer.transport === 'bluetooth' && !peer.paired) {
        showSnackbar(`Сначала сопрягите «${peer.name}» в Bluetooth.`);
        return;
      }
      if (peer.transport === 'wifi' && !capabilities.wifi) {
        showSnackbar('Wi‑Fi-передача недоступна на этом устройстве.');
        return;
      }
      if (peer.transport === 'bluetooth' && !capabilities.bluetooth) {
        showSnackbar('Bluetooth-передача недоступна на этом устройстве.');
        return;
      }

      const batchId = makeId('batch');
      const batch: TransferItem[] = files.map((file, index) => ({
        ...file,
        id: `${batchId}-${index}`,
        batchId,
      }));
      for (const item of batch) cancelledRef.current.delete(item.id);
      const senderName = currentName();
      setSelectedFiles([]);

      const now = Date.now();
      for (const item of batch) {
        processTransferEvent({
          id: item.id,
          batchId,
          direction: 'send',
          transport: peer.transport,
          status: 'queued',
          fileName: item.name,
          fileSize: item.size,
          bytes: 0,
          mime: item.mime,
          peerName: peer.name,
          host: peer.host,
          timestamp: now,
        });
      }

      const queue = [...batch];
      const concurrency = peer.transport === 'bluetooth' ? 1 : Math.min(2, queue.length);
      const worker = async () => {
        for (;;) {
          const item = queue.shift();
          if (!item) return;
          if (cancelledRef.current.has(item.id)) {
            cancelledRef.current.delete(item.id);
            continue;
          }
          try {
            await bridge.sendFiles({ batchId, peer, senderName, items: [item] });
            if (cancelledRef.current.has(item.id)) {
              finishTransferLocally(item, peer, 'cancelled');
            } else if ((STATUS_RANK[statusRankRef.current.get(item.id) ?? 'queued'] ?? 0) < TERMINAL_RANK) {
              finishTransferLocally(item, peer, 'error', 'Передача прервалась.');
            }
          } catch (error) {
            if (cancelledRef.current.has(item.id)) {
              finishTransferLocally(item, peer, 'cancelled');
            } else if ((STATUS_RANK[statusRankRef.current.get(item.id) ?? 'queued'] ?? 0) < TERMINAL_RANK) {
              const code = errorCode(error);
              let message = humanError(error, 'Не удалось отправить файл.');
              if (code === 'PERMISSION_DENIED' || code === 'LOCAL_NETWORK_PERMISSION') {
                message = 'Нужно разрешение на доступ к локальной сети.';
              } else if (code === 'NOT_PAIRED') {
                message = 'Сначала сопрягите устройство в Bluetooth.';
              }
              finishTransferLocally(item, peer, 'error', message);
            }
          } finally {
            cancelledRef.current.delete(item.id);
          }
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));
    },
    [bridge, bridgeKind, capabilities.bluetooth, capabilities.wifi, currentName, finishTransferLocally, processTransferEvent, showSnackbar],
  );

  const bondDevice = useCallback(
    async (peer: Peer) => {
      if (!capabilities.bluetooth || !peer.address) return;
      try {
        await bridge.bondDevice(peer.address);
        showSnackbar(`Подтвердите сопряжение с «${peer.name}» в системном окне.`);
      } catch (error) {
        showSnackbar(humanError(error, 'Не удалось начать сопряжение.'), undefined, undefined, 'error');
      }
    },
    [bridge, capabilities.bluetooth, showSnackbar],
  );

  const sendToPeer = useCallback(
    async (peer: Peer) => {
      if (peer.transport === 'bluetooth' && !peer.paired) {
        await bondDevice(peer);
        return;
      }
      const files = selectedRef.current;
      if (!files.length) {
        const picked = await pickFiles();
        if (picked.length) await sendFilesToPeer(picked, peer);
        return;
      }
      await sendFilesToPeer(files, peer);
    },
    [bondDevice, pickFiles, sendFilesToPeer],
  );

  const cancelTransfer = useCallback(
    async (id: string) => {
      const transfer = transfersRef.current[id];
      if (!transfer) return;
      const rank = STATUS_RANK[transfer.status];
      if (rank >= TERMINAL_RANK) return;
      cancelledRef.current.add(id);
      if (transfer.status === 'queued') {
        finishTransferLocally(
          { id: transfer.id, batchId: transfer.batchId, name: transfer.fileName, size: transfer.fileSize, mime: transfer.mime ?? '', uri: transfer.uri, path: transfer.path },
          { id: '', name: transfer.peerName, host: transfer.host ?? '', port: 0, transport: transfer.transport },
          'cancelled',
        );
        // Keep the id marked: the send worker checks it before starting native work.
        void bridge.cancelTransfer(id).catch(() => {});
        return;
      }
      try {
        await bridge.cancelTransfer(id);
      } catch {
        finishTransferLocally(
          { id: transfer.id, batchId: transfer.batchId, name: transfer.fileName, size: transfer.fileSize, mime: transfer.mime ?? '', uri: transfer.uri, path: transfer.path },
          { id: '', name: transfer.peerName, host: transfer.host ?? '', port: 0, transport: transfer.transport },
          'cancelled',
        );
        cancelledRef.current.delete(id);
      }
    },
    [bridge, finishTransferLocally],
  );

  const requestEnableBluetooth = useCallback(async () => {
    if (!capabilities.bluetooth) return;
    try {
      await bridge.requestEnableBluetooth();
    } catch (error) {
      const code = errorCode(error);
      if (code === 'PERMISSION_DENIED') {
        showSnackbar('Разрешите доступ к устройствам рядом, чтобы включить Bluetooth.', undefined, undefined, 'error');
      } else {
        showSnackbar(humanError(error, 'Не удалось включить Bluetooth.'), undefined, undefined, 'error');
      }
    }
  }, [bridge, capabilities.bluetooth, showSnackbar]);

  const probeManual = useCallback(
    async (host: string, port: number): Promise<Peer | null> => {
      if (bridgeKind === 'web') {
        showSnackbar('Подключение по IP доступно в приложении KostylShare для Android или Windows.');
        return null;
      }
      try {
        const peer = await bridge.probe(host, port);
        if (peer) {
          setManualPeers((prev) => mergePeers(prev, [peer]));
          showSnackbar(`Устройство найдено: ${peer.name}`);
        }
        return peer;
      } catch (error) {
        const code = errorCode(error);
        if (code === 'PERMISSION_DENIED' || code === 'LOCAL_NETWORK_PERMISSION') {
          const wrapped = new Error('Разрешите доступ к локальной сети в настройках приложения.');
          (wrapped as Error & { code?: string }).code = 'PERMISSION_DENIED';
          throw wrapped;
        }
        throw error;
      }
    },
    [bridge, bridgeKind, showSnackbar],
  );

  const openHotspotSettings = useCallback(async () => {
    try {
      await bridge.openHotspotSettings();
    } catch (error) {
      showSnackbar(humanError(error, 'Не удалось открыть настройки точки доступа.'), undefined, undefined, 'error');
    }
  }, [bridge, showSnackbar]);

  const openAppSettings = useCallback(async () => {
    try {
      await bridge.openAppSettings();
    } catch {
      // Not available on this platform.
    }
  }, [bridge]);

  const openEntry = useCallback(
    async (entry: HistoryEntry) => {
      if (!entry.uri && !entry.path) {
        showSnackbar('Файл больше недоступен по этому пути.');
        return;
      }
      await openReceived({ uri: entry.uri, path: entry.path, mime: entry.mime, name: entry.fileName });
    },
    [openReceived, showSnackbar],
  );

  const respondOffer = useCallback(
    async (id: string, accept: boolean) => {
      try {
        await bridge.respondOffer(id, accept);
      } catch (error) {
        showSnackbar(humanError(error, 'Не удалось ответить на входящий файл.'), undefined, undefined, 'error');
      }
    },
    [bridge, showSnackbar],
  );

  const respondAllOffers = useCallback(
    async (accept: boolean) => {
      const ids = Object.values(transfersRef.current)
        .filter((t) => t.status === 'offered')
        .map((t) => t.id);
      await Promise.all(ids.map((id) => respondOffer(id, accept)));
    },
    [respondOffer],
  );

  const revealEntry = useCallback(
    async (entry: HistoryEntry) => {
      if (!entry.path) return;
      try {
        await bridge.revealInFolder(entry.path);
      } catch {
        showSnackbar('Не удалось открыть папку с файлом.', undefined, undefined, 'error');
      }
    },
    [bridge, showSnackbar],
  );

  const openFolder = useCallback(
    async (path?: string) => {
      try {
        await bridge.openFolder(path ?? network.downloadDir);
      } catch (error) {
        showSnackbar(humanError(error, 'Не удалось открыть папку.'), undefined, undefined, 'error');
      }
    },
    [bridge, network.downloadDir, showSnackbar],
  );

  const changeFolder = useCallback(async () => {
    try {
      const path = await bridge.chooseFolder();
      if (path) {
        setNetwork((prev) => ({ ...prev, downloadDir: path }));
        showSnackbar('Папка сохранения изменена.');
      }
    } catch (error) {
      showSnackbar(humanError(error, 'Не удалось выбрать папку.'), undefined, undefined, 'error');
    }
  }, [bridge, showSnackbar]);

  const removeManualPeer = useCallback((id: string) => {
    setManualPeers((prev) => prev.filter((peer) => peer.id !== id));
  }, []);

  const clearFinishedTransfers = useCallback(() => {
    setTransfers((prev) => {
      const next: Record<string, UiTransfer> = {};
      let changed = false;
      for (const [id, transfer] of Object.entries(prev)) {
        if (STATUS_RANK[transfer.status] < TERMINAL_RANK) {
          next[id] = transfer;
        } else {
          changed = true;
          const timer = timersRef.current.get(id);
          if (timer) {
            window.clearTimeout(timer);
            timersRef.current.delete(id);
          }
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const removeHistoryEntry = useCallback((id: string) => {
    // Keep id in finishedIdsRef so Android TransferBus replay cannot resurrect a deleted row.
    finishedIdsRef.current.add(id);
    setHistory((prev) => prev.filter((entry) => entry.id !== id));
  }, []);

  const clearHistory = useCallback(() => {
    setHistory([]);
    finishedIdsRef.current.clear();
    lastEventAtRef.current = Date.now();
    saveLastEventAt(lastEventAtRef.current);
  }, []);

  const refreshAll = useCallback(async () => {
    await refreshPeers(true);
    if (btInitializedRef.current) await refreshBluetooth(false);
  }, [refreshBluetooth, refreshPeers]);

  const dismissSnackbar = useCallback(() => setSnackbar(null), []);

  const checkForUpdates = useCallback(
    async (manual = true): Promise<UpdateInfo | null> => {
      if (updateBusyRef.current) return null;
      updateBusyRef.current = true;
      setUpdateBusy(true);
      setUpdateError(null);
      try {
        const current = infoRef.current?.appVersion || APP_VERSION;
        const result = await bridge.checkUpdate(current);
        setUpdateInfo(result);
        if (manual) {
          showSnackbar(result.available ? `Доступна версия ${result.latestVersion}.` : 'Установлена последняя версия.');
        }
        return result;
      } catch (error) {
        const message = humanError(error, 'Не удалось проверить обновления.');
        setUpdateError(message);
        if (manual) showSnackbar(message, undefined, undefined, 'error');
        return null;
      } finally {
        updateBusyRef.current = false;
        setUpdateBusy(false);
      }
    },
    [bridge, showSnackbar],
  );

  const installUpdate = useCallback(async () => {
    if (!updateInfo || installBusyRef.current) return;
    installBusyRef.current = true;
    if (bridgeKind === 'android') showSnackbar('Загрузка обновления…');
    try {
      await bridge.installUpdate(updateInfo);
      if (bridgeKind === 'android') {
        showSnackbar('Установщик открыт. Подтвердите установку.');
      } else {
        showSnackbar('Открыта страница обновления.');
      }
    } catch (error) {
      const code = errorCode(error);
      if (code === 'INSTALL_PERMISSION_REQUIRED') {
        showSnackbar('Разрешите установку приложений из этого источника в настройках, затем повторите обновление.', undefined, undefined, 'error');
      } else {
        showSnackbar(humanError(error, 'Не удалось обновить приложение.'), undefined, undefined, 'error');
      }
    } finally {
      installBusyRef.current = false;
    }
  }, [bridge, bridgeKind, showSnackbar, updateInfo]);

  const openExternal = useCallback(
    async (url: string) => {
      try {
        await bridge.openExternal(url);
      } catch (error) {
        showSnackbar(humanError(error, 'Не удалось открыть ссылку.'), undefined, undefined, 'error');
      }
    },
    [bridge, showSnackbar],
  );

  // Optional auto-receive on launch (off by default).
  useEffect(() => {
    if (!ready || !info || bridgeKind === 'web' || autoReceiveDoneRef.current) return;
    autoReceiveDoneRef.current = true;
    if (!info.receiveRunning && settingsRef.current.autoReceive) {
      void startReceive();
    }
  }, [bridgeKind, info, ready, startReceive]);

  // Silent update check on launch for native builds.
  useEffect(() => {
    if (!ready || bridgeKind === 'web' || autoUpdateCheckedRef.current) return;
    autoUpdateCheckedRef.current = true;
    void checkForUpdates(false).then((result) => {
      if (result?.available) {
        showSnackbar(`Доступна версия ${result.latestVersion}`, 'Открыть', () => setScreen('help'));
      }
    });
  }, [bridgeKind, checkForUpdates, ready, showSnackbar]);

  const manualPeerIds = useMemo(() => new Set(manualPeers.map((peer) => peer.id)), [manualPeers]);

  const wifiCombined = useMemo(
    () =>
      mergePeers(wifiPeers, manualPeers).sort((a, b) => {
        const nameDiff = a.name.localeCompare(b.name, 'ru');
        return nameDiff !== 0 ? nameDiff : a.host.localeCompare(b.host, 'ru');
      }),
    [wifiPeers, manualPeers],
  );
  const allPeers = useMemo(() => {
    const map = new Map<string, Peer>();
    for (const peer of wifiCombined) map.set(peer.id, peer);
    for (const peer of btPeers) map.set(peer.id, peer);
    return [...map.values()];
  }, [btPeers, wifiCombined]);

  const activeTransfers = useMemo(
    () =>
      Object.values(transfers).sort((a, b) => {
        const aActive = STATUS_RANK[a.status] < TERMINAL_RANK ? 0 : 1;
        const bActive = STATUS_RANK[b.status] < TERMINAL_RANK ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        return a.startedAt - b.startedAt;
      }),
    [transfers],
  );

  const offeredTransfers = useMemo(
    () => Object.values(transfers).filter((t) => t.status === 'offered').sort((a, b) => a.timestamp - b.timestamp),
    [transfers],
  );

  const selectedTotalSize = useMemo(() => selectedFiles.reduce((sum, file) => sum + file.size, 0), [selectedFiles]);

  const receiveAddress = useMemo(() => {
    const ip = network.ips[0];
    if (!ip) return null;
    return `${ip}:${network.port}`;
  }, [network.ips, network.port]);

  return {
    bridgeKind,
    capabilities,
    ready,
    initError,
    info,
    settings,
    history,
    screen,
    setScreen,
    network,
    receiveRunning,
    receiveBusy,
    receiveAddress,
    discovering,
    wifiBlocked,
    wifiPeers: wifiCombined,
    manualPeerIds,
    btPeers,
    allPeers,
    btSupported,
    btEnabled,
    btScanning,
    selectedFiles,
    selectedTotalSize,
    picking,
    activeTransfers,
    offeredTransfers,
    respondOffer,
    respondAllOffers,
    snackbar,
    dismissSnackbar,
    showSnackbar,
    copyText,
    updateInfo,
    updateBusy,
    updateError,
    checkForUpdates,
    installUpdate,
    openExternal,
    updateSettings,
    setAutoAccept,
    startReceive,
    stopReceive,
    toggleReceive,
    refreshPeers,
    refreshAll,
    refreshBluetooth,
    stopBluetoothScan,
    requestEnableBluetooth,
    bondDevice,
    selectFiles,
    addMoreFiles,
    addDroppedFiles,
    removeSelected,
    clearSelected,
    sendToPeer,
    cancelTransfer,
    clearFinishedTransfers,
    probeManual,
    removeManualPeer,
    openEntry,
    revealEntry,
    openFolder,
    changeFolder,
    removeHistoryEntry,
    clearHistory,
    openHotspotSettings,
    openAppSettings,
    helperText: {
      deviceCountLabel: (count: number) => `${count} ${plural(count, 'устройство', 'устройства', 'устройств')}`,
      selectedLabel: (count: number, size: number) => `${count} ${plural(count, 'файл', 'файла', 'файлов')} · ${formatBytes(size)}`,
      transportLabel,
    },
  };
}

export type BoomShareController = ReturnType<typeof useBoomShare>;
