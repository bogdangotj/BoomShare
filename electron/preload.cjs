'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function invoke(channel, payload) {
  return ipcRenderer.invoke(channel, payload);
}

function subscribe(channel, listener) {
  const wrapped = (_event, payload) => {
    if (typeof listener === 'function') listener(payload);
  };
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

contextBridge.exposeInMainWorld('boomDesktop', {
  init: () => invoke('boom:init'),
  chooseFiles: () => invoke('boom:choose-files'),
  resolvePaths: (options) => invoke('boom:resolve-paths', options),
  getPathForFile: (file) => {
    try {
      return webUtils && typeof webUtils.getPathForFile === 'function' ? webUtils.getPathForFile(file) : '';
    } catch {
      return '';
    }
  },
  startReceive: (options) => invoke('boom:start-receive', options),
  stopReceive: () => invoke('boom:stop-receive'),
  getNetworkInfo: (options) => invoke('boom:get-network-info', options),
  setDeviceName: (options) => invoke('boom:set-device-name', options),
  setAutoAccept: (options) => invoke('boom:set-auto-accept', options),
  respondOffer: (options) => invoke('boom:respond-offer', options),
  discover: (options) => invoke('boom:discover', options),
  probe: (options) => invoke('boom:probe', options),
  sendFiles: (options) => invoke('boom:send-files', options),
  cancelTransfer: (options) => invoke('boom:cancel-transfer', options),
  getEventsSince: (options) => invoke('boom:get-events-since', options),
  getBluetoothState: () => invoke('boom:get-bluetooth-state'),
  startBluetoothScan: () => invoke('boom:start-bluetooth-scan'),
  stopBluetoothScan: () => invoke('boom:stop-bluetooth-scan'),
  bondDevice: () => invoke('boom:bond-device'),
  requestEnableBluetooth: () => invoke('boom:request-enable-bluetooth'),
  openHotspotSettings: () => invoke('boom:open-hotspot-settings'),
  openAppSettings: () => invoke('boom:open-app-settings'),
  openFile: (options) => invoke('boom:open-file', options),
  openFolder: (options) => invoke('boom:open-folder', options),
  revealInFolder: (options) => invoke('boom:reveal-in-folder', options),
  chooseFolder: () => invoke('boom:choose-folder'),
  checkUpdate: (options) => invoke('boom:check-update', options),
  openExternal: (options) => invoke('boom:open-external', options),
  onTransferEvent: (listener) => subscribe('boom:transfer-event', listener),
  onReceiveState: (listener) => subscribe('boom:receive-state', listener),
  onBluetoothPeers: (listener) => subscribe('boom:bluetooth-peers', listener),
  onBluetoothState: (listener) => subscribe('boom:bluetooth-state', listener),
});
