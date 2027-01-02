import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type {
  BluetoothPeersEvent,
  BluetoothState,
  Capabilities,
  FileRef,
  InitResult,
  NetworkInfo,
  OpenFileParams,
  Peer,
  ReceiveStartResult,
  ReceiveStateEvent,
  SendParams,
  TransferEvent,
  UpdateInfo,
} from '../types';
import { buildUpdateInfo, checkGithubUpdate, releaseAssetUrl } from './updates';

interface AndroidPlugin {
  init(): Promise<InitResult>;
  chooseFiles(): Promise<{ files: FileRef[] }>;
  getSharedFiles(): Promise<{ files: FileRef[] }>;
  startReceive(options: { name: string }): Promise<ReceiveStartResult>;
  stopReceive(): Promise<void>;
  getNetworkInfo(options?: { name?: string }): Promise<NetworkInfo>;
  setDeviceName(options: { name: string }): Promise<void>;
  setAutoAccept(options: { enabled: boolean }): Promise<{ autoAccept: boolean }>;
  discover(options: { name: string }): Promise<{ peers: Peer[] }>;
  probe(options: { host: string; port: number }): Promise<{ peer: Peer | null }>;
  sendFiles(options: SendParams): Promise<void>;
  cancelTransfer(options: { id: string }): Promise<void>;
  getEventsSince(options: { since: number }): Promise<{ events: TransferEvent[] }>;
  getBluetoothState(): Promise<BluetoothState>;
  startBluetoothScan(): Promise<BluetoothState>;
  stopBluetoothScan(): Promise<void>;
  bondDevice(options: { address: string }): Promise<void>;
  requestEnableBluetooth(): Promise<void>;
  openBluetoothSettings(): Promise<void>;
  openHotspotSettings(): Promise<void>;
  openAppSettings(): Promise<void>;
  openUrl(options: { url: string }): Promise<void>;
  downloadUpdate(options: { url: string; fileName: string }): Promise<{ id: number }>;
  installUpdate(options: { url: string; fileName: string }): Promise<void>;
  getLatestRelease(): Promise<{ tag: string; version: string; url: string }>;
  openFile(options: OpenFileParams): Promise<void>;
  respondOffer(options: { id: string; accept: boolean }): Promise<{ ok: boolean }>;
  openFolder(options?: { path?: string }): Promise<void>;
  chooseFolder(): Promise<{ path: string | null }>;
  addListener(eventName: string, listenerFunc: (data: never) => void): Promise<PluginListenerHandle>;
}

interface DesktopBridgeApi {
  init(): Promise<InitResult>;
  chooseFiles(): Promise<{ files: FileRef[] }>;
  resolvePaths(options: { paths: string[] }): Promise<{ files: FileRef[] }>;
  getPathForFile(file: File): string;
  startReceive(options: { name: string }): Promise<ReceiveStartResult>;
  stopReceive(): Promise<void>;
  getNetworkInfo(options?: { name?: string }): Promise<NetworkInfo>;
  setDeviceName(options: { name: string }): Promise<void>;
  setAutoAccept(options: { enabled: boolean }): Promise<{ autoAccept: boolean }>;
  respondOffer(options: { id: string; accept: boolean }): Promise<{ ok: boolean }>;
  discover(options: { name: string }): Promise<{ peers: Peer[] }>;
  probe(options: { host: string; port: number }): Promise<{ peer: Peer | null }>;
  sendFiles(options: SendParams): Promise<void>;
  cancelTransfer(options: { id: string }): Promise<void>;
  getEventsSince(options: { since: number }): Promise<{ events: TransferEvent[] }>;
  getBluetoothState(): Promise<BluetoothState>;
  startBluetoothScan(): Promise<BluetoothState>;
  stopBluetoothScan(): Promise<void>;
  bondDevice(options: { address: string }): Promise<void>;
  requestEnableBluetooth(): Promise<void>;
  openBluetoothSettings(): Promise<void>;
  openHotspotSettings(): Promise<void>;
  openAppSettings(): Promise<void>;
  openFile(options: OpenFileParams): Promise<void>;
  openFolder(options?: { path?: string }): Promise<void>;
  revealInFolder(options: { path: string }): Promise<void>;
  chooseFolder(): Promise<{ path: string | null }>;
  checkUpdate(options: { currentVersion: string }): Promise<UpdateInfo>;
  openExternal(options: { url: string }): Promise<void>;
  onTransferEvent(listener: (event: TransferEvent) => void): () => void;
  onReceiveState(listener: (event: ReceiveStateEvent) => void): () => void;
  onBluetoothPeers(listener: (event: BluetoothPeersEvent) => void): () => void;
  onBluetoothState(listener: (event: BluetoothState) => void): () => void;
}

