'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, net, shell, systemPreferences } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { createBackend, guessMime } = require('./backend.cjs');

const APP_ID = 'com.boomshare.app';
const GITHUB_OWNER = 'bogdangotj';
const GITHUB_REPO = 'BoomShare';
const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

function compareVersions(a, b) {
  const left = String(a || '').replace(/^v/i, '').split(/[.+-]/).map((part) => parseInt(part, 10) || 0);
  const right = String(b || '').replace(/^v/i, '').split(/[.+-]/).map((part) => parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] || 0) - (right[index] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

async function checkForUpdates(currentVersion) {
  const response = await net.fetch(RELEASES_API_URL, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'BoomShare' },
  });
  if (!response.ok) {
    throw new Error(response.status === 404 ? 'Релизы пока не опубликованы.' : `GitHub ответил ошибкой ${response.status}.`);
  }
  const release = await response.json();
  const latestVersion = String(release.tag_name || release.name || '').replace(/^v/i, '');
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const asset = assets.find((item) => typeof item.name === 'string' && item.name.toLowerCase().endsWith('.exe')) || null;
  return {
    available: Boolean(latestVersion) && compareVersions(latestVersion, currentVersion) > 0,
    currentVersion,
    latestVersion: latestVersion || currentVersion,
    url: release.html_url || `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`,
    downloadUrl: asset && asset.browser_download_url ? asset.browser_download_url : undefined,
    notes: typeof release.body === 'string' ? release.body : '',
    publishedAt: release.published_at || undefined,
  };
}

let mainWindow = null;
let backend = null;

function getAccentSeed() {
  try {
    const raw = String(systemPreferences.getAccentColor() || '').replace('#', '');
    if (/^[0-9a-fA-F]{6}/.test(raw)) return `#${raw.slice(0, 6)}`;
  } catch {
    // Not supported on this system.
  }
  return null;
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 850,
    minWidth: 430,
    minHeight: 640,
    show: false,
    title: 'BoomShare',
    backgroundColor: '#fbf8fd',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow ? mainWindow.webContents.getURL() : '';
    if (url !== current) event.preventDefault();
  });

  const indexFile = path.join(__dirname, '..', 'dist', 'index.html');
  mainWindow.loadFile(indexFile).catch((error) => {
    dialog.showErrorBox('BoomShare', `Не удалось открыть интерфейс приложения.\n${error.message}`);
  });
}

