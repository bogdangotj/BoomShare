export type PlatformKind = 'android' | 'windows' | 'web';
export type Transport = 'wifi' | 'bluetooth';
export type DeviceKind = 'phone' | 'computer' | 'unknown';
export type ThemeMode = 'system' | 'light' | 'dark';
export type Screen = 'home' | 'history' | 'help' | 'settings';

export interface FileRef {
  id: string;
  /** Android content:// URI. */
  uri?: string;
  /** Desktop file path. */
  path?: string;
  name: string;
  size: number;
  mime: string;
}

export interface Peer {
  id: string;
  name: string;
  host: string;
  port: number;
  transport: Transport;
  address?: string;
  kind?: DeviceKind;
  paired?: boolean;
}

export type TransferStatus = 'offered' | 'queued' | 'started' | 'progress' | 'done' | 'error' | 'cancelled';

export interface TransferEvent {
  id: string;
  batchId?: string;
  direction: 'send' | 'receive';
  transport: Transport;
  status: TransferStatus;
  waiting?: boolean;
  fileName: string;
  fileSize: number;
  bytes: number;
  mime?: string;
  peerName: string;
  host?: string;
  uri?: string;
  path?: string;
  error?: string;
  timestamp: number;
}

export interface UiTransfer extends TransferEvent {
  speed: number;
  startedAt: number;
  lastSampleAt: number;
}

export interface HistoryEntry {
  id: string;
  direction: 'send' | 'receive';
  transport: Transport;
  status: TransferStatus;
  fileName: string;
  fileSize: number;
  bytes: number;
  mime?: string;
  peerName: string;
  uri?: string;
  path?: string;
  error?: string;
  timestamp: number;
}

export interface Settings {
  deviceName: string;
  themeMode: ThemeMode;
  seedColor: string;
  useDynamicColor: boolean;
  receiveOn: boolean;
  autoAccept: boolean;
  autoReceive: boolean;
}

export interface NetworkInfo {
  ips: string[];
  port: number;
  downloadDir?: string;
}

export interface InitResult {
  platform: PlatformKind;
  defaultName: string;
  dynamicSeed?: string | null;
  appVersion?: string;
  deviceId?: string;
  receiveRunning: boolean;
  autoAccept?: boolean;
  network: NetworkInfo;
}

export interface ReceiveStartResult {
  running: boolean;
  network: NetworkInfo;
  error?: string;
}

export interface BluetoothState {
  supported: boolean;
  enabled: boolean;
  scanning?: boolean;
  devices?: Peer[];
  error?: string;
}

export interface ReceiveStateEvent {
  running: boolean;
  network?: NetworkInfo;
  error?: string;
}

export interface BluetoothPeersEvent {
  devices?: Peer[];
}

export interface TransferItem extends FileRef {
  batchId: string;
}

export interface SendParams {
  batchId: string;
  peer: Peer;
  senderName: string;
  items: TransferItem[];
}

export interface OpenFileParams {
  uri?: string;
  path?: string;
  mime?: string;
  name?: string;
}

export interface Capabilities {
  wifi: boolean;
  bluetooth: boolean;
  systemColor: boolean;
  openFolder: boolean;
  chooseFolder: boolean;
  updates: boolean;
}

export interface UpdateInfo {
  available: boolean;
  currentVersion: string;
  latestVersion: string;
  url: string;
  downloadUrl?: string;
  notes?: string;
  publishedAt?: string;
}

export interface SnackbarState {
  key: number;
  text: string;
  actionLabel?: string;
  action?: () => void;
  tone?: 'default' | 'error';
}