declare global {
  interface Window {
    boomDesktop?: DesktopBridgeApi;
  }
}

type Unsubscribe = () => void;

export interface BoomBridge {
  init(): Promise<InitResult>;
  chooseFiles(): Promise<FileRef[]>;
  getSharedFiles(): Promise<FileRef[]>;
  resolvePaths(paths: string[]): Promise<FileRef[]>;
  getPathForFile(file: File): string;
  startReceive(name: string): Promise<ReceiveStartResult>;
  stopReceive(): Promise<void>;
  getNetworkInfo(name?: string): Promise<NetworkInfo>;
  setDeviceName(name: string): Promise<void>;
  setAutoAccept(enabled: boolean): Promise<boolean>;
  discover(name: string): Promise<Peer[]>;
  probe(host: string, port: number): Promise<Peer | null>;
  sendFiles(params: SendParams): Promise<void>;
  cancelTransfer(id: string): Promise<void>;
  getEventsSince(since: number): Promise<TransferEvent[]>;
  getBluetoothState(): Promise<BluetoothState>;
  startBluetoothScan(): Promise<BluetoothState>;
  stopBluetoothScan(): Promise<void>;
  bondDevice(address: string): Promise<void>;
  requestEnableBluetooth(): Promise<void>;
  openHotspotSettings(): Promise<void>;
  openAppSettings(): Promise<void>;
  openFile(params: OpenFileParams): Promise<void>;
  respondOffer(id: string, accept: boolean): Promise<void>;
  openFolder(path?: string): Promise<void>;
  revealInFolder(path: string): Promise<void>;
  chooseFolder(): Promise<string | null>;
  checkUpdate(currentVersion: string): Promise<UpdateInfo>;
  installUpdate(info: UpdateInfo): Promise<void>;
  openExternal(url: string): Promise<void>;
  onTransferEvent(listener: (event: TransferEvent) => void): Unsubscribe;
  onReceiveState(listener: (event: ReceiveStateEvent) => void): Unsubscribe;
  onBluetoothPeers(listener: (event: BluetoothPeersEvent) => void): Unsubscribe;
  onBluetoothState(listener: (event: BluetoothState) => void): Unsubscribe;
  onSharedFiles(listener: () => void): Unsubscribe;
}

const EMPTY_NETWORK: NetworkInfo = { ips: [], port: 47821 };
const NO_BLUETOOTH: BluetoothState = { supported: false, enabled: false, scanning: false, devices: [] };

export const WEB_CAPABILITIES: Capabilities = {
  wifi: false,
  bluetooth: false,
  systemColor: false,
  openFolder: false,
  chooseFolder: false,
  updates: false,
};

export const ANDROID_CAPABILITIES: Capabilities = {
  wifi: true,
  bluetooth: true,
  systemColor: true,
  openFolder: false,
  chooseFolder: false,
  updates: true,
};

export const DESKTOP_CAPABILITIES: Capabilities = {
  wifi: true,
  bluetooth: false,
  systemColor: true,
  openFolder: true,
  chooseFolder: true,
  updates: true,
};

function unsupported(): never {
  const error = new Error('Обмен файлами работает в приложении KostylShare для Android или Windows.');
  (error as Error & { code?: string }).code = 'UNSUPPORTED';
  throw error;
}

