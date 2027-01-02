'use strict';

const { app, BrowserWindow, Menu, Notification, dialog, ipcMain, nativeTheme, net, session, shell, systemPreferences } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { createBackend, compareVersions, guessMime } = require('./backend.cjs');

const APP_ID = 'com.boomshare.app';
const GITHUB_OWNER = 'bogdangotj';
const GITHUB_REPO = 'BoomShare';
const RELEASES_LATEST_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const DANGEROUS_EXTENSIONS = new Set([
  '.exe', '.msi', '.msix', '.appx', '.bat', '.cmd', '.com', '.scr',
  '.ps1', '.psm1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh',
  '.hta', '.lnk', '.reg', '.pif', '.dll', '.sys', '.jar',
  '.cpl', '.msc', '.scf', '.url', '.application', '.diagcab',
]);

function formatBytesShort(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : value < 100 ? 1 : 0;
  return `${value.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${units[unit]}`;
}

function statFilePaths(filePaths) {
  const files = [];
  const seen = new Set();
  for (const filePath of filePaths) {
    if (typeof filePath !== 'string' || !filePath) continue;
    const resolved = path.resolve(filePath);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    try {
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) continue;
      const name = path.basename(resolved);
      files.push({
        id: crypto.randomUUID(),
        path: resolved,
        name,
        size: stat.size,
        mime: guessMime(name),
      });
    } catch {
      // Skip files that disappeared or cannot be read.
    }
  }
  return files;
}