function registerIpc() {
  ipcMain.handle('boom:init', () => {
    const result = backend.init();
    return { ...result, dynamicSeed: getAccentSeed(), appVersion: app.getVersion() };
  });

  ipcMain.handle('boom:choose-files', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Выберите файлы для отправки',
      buttonLabel: 'Выбрать',
      properties: ['openFile', 'multiSelections'],
    });
    if (result.canceled || !result.filePaths.length) return { files: [] };
    const files = [];
    for (const filePath of result.filePaths) {
      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) continue;
        const name = path.basename(filePath);
        files.push({
          id: crypto.randomUUID(),
          path: filePath,
          name,
          size: stat.size,
          mime: guessMime(name),
        });
      } catch {
        // Skip files that disappeared while the dialog was open.
      }
    }
    return { files };
  });

  ipcMain.handle('boom:start-receive', async (_event, options) => {
    return backend.startReceive(options && options.name);
  });

  ipcMain.handle('boom:stop-receive', async () => {
    await backend.stopReceive();
  });

  ipcMain.handle('boom:get-network-info', (_event, options) => {
    const info = backend.getNetworkInfo();
    if (options && typeof options.name === 'string' && options.name.trim()) backend.setDeviceName(options.name);
    return info;
  });

  ipcMain.handle('boom:set-device-name', (_event, options) => {
    if (options && typeof options.name === 'string') backend.setDeviceName(options.name);
  });

  ipcMain.handle('boom:discover', async (_event, options) => {
    const timeout = options && Number(options.timeoutMs);
    const peers = await backend.discover(timeout);
    return { peers };
  });

  ipcMain.handle('boom:probe', async (_event, options) => {
    const peer = await backend.probe(options && options.host, options && options.port);
    return { peer };
  });

  ipcMain.handle('boom:send-files', async (_event, options) => {
    await backend.sendFiles(options);
  });

  ipcMain.handle('boom:cancel-transfer', (_event, options) => {
    if (options && options.id) backend.cancelTransfer(options.id);
  });

  ipcMain.handle('boom:get-events-since', () => ({ events: [] }));

  const bluetoothUnsupported = () => ({ supported: false, enabled: false, scanning: false, devices: [] });
  ipcMain.handle('boom:get-bluetooth-state', bluetoothUnsupported);
  ipcMain.handle('boom:start-bluetooth-scan', bluetoothUnsupported);
  ipcMain.handle('boom:stop-bluetooth-scan', () => {});
  ipcMain.handle('boom:bond-device', () => {});
  ipcMain.handle('boom:request-enable-bluetooth', () => {});
  ipcMain.handle('boom:open-hotspot-settings', () => {});
  ipcMain.handle('boom:open-app-settings', () => {});

  ipcMain.handle('boom:check-update', async (_event, options) => {
    const currentVersion = options && typeof options.currentVersion === 'string' ? options.currentVersion : app.getVersion();
    try {
      return await checkForUpdates(currentVersion);
    } catch (error) {
      const message = error && error.name === 'TimeoutError' ? 'Нет связи с GitHub. Проверьте интернет.' : error && error.message ? error.message : 'Не удалось проверить обновления.';
      throw new Error(message);
    }
  });

  ipcMain.handle('boom:open-external', async (_event, options) => {
    const url = options && typeof options.url === 'string' ? options.url : '';
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('Некорректная ссылка.');
    }
    if (parsed.protocol !== 'https:' || !['github.com', 'objects.githubusercontent.com', 'api.github.com'].includes(parsed.hostname)) {
      throw new Error('Ссылка не разрешена.');
    }
    await shell.openExternal(url);
  });

  ipcMain.handle('boom:open-file', async (_event, options) => {
    if (!options || typeof options.path !== 'string' || !options.path) return;
    const error = await shell.openPath(options.path);
    if (error) throw new Error(error);
  });

  ipcMain.handle('boom:open-folder', async (_event, options) => {
    let target = options && typeof options.path === 'string' && options.path ? options.path : backend.getDownloadDir();
    if (!target) target = backend.getDownloadDir();
    try {
      fs.mkdirSync(target, { recursive: true });
    } catch {
      // openPath below reports the error.
    }
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
  });

  ipcMain.handle('boom:reveal-in-folder', (_event, options) => {
    if (options && typeof options.path === 'string' && options.path) shell.showItemInFolder(options.path);
  });

  ipcMain.handle('boom:choose-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Папка для принятых файлов',
      buttonLabel: 'Выбрать папку',
      defaultPath: backend.getDownloadDir(),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths.length) return { path: null };
    try {
      const chosen = await backend.setDownloadDir(result.filePaths[0]);
      return { path: chosen };
    } catch (error) {
      throw new Error(error.message || 'Не удалось выбрать папку.');
    }
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID);
    Menu.setApplicationMenu(null);

    backend = createBackend({
      configDir: app.getPath('userData'),
      downloadsRoot: app.getPath('downloads'),
      version: app.getVersion(),
      onEvent: (event) => sendToRenderer('boom:transfer-event', event),
      onReceiveState: (state) => sendToRenderer('boom:receive-state', state),
    });

    registerIpc();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  let cleanedUp = false;
  app.on('before-quit', (event) => {
    if (cleanedUp || !backend) return;
    event.preventDefault();
    cleanedUp = true;
    backend
      .shutdown()
      .catch(() => {})
      .finally(() => {
        app.quit();
      });
  });
}