function createWebBridge(): BoomBridge {
  return {
    async init() {
      return {
        platform: 'web',
        defaultName: 'Браузер',
        dynamicSeed: null,
        receiveRunning: false,
        network: EMPTY_NETWORK,
      };
    },
    async chooseFiles() {
      unsupported();
    },
    async getSharedFiles() {
      return [];
    },
    async resolvePaths() {
      return [];
    },
    getPathForFile() {
      return '';
    },
    async startReceive() {
      unsupported();
    },
    async stopReceive() {},
    async getNetworkInfo() {
      return EMPTY_NETWORK;
    },
    async setDeviceName() {},
    async setAutoAccept(enabled) {
      return enabled;
    },
    async discover() {
      return [];
    },
    async probe() {
      return null;
    },
    async sendFiles() {
      unsupported();
    },
    async cancelTransfer() {},
    async getEventsSince() {
      return [];
    },
    async getBluetoothState() {
      return NO_BLUETOOTH;
    },
    async startBluetoothScan() {
      return NO_BLUETOOTH;
    },
    async stopBluetoothScan() {},
    async bondDevice() {
      unsupported();
    },
    async requestEnableBluetooth() {
      unsupported();
    },
    async openHotspotSettings() {
      unsupported();
    },
    async openAppSettings() {},
    async openFile() {
      unsupported();
    },
    async respondOffer() {},
    async openFolder() {
      unsupported();
    },
    async revealInFolder() {},
    async chooseFolder() {
      return null;
    },
    async checkUpdate(currentVersion) {
      return checkGithubUpdate(currentVersion, '.exe');
    },
    async installUpdate(info) {
      window.open(info.url, '_blank', 'noopener');
    },
    async openExternal(url) {
      window.open(url, '_blank', 'noopener');
    },
    onTransferEvent() {
      return () => {};
    },
    onReceiveState() {
      return () => {};
    },
    onBluetoothPeers() {
      return () => {};
    },
    onBluetoothState() {
      return () => {};
    },
    onSharedFiles() {
      return () => {};
    },
  };
}

function createAndroidBridge(plugin: AndroidPlugin): BoomBridge {
  const listen = <T,>(eventName: string, listener: (event: T) => void): Unsubscribe => {
    let disposed = false;
    let handle: PluginListenerHandle | null = null;
    plugin
      .addListener(eventName, listener as (data: never) => void)
      .then((registered) => {
        if (disposed) {
          void registered.remove();
        } else {
          handle = registered;
        }
      })
      .catch(() => {});
    return () => {
      disposed = true;
      if (handle) void handle.remove();
    };
  };

  return {
    init: () => plugin.init(),
    async chooseFiles() {
      const result = await plugin.chooseFiles();
      return result.files ?? [];
    },
    async getSharedFiles() {
      const result = await plugin.getSharedFiles();
      return result.files ?? [];
    },
    async resolvePaths() {
      return [];
    },
    getPathForFile() {
      return '';
    },
    startReceive: (name) => plugin.startReceive({ name }),
    stopReceive: () => plugin.stopReceive(),
    getNetworkInfo: (name) => plugin.getNetworkInfo(name ? { name } : {}),
    setDeviceName: (name) => plugin.setDeviceName({ name }),
    async setAutoAccept(enabled) {
      const result = await plugin.setAutoAccept({ enabled });
      return Boolean(result.autoAccept);
    },
    async discover(name) {
      const result = await plugin.discover({ name });
      return result.peers ?? [];
    },
    async probe(host, port) {
      const result = await plugin.probe({ host, port });
      return result.peer ?? null;
    },
    sendFiles: (params) => plugin.sendFiles(params),
    cancelTransfer: (id) => plugin.cancelTransfer({ id }),
    async getEventsSince(since) {
      const result = await plugin.getEventsSince({ since });
      return result.events ?? [];
    },
    getBluetoothState: () => plugin.getBluetoothState(),
    startBluetoothScan: () => plugin.startBluetoothScan(),
    stopBluetoothScan: () => plugin.stopBluetoothScan(),
    bondDevice: (address) => plugin.bondDevice({ address }),
    requestEnableBluetooth: () => plugin.requestEnableBluetooth(),
    openHotspotSettings: () => plugin.openHotspotSettings(),
    openAppSettings: () => plugin.openAppSettings(),
    openFile: (params) => plugin.openFile(params),
    async respondOffer(id, accept) {
      await plugin.respondOffer({ id, accept });
    },
    openFolder: (path) => plugin.openFolder(path ? { path } : {}),
    async revealInFolder() {
      // Android opens files through content URIs; there is no portable "show in folder" intent.
    },
    async chooseFolder() {
      const result = await plugin.chooseFolder();
      return result.path ?? null;
    },
    async checkUpdate(currentVersion) {
      try {
        const latest = await plugin.getLatestRelease();
        return buildUpdateInfo(
          currentVersion,
          latest.version,
          latest.url,
          releaseAssetUrl(latest.tag, `KostylShare-${latest.version}-release.apk`),
        );
      } catch {
        // Fall back to the REST API if the redirect check is unavailable.
        return checkGithubUpdate(currentVersion, '.apk');
      }
    },
    async installUpdate(info) {
      if (info.downloadUrl) {
        await plugin.installUpdate({ url: info.downloadUrl, fileName: `KostylShare-${info.latestVersion}.apk` });
      } else {
        await plugin.openUrl({ url: info.url });
      }
    },
    openExternal: (url) => plugin.openUrl({ url }),
    onTransferEvent: (listener) => listen('transferEvent', listener),
    onReceiveState: (listener) => listen('receiveState', listener),
    onBluetoothPeers: (listener) => listen('bluetoothPeers', listener),
    onBluetoothState: (listener) => listen('bluetoothState', listener),
    onSharedFiles: (listener) => listen('sharedFiles', listener),
  };
}