function parseReleaseTagFromText(text) {
  const match = String(text || '').match(/\/releases\/tag\/(v?\d[^"?#\s/]*)/);
  return match ? decodeURIComponent(match[1]) : null;
}

async function checkForUpdates(currentVersion) {
  // Uses the public redirect instead of the REST API: the API has a strict per-IP rate limit.
  const signal = AbortSignal.timeout(12000);
  let tag = null;
  let finalUrl = '';

  const redirectResponse = await net.fetch(RELEASES_LATEST_URL, {
    redirect: 'manual',
    headers: { 'User-Agent': 'KostylShare' },
    signal,
  });
  const location = redirectResponse.headers.get('location') || '';
  redirectResponse.body?.cancel?.().catch(() => {});
  if (location) {
    tag = parseReleaseTagFromText(location);
    if (tag) finalUrl = location.startsWith('http') ? location : `https://github.com${location}`;
  }

  if (!tag) {
    const response = await net.fetch(RELEASES_LATEST_URL, { headers: { 'User-Agent': 'KostylShare' }, signal });
    finalUrl = response.url || '';
    if (!response.ok) {
      throw new Error(response.status === 404 ? 'Релизы пока не опубликованы.' : `GitHub ответил ошибкой ${response.status}.`);
    }
    tag = parseReleaseTagFromText(finalUrl);
    if (!tag) {
      // Electron's net.fetch can hide the redirected URL, so also parse the page HTML.
      const html = await response.text();
      tag = parseReleaseTagFromText(html);
    }
  }

  if (!tag) throw new Error('Релизы пока не опубликованы.');
  const latestVersion = tag.replace(/^v/i, '');
  return {
    available: Boolean(latestVersion) && compareVersions(latestVersion, currentVersion) > 0,
    currentVersion,
    latestVersion: latestVersion || currentVersion,
    url: finalUrl || `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/tag/${encodeURIComponent(tag)}`,
    downloadUrl: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/${encodeURIComponent(tag)}/KostylShare-${encodeURIComponent(latestVersion)}-portable.exe`,
    notes: '',
    publishedAt: undefined,
  };
}

let mainWindow = null;
let backend = null;
let activeOfferNote = null;
let pendingOfferNoteCount = 0;

function clearOfferNotification() {
  pendingOfferNoteCount = 0;
  if (activeOfferNote) {
    try {
      activeOfferNote.close();
    } catch {
      // Ignore.
    }
    activeOfferNote = null;
  }
}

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
    title: 'KostylShare',
    icon: path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141218' : '#fbf8fd',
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

  mainWindow.on('focus', clearOfferNotification);

  mainWindow.on('closed', () => {
    clearOfferNotification();
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow ? mainWindow.webContents.getURL() : '';
    if (url !== current) event.preventDefault();
  });

  const indexFile = path.join(__dirname, '..', 'dist', 'index.html');
  mainWindow.loadFile(indexFile).catch((error) => {
    dialog.showErrorBox('KostylShare', `Не удалось открыть интерфейс приложения.\n${error.message}`);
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
    return { files: statFilePaths(result.filePaths) };
  });

  ipcMain.handle('boom:resolve-paths', (_event, options) => {
    const paths = options && Array.isArray(options.paths) ? options.paths : [];
    return { files: statFilePaths(paths) };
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

  ipcMain.handle('boom:set-auto-accept', (_event, options) => {
    return { autoAccept: backend.setAutoAccept(Boolean(options && options.enabled)) };
  });

  ipcMain.handle('boom:respond-offer', (_event, options) => {
    const id = options && typeof options.id === 'string' ? options.id : '';
    const accept = Boolean(options && options.accept);
    return { ok: backend.respondOffer(id, accept) };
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
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      !['github.com', 'objects.githubusercontent.com', 'api.github.com'].includes(parsed.hostname)
    ) {
      throw new Error('Ссылка не разрешена.');
    }
    await shell.openExternal(parsed.toString());
  });

  ipcMain.handle('boom:open-file', async (_event, options) => {
    if (!options || typeof options.path !== 'string' || !options.path) return;
    const target = path.resolve(options.path);
    let stat;
    try {
      stat = fs.statSync(target);
    } catch {
      throw new Error('Файл не найден или был перемещён.');
    }
    if (!stat.isFile()) throw new Error('Указанный путь не является файлом.');
    const ext = path.extname(target).toLowerCase();
    if (DANGEROUS_EXTENSIONS.has(ext)) {
      if (!mainWindow || mainWindow.isDestroyed()) {
        throw new Error('Нельзя открыть исполняемый файл без подтверждения.');
      }
      const choice = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: 'KostylShare — запуск файла',
        message: `Открыть исполняемый файл «${path.basename(target)}»?`,
        detail: 'Запускайте только файлы от устройств, которым вы доверяете.',
        buttons: ['Показать в папке', 'Открыть всё равно', 'Отмена'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      });
      if (choice.response === 0) {
        shell.showItemInFolder(target);
        return;
      }
      if (choice.response !== 1) return;
    }
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
  });

  ipcMain.handle('boom:open-folder', async (_event, options) => {
    const raw = options && typeof options.path === 'string' && options.path ? options.path : backend.getDownloadDir();
    const target = path.resolve(raw || backend.getDownloadDir());
    if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) {
      throw new Error('Указанный путь не является папкой.');
    }
    try {
      fs.mkdirSync(target, { recursive: true });
    } catch {
      // openPath below reports the error.
    }
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
  });

  ipcMain.handle('boom:reveal-in-folder', (_event, options) => {
    if (!options || typeof options.path !== 'string' || !options.path) return;
    const target = path.resolve(options.path);
    if (!fs.existsSync(target)) throw new Error('Файл не найден или был перемещён.');
    shell.showItemInFolder(target);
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
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);

    backend = createBackend({
      configDir: app.getPath('userData'),
      downloadsRoot: app.getPath('downloads'),
      version: app.getVersion(),
      onEvent: (event) => sendToRenderer('boom:transfer-event', event),
      onReceiveState: (state) => sendToRenderer('boom:receive-state', state),
      onOffer: (offer) => {
        if (!Notification.isSupported()) return;
        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused() && !mainWindow.isMinimized()) return;
        try {
          pendingOfferNoteCount += 1;
          if (activeOfferNote) {
            try {
              activeOfferNote.close();
            } catch {
              // Ignore.
            }
          }
          const isBatch = pendingOfferNoteCount > 1;
          const note = new Notification({
            title: isBatch ? `Входящие файлы (${pendingOfferNoteCount})` : `Входящий файл от ${offer.peerName}`,
            body: isBatch ? `Последний: ${offer.fileName} от ${offer.peerName}` : `${offer.fileName} · ${formatBytesShort(offer.fileSize)}`,
          });
          note.on('click', () => {
            clearOfferNotification();
            if (mainWindow && !mainWindow.isDestroyed()) {
              if (mainWindow.isMinimized()) mainWindow.restore();
              mainWindow.show();
              mainWindow.focus();
            }
          });
          activeOfferNote = note;
          note.show();
        } catch {
          // OS notifications are optional.
        }
      },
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