function createDesktopBridge(api: DesktopBridgeApi): BoomBridge {
  return {
    init: () => api.init(),
    async chooseFiles() {
      const result = await api.chooseFiles();
      return result.files ?? [];
    },
    async getSharedFiles() {
      return [];
    },
    async resolvePaths(paths) {
      const result = await api.resolvePaths({ paths });
      return result.files ?? [];
    },
    getPathForFile: (file) => api.getPathForFile(file),
    startReceive: (name) => api.startReceive({ name }),
    stopReceive: () => api.stopReceive(),
    getNetworkInfo: (name) => api.getNetworkInfo(name ? { name } : {}),
    setDeviceName: (name) => api.setDeviceName({ name }),
    async setAutoAccept(enabled) {
      const result = await api.setAutoAccept({ enabled });
      return Boolean(result.autoAccept);
    },
    async discover(name) {
      const result = await api.discover({ name });
      return result.peers ?? [];
    },
    async probe(host, port) {
      const result = await api.probe({ host, port });
      return result.peer ?? null;
    },
    sendFiles: (params) => api.sendFiles(params),
    cancelTransfer: (id) => api.cancelTransfer({ id }),
    async getEventsSince(since) {
      const result = await api.getEventsSince({ since });
      return result.events ?? [];
    },
    getBluetoothState: () => api.getBluetoothState(),
    startBluetoothScan: () => api.startBluetoothScan(),
    stopBluetoothScan: () => api.stopBluetoothScan(),
    bondDevice: (address) => api.bondDevice({ address }),
    requestEnableBluetooth: () => api.requestEnableBluetooth(),
    openHotspotSettings: () => api.openHotspotSettings(),
    openAppSettings: () => api.openAppSettings(),
    openFile: (params) => api.openFile(params),
    async respondOffer(id, accept) {
      await api.respondOffer({ id, accept });
    },
    openFolder: (path) => api.openFolder(path ? { path } : {}),
    revealInFolder: (path) => api.revealInFolder({ path }),
    async chooseFolder() {
      const result = await api.chooseFolder();
      return result.path ?? null;
    },
    checkUpdate: (currentVersion) => api.checkUpdate({ currentVersion }),
    installUpdate: (info) => api.openExternal({ url: info.url }),
    openExternal: (url) => api.openExternal({ url }),
    onTransferEvent: (listener) => api.onTransferEvent(listener),
    onReceiveState: (listener) => api.onReceiveState(listener),
    onBluetoothPeers: (listener) => api.onBluetoothPeers(listener),
    onBluetoothState: (listener) => api.onBluetoothState(listener),
    onSharedFiles: () => () => {},
  };
}

export type BridgeKind = 'android' | 'windows' | 'web';

export function detectBridgeKind(): BridgeKind {
  if (typeof window !== 'undefined' && window.boomDesktop) return 'windows';
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') return 'android';
  return 'web';
}

let cached: BoomBridge | null = null;

export function getBridge(): BoomBridge {
  if (cached) return cached;
  const kind = detectBridgeKind();
  if (kind === 'windows' && window.boomDesktop) {
    cached = createDesktopBridge(window.boomDesktop);
  } else if (kind === 'android') {
    cached = createAndroidBridge(registerPlugin<AndroidPlugin>('BoomShare'));
  } else {
    cached = createWebBridge();
  }
  return cached;
}

export function getCapabilities(kind: BridgeKind): Capabilities {
  if (kind === 'android') return ANDROID_CAPABILITIES;
  if (kind === 'windows') return DESKTOP_CAPABILITIES;
  return WEB_CAPABILITIES;
}
