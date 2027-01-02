'use strict';

/**
 * KostylShare desktop backend.
 * Implements the LAN protocol (HTTP upload + UDP broadcast discovery) shared with the Android app.
 * Only Node.js built-ins are used, so this file can also be required by test scripts outside Electron.
 */

const http = require('node:http');
const dgram = require('node:dgram');
const os = require('node:os');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const DISCOVERY_PORT = 47820;
const HTTP_PORT_START = 47821;
const HTTP_PORT_TRIES = 10;
const DISCOVER_REQUEST = 'BOOMSHARE_DISCOVER_V1';
const DISCOVER_REPLY_PREFIX = 'BOOMSHARE_HERE_V1 ';

const OFFER_TIMEOUT_MS = 120000;
const DISCOVER_SECOND_BURST_MS = 450;

const MIME_BY_EXT = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  heic: 'image/heic',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  webm: 'video/webm',
  '3gp': 'video/3gpp',
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  pdf: 'application/pdf',
  zip: 'application/zip',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  apk: 'application/vnd.android.package-archive',
  exe: 'application/vnd.microsoft.portable-executable',
  msi: 'application/x-msi',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  xml: 'application/xml',
  csv: 'text/csv',
  rtf: 'application/rtf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function guessMime(name) {
  const safe = String(name || '');
  const ext = safe.includes('.') ? safe.split('.').pop().toLowerCase() : '';
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function sanitizeHeaderValue(value) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeHost(host) {
  const clean = sanitizeHeaderValue(host);
  if (clean.startsWith('[') && clean.endsWith(']')) return clean.slice(1, -1);
  return clean;
}

function cleanDisplayIp(ip) {
  const value = String(ip || '');
  return value.startsWith('::ffff:') ? value.slice(7) : value;
}

function sanitizeTransferId(value) {
  const raw = String(value || '').trim();
  if (raw && raw.length <= 128 && /^[A-Za-z0-9._:-]+$/.test(raw)) return raw;
  return crypto.randomUUID();
}

function parseSemver(version) {
  const clean = String(version || '').trim().replace(/^v/i, '').split('+')[0];
  const dashIndex = clean.indexOf('-');
  const coreRaw = dashIndex >= 0 ? clean.slice(0, dashIndex) : clean;
  const prereleaseRaw = dashIndex >= 0 ? clean.slice(dashIndex + 1) : '';
  const core = coreRaw.split('.').map((part) => {
    const n = parseInt(part, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  const prerelease = prereleaseRaw ? prereleaseRaw.split('.').filter(Boolean) : [];
  return { core, prerelease };
}

function compareVersions(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  const coreLen = Math.max(left.core.length, right.core.length);
  for (let i = 0; i < coreLen; i += 1) {
    const diff = (left.core[i] || 0) - (right.core[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  const lp = left.prerelease;
  const rp = right.prerelease;
  if (lp.length === 0 && rp.length === 0) return 0;
  if (lp.length === 0) return 1;
  if (rp.length === 0) return -1;
  const preLen = Math.max(lp.length, rp.length);
  for (let i = 0; i < preLen; i += 1) {
    if (i >= lp.length) return -1;
    if (i >= rp.length) return 1;
    const la = lp[i];
    const ra = rp[i];
    const lNum = /^\d+$/.test(la);
    const rNum = /^\d+$/.test(ra);
    if (lNum && rNum) {
      const diff = Number(la) - Number(ra);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (lNum !== rNum) {
      return lNum ? -1 : 1;
    } else if (la !== ra) {
      return la > ra ? 1 : -1;
    }
  }
  return 0;
}

function decodeHeader(value) {
  if (typeof value !== 'string') return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function sanitizeFileName(input) {
  let name = String(input || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!name) name = 'file';
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(name)) name = `_${name}`;
  if (name.length > 180) {
    const ext = path.extname(name).slice(0, 16);
    const stem = name.slice(0, 180 - ext.length).replace(/[. ]+$/g, '');
    name = (stem || 'file') + ext;
  }
  return name;
}

async function openUniqueFile(dir, fileName) {
  await fsp.mkdir(dir, { recursive: true });
  const ext = path.extname(fileName);
  const base = ext ? fileName.slice(0, -ext.length) : fileName;
  for (let index = 0; index < 1000; index += 1) {
    const candidate = path.join(dir, index === 0 ? fileName : `${base} (${index})${ext}`);
    try {
      const handle = await fsp.open(candidate, 'wx');
      return { filePath: candidate, stream: handle.createWriteStream({ highWaterMark: 512 * 1024 }) };
    } catch (error) {
      if (error && error.code === 'EEXIST') continue;
      throw error;
    }
  }
  const fallback = path.join(dir, `${base}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}${ext}`);
  const handle = await fsp.open(fallback, 'wx');
  return { filePath: fallback, stream: handle.createWriteStream({ highWaterMark: 512 * 1024 }) };
}

function sendJson(res, status, payload, extraHeaders) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function getInterfaces() {
  const result = [];
  const all = os.networkInterfaces();
  for (const [name, addresses] of Object.entries(all)) {
    for (const address of addresses || []) {
      const family = typeof address.family === 'string' ? address.family : String(address.family);
      if (family !== 'IPv4' || address.internal) continue;
      if (address.address.startsWith('169.254.')) continue;
      result.push({ name, address: address.address, netmask: address.netmask });
    }
  }
  return result;
}

function isPrivateIp(ip) {
  return /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

function interfaceScore(name, ip) {
  let score = isPrivateIp(ip) ? 3 : 1;
  if (/wi-?fi|wlan|wireless|беспровод/i.test(name)) score += 5;
  else if (/ethernet|^eth\d|^en\d/i.test(name)) score += 2;
  if (/vethernet|hyper-v|virtualbox|vmware|docker|wsl|tailscale|zerotier|wireguard|^wg\d|nordlynx|proton|radmin|hamachi|openvpn|wintun|teredo|isatap|^veth|^br-|tun\d|tap\d|loopback|bluetooth/i.test(name)) score -= 10;
  if (ip.startsWith('192.168.')) score += 2;
  return score;
}

function getDisplayIps() {
  const seen = new Set();
  return getInterfaces()
    .map((item) => ({ ...item, score: interfaceScore(item.name, item.address) }))
    .sort((a, b) => b.score - a.score)
    .filter((item) => {
      if (seen.has(item.address)) return false;
      seen.add(item.address);
      return true;
    })
    .map((item) => item.address);
}

function broadcastAddress(ip, netmask) {
  const toInt = (value) => value.split('.').reduce((acc, part) => ((acc << 8) | (Number(part) & 255)) >>> 0, 0);
  const fromInt = (value) => [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join('.');
  const ipInt = toInt(ip);
  const maskInt = toInt(netmask);
  return fromInt((ipInt | (~maskInt >>> 0)) >>> 0);
}

function createBackend(options) {
  const configDir = options.configDir;
  const downloadsRoot = options.downloadsRoot;
  const emit = typeof options.onEvent === 'function' ? options.onEvent : () => {};
  const emitState = typeof options.onReceiveState === 'function' ? options.onReceiveState : () => {};
  const onOffer = typeof options.onOffer === 'function' ? options.onOffer : () => {};
  const offerTimeoutMs = Number.isFinite(options.offerTimeoutMs) && options.offerTimeoutMs > 0 ? options.offerTimeoutMs : OFFER_TIMEOUT_MS;
  const version = options.version || '1.0.0';

  const configPath = path.join(configDir, 'boomshare.json');
  let config = {
    id: crypto.randomUUID(),
    name: os.hostname() || 'Компьютер',
    downloadDir: null,
    autoAccept: false,
  };
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (typeof parsed.id === 'string' && parsed.id) config.id = parsed.id;
    if (typeof parsed.name === 'string' && parsed.name.trim()) config.name = parsed.name.trim().slice(0, 40);
    if (typeof parsed.downloadDir === 'string' && parsed.downloadDir) config.downloadDir = parsed.downloadDir;
    if (typeof parsed.autoAccept === 'boolean') config.autoAccept = parsed.autoAccept;
  } catch {
    // First launch: use defaults.
  }

  function saveConfig() {
    try {
      fs.mkdirSync(configDir, { recursive: true });
      const data = JSON.stringify(config, null, 2);
      const tmpPath = `${configPath}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(tmpPath, data, 'utf8');
        fs.renameSync(tmpPath, configPath);
      } catch {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // Ignore temp cleanup error.
        }
        fs.writeFileSync(configPath, data, 'utf8');
      }
    } catch {
      // The app still works without persisted preferences.
    }
  }
  saveConfig();

  let downloadDir = config.downloadDir || path.join(downloadsRoot, 'KostylShare');
  let activeName = config.name;
  let httpServer = null;
  let httpPort = 0;
  let discoverySocket = null;
  let running = false;
  let startPromise = null;
  const activeSends = new Map();
  const activeReceives = new Map();
  const pendingOffers = new Map();
  const cancelledReceives = new Set();

  function rememberCancelledReceive(key) {
    if (cancelledReceives.size >= 256) {
      const oldest = cancelledReceives.values().next().value;
      if (oldest !== undefined) cancelledReceives.delete(oldest);
    }
    cancelledReceives.add(key);
  }

  function getNetworkInfo() {
    return {
      ips: getDisplayIps(),
      port: running ? httpPort : HTTP_PORT_START,
      downloadDir,
    };
  }

  function pingPayload() {
    return {
      app: 'BoomShare',
      protocol: 1,
      id: config.id,
      name: activeName,
      port: httpPort,
      deviceType: 'pc',
      version,
    };
  }

  function startDiscoveryResponder() {
    return new Promise((resolve) => {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      socket.once('error', () => {
        try {
          socket.close();
        } catch {
          // Ignore close errors.
        }
        finish(null);
      });
      socket.on('message', (message, rinfo) => {
        const text = message.toString('utf8').trim();
        if (text !== DISCOVER_REQUEST) return;
        const reply = Buffer.from(DISCOVER_REPLY_PREFIX + JSON.stringify(pingPayload()), 'utf8');
        socket.send(reply, rinfo.port, rinfo.address, () => {});
      });
      socket.bind(DISCOVERY_PORT, () => {
        socket.removeAllListeners('error');
        socket.on('error', () => {});
        finish(socket);
      });
    });
  }

  function respondOffer(transferId, accept) {
    const id = String(transferId || '');
    const entry = pendingOffers.get(id);
    if (!entry) return false;
    entry.finish(Boolean(accept), accept ? undefined : 'Файл отклонён.');
    return true;
  }

  function awaitAcceptance(req, res, baseEvent) {
    return new Promise((resolve) => {
      let settled = false;
      let timer = null;

      const onClientGone = () => {
        if (!settled && !req.complete) {
          finish(false, 'Отправитель отменил передачу.');
        }
      };

      const finish = (accepted, reason) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        pendingOffers.delete(baseEvent.id);
        req.removeListener('aborted', onClientGone);
        req.removeListener('close', onClientGone);
        res.removeListener('close', onResClose);
        resolve({ accepted, reason });
      };

      const onResClose = () => {
        if (!settled && !res.writableEnded) {
          finish(false, 'Отправитель отменил передачу.');
        }
      };

      pendingOffers.set(baseEvent.id, { finish });
      req.once('aborted', onClientGone);
      req.once('close', onClientGone);
      res.once('close', onResClose);

      timer = setTimeout(() => {
        finish(false, 'Время ожидания истекло.');
      }, offerTimeoutMs);

      const offeredEvent = { ...baseEvent, status: 'offered', timestamp: Date.now() };
      emit(offeredEvent);
      try {
        onOffer(offeredEvent);
      } catch {
        // Notification errors must not block receiving.
      }
    });
  }

  function unlinkAfterClose(stream, filePath) {
    let cleaned = false;
    const unlink = () => {
      if (cleaned) return;
      cleaned = true;
      fsp.unlink(filePath).catch(() => {});
    };
    if (!stream || stream.closed || stream.destroyed) {
      // On Windows an actively closing fd may take a tick before unlink succeeds.
      setImmediate(() => {
        fsp.unlink(filePath).catch(() => {
          setTimeout(unlink, 80);
        });
      });
      return;
    }
    stream.once('close', unlink);
    setTimeout(unlink, 1000).unref?.();
  }

  async function handleUpload(req, res, isContinue) {
    const headers = req.headers;
    const rawName = decodeHeader(headers['x-boom-file-name']);
    if (!rawName) {
      req.resume();
      sendJson(res, 400, { ok: false, error: 'Не указано имя файла.' }, { Connection: 'close' });
      return;
    }
    const rawContentLength = headers['content-length'];
    const hasContentLength = typeof rawContentLength === 'string' && rawContentLength.trim() !== '';
    const contentLength = hasContentLength ? Number(rawContentLength) : NaN;
    const isChunked = typeof headers['transfer-encoding'] === 'string' && headers['transfer-encoding'].toLowerCase().includes('chunked');
    if (hasContentLength && (!Number.isFinite(contentLength) || contentLength < 0 || !Number.isInteger(contentLength))) {
      req.resume();
      sendJson(res, 400, { ok: false, error: 'Некорректный размер файла.' }, { Connection: 'close' });
      return;
    }
    if (!hasContentLength && !isChunked) {
      req.resume();
      sendJson(res, 411, { ok: false, error: 'Не указан размер файла.' }, { Connection: 'close' });
      return;
    }

    const fileName = sanitizeFileName(path.basename(rawName.replace(/\\/g, '/')));
    const headerSize = Number(headers['x-boom-file-size']);
    const validHeaderSize = Number.isFinite(headerSize) && headerSize >= 0 && Number.isInteger(headerSize);
    // Prefer Content-Length when present so a spoofed X-Boom-File-Size cannot mislead the prompt.
    const fileSize = hasContentLength ? contentLength : validHeaderSize ? headerSize : 0;

    let transferId = sanitizeTransferId(headers['x-boom-transfer-id']);
    if (activeReceives.has(transferId) || pendingOffers.has(transferId)) {
      transferId = crypto.randomUUID();
    }
    const peerName = sanitizeHeaderValue(decodeHeader(headers['x-boom-name'])).slice(0, 64) || 'Устройство';
    const mime = sanitizeHeaderValue(decodeHeader(headers['x-boom-mime'])).slice(0, 128) || guessMime(fileName);

    const baseEvent = {
      id: transferId,
      direction: 'receive',
      transport: 'wifi',
      fileName,
      fileSize,
      bytes: 0,
      mime,
      peerName,
      host: cleanDisplayIp(req.socket.remoteAddress || ''),
    };

    // Hold incoming bytes until the user accepts (and withhold 100 Continue if requested).
    req.pause();

    if (!config.autoAccept) {
      const decision = await awaitAcceptance(req, res, baseEvent);
      if (!decision.accepted) {
        cancelledReceives.delete(transferId);
        emit({
          ...baseEvent,
          status: 'cancelled',
          bytes: 0,
          fileSize,
          error: decision.reason || 'Файл отклонён.',
          timestamp: Date.now(),
        });
        sendJson(res, 403, { ok: false, error: decision.reason || 'Файл отклонён.' }, { Connection: 'close' });
        if (!req.complete) {
          res.once('finish', () => {
            setTimeout(() => {
              if (!req.complete && req.socket && !req.socket.destroyed) req.socket.destroy();
            }, 60).unref?.();
          });
        }
        return;
      }
    }

    if (cancelledReceives.delete(transferId) || !running || res.destroyed || req.destroyed) {
      emit({
        ...baseEvent,
        status: 'cancelled',
        bytes: 0,
        fileSize,
        error: 'Передача отменена.',
        timestamp: Date.now(),
      });
      sendJson(res, 403, { ok: false, error: 'Приём остановлен.' }, { Connection: 'close' });
      return;
    }

    let opened;
    try {
      opened = await openUniqueFile(downloadDir, fileName);
    } catch (error) {
      const message = `Не удалось сохранить файл: ${error.message}`;
      emit({ ...baseEvent, status: 'error', bytes: 0, error: message, timestamp: Date.now() });
      sendJson(res, 500, { ok: false, error: message }, { Connection: 'close' });
      return;
    }

    const stream = opened.stream;
    const filePath = opened.filePath;
    const savedName = path.basename(filePath);
    let bytes = 0;
    let lastEmit = 0;
    let completed = false;
    let aborted = false;

    const eventWithFile = {
      ...baseEvent,
      fileName: savedName,
    };

    const fail = (message, cancelled) => {
      if (completed || aborted) return;
      aborted = true;
      activeReceives.delete(transferId);
      cancelledReceives.delete(transferId);
      try {
        stream.destroy();
      } catch {
        // Ignore.
      }
      unlinkAfterClose(stream, filePath);
      try {
        if (!req.destroyed) req.destroy();
      } catch {
        // Ignore.
      }
      try {
        if (!res.destroyed) res.destroy();
      } catch {
        // Ignore.
      }
      emit({
        ...eventWithFile,
        status: cancelled ? 'cancelled' : 'error',
        bytes,
        fileSize: fileSize || bytes,
        error: cancelled ? undefined : message,
        timestamp: Date.now(),
      });
    };

    if (cancelledReceives.delete(transferId) || !running || res.destroyed || req.destroyed) {
      fail('Соединение прервано.', true);
      return;
    }

    // Drop dead half-open uploads after 60s of inactivity without capping total transfer duration.
    if (req.socket && typeof req.socket.setTimeout === 'function') {
      req.socket.setTimeout(60000);
    }

    activeReceives.set(transferId, {
      cancel: () => fail('Соединение прервано.', true),
    });

    emit({ ...eventWithFile, status: 'started', timestamp: Date.now() });

    const onData = (chunk) => {
      if (aborted) return;
      bytes += chunk.length;
      const ok = stream.write(chunk);
      const now = Date.now();
      if (now - lastEmit >= 120) {
        lastEmit = now;
        emit({ ...eventWithFile, status: 'progress', bytes, fileSize: fileSize || bytes, timestamp: now });
      }
      if (!ok) {
        req.pause();
        stream.once('drain', () => {
          if (!aborted) req.resume();
        });
      }
    };

    const onEnd = () => {
      if (aborted) return;
      if (hasContentLength && bytes < contentLength) {
        fail('Соединение прервано.', false);
        return;
      }
      stream.end(() => {
        if (aborted) return;
        completed = true;
        activeReceives.delete(transferId);
        cancelledReceives.delete(transferId);
        const finalized = { ...eventWithFile, fileSize: bytes, bytes, path: filePath };
        emit({ ...finalized, status: 'done', timestamp: Date.now() });
        sendJson(res, 200, { ok: true, id: transferId, fileName: savedName, size: bytes });
      });
    };

    req.on('data', onData);
    req.once('end', onEnd);
    req.once('aborted', () => fail('Соединение прервано.', false));
    req.once('close', () => {
      if (!completed && !aborted && !req.complete) fail('Соединение прервано.', false);
    });
    req.on('error', (error) => fail(error.message || 'Соединение прервано.', false));
    stream.on('error', (error) => fail(`Ошибка записи файла: ${error.message}`, false));
    res.on('error', () => {});

    if (isContinue && !res.headersSent && !res.destroyed) {
      try {
        res.writeContinue();
      } catch {
        fail('Соединение прервано.', false);
        return;
      }
    }

    if (req.complete && hasContentLength && contentLength === 0) {
      onEnd();
    } else {
      req.resume();
    }
  }

  async function handleRequest(req, res, isContinue = false) {
    let url;
    try {
      url = new URL(req.url || '/', 'http://boomshare.local');
    } catch {
      sendJson(res, 400, { ok: false, error: 'Некорректный запрос.' }, { Connection: 'close' });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/ping') {
      sendJson(res, 200, pingPayload());
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/upload') {
      await handleUpload(req, res, isContinue);
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    sendJson(res, 404, { ok: false, error: 'Метод не найден.' }, { Connection: 'close' });
  }

  function createHttpServer() {
    const server = http.createServer((req, res) => {
      handleRequest(req, res, false).catch(() => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Внутренняя ошибка приёма.' }, { Connection: 'close' });
        else res.destroy();
      });
    });
    // Explicitly intercept Expect: 100-continue so bytes are withheld until user accepts.
    server.on('checkContinue', (req, res) => {
      handleRequest(req, res, true).catch(() => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Внутренняя ошибка приёма.' }, { Connection: 'close' });
        else res.destroy();
      });
    });
    server.on('clientError', (_error, socket) => {
      if (socket.writable && !socket.destroyed) {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      } else {
        socket.destroy();
      }
    });
    // Allow arbitrarily large LAN transfers while guarding against slowloris headers.
    server.requestTimeout = 0;
    server.headersTimeout = 15000;
    server.keepAliveTimeout = 15000;
    return server;
  }

  function listenOnPort(server, port) {
    return new Promise((resolve, reject) => {
      const onError = (error) => {
        server.removeListener('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '0.0.0.0');
    });
  }

  async function startReceive(name) {
    const cleanName = sanitizeHeaderValue(name).slice(0, 40) || config.name;
    activeName = cleanName;
    if (running) return { running: true, network: getNetworkInfo() };
    if (startPromise) return startPromise;
    startPromise = (async () => {
      try {
        try {
          await fsp.mkdir(downloadDir, { recursive: true });
        } catch (error) {
          return { running: false, network: getNetworkInfo(), error: `Папка сохранения недоступна: ${error.message}` };
        }

        let lastError = null;
        for (let attempt = 0; attempt < HTTP_PORT_TRIES; attempt += 1) {
          const port = HTTP_PORT_START + attempt;
          const server = createHttpServer();
          try {
            await listenOnPort(server, port);
            httpServer = server;
            httpPort = port;
            break;
          } catch (error) {
            lastError = error;
            try {
              server.close();
            } catch {
              // Ignore.
            }
            if (error && error.code === 'EADDRINUSE') continue;
            break;
          }
        }
        if (!httpServer) {
          return {
            running: false,
            network: getNetworkInfo(),
            error: `Не удалось открыть порт для приёма: ${lastError ? lastError.message : 'порт занят'}`,
          };
        }

        running = true;
        discoverySocket = await startDiscoveryResponder();
        emitState({ running: true, network: getNetworkInfo() });
        return { running: true, network: getNetworkInfo() };
      } finally {
        startPromise = null;
      }
    })();
    return startPromise;
  }

  async function stopReceive() {
    if (!running && !httpServer) return;
    running = false;
    if (discoverySocket) {
      const socket = discoverySocket;
      discoverySocket = null;
      try {
        socket.close();
      } catch {
        // Ignore.
      }
    }
    const hadPendingOffers = pendingOffers.size > 0;
    for (const offer of [...pendingOffers.values()]) {
      try {
        offer.finish(false, 'Приём остановлен.');
      } catch {
        // Ignore.
      }
    }
    pendingOffers.clear();
    if (hadPendingOffers) {
      // Allow 403 responses for pending offers to flush before force-closing sockets.
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    for (const state of [...activeReceives.values()]) {
      try {
        state.cancel();
      } catch {
        // Ignore.
      }
    }
    activeReceives.clear();
    cancelledReceives.clear();
    const server = httpServer;
    httpServer = null;
    httpPort = 0;
    if (server) {
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        try {
          server.close(finish);
        } catch {
          finish();
        }
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        setTimeout(finish, 600);
      });
    }
    emitState({ running: false, network: getNetworkInfo() });
  }

  function parsePeerResponse(data, host) {
    if (!data || data.app !== 'BoomShare' || typeof data.id !== 'string' || !data.id) return null;
    const port = Number(data.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    const cleanName = sanitizeHeaderValue(data.name).slice(0, 64);
    return {
      id: data.id,
      name: cleanName || 'Устройство',
      host: cleanDisplayIp(host),
      port,
      transport: 'wifi',
      kind: data.deviceType === 'pc' ? 'computer' : data.deviceType === 'android' ? 'phone' : 'unknown',
    };
  }

  function discover(timeoutMs) {
    return new Promise((resolve) => {
      const peers = new Map();
      const socket = dgram.createSocket('udp4');
      let settled = false;
      let burstTimer = null;
      let doneTimer = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (burstTimer) clearTimeout(burstTimer);
        if (doneTimer) clearTimeout(doneTimer);
        try {
          socket.close();
        } catch {
          // Ignore.
        }
        resolve([...peers.values()]);
      };
      const sendBurst = (targets, payload) => {
        if (settled) return;
        for (const target of targets) {
          try {
            socket.send(payload, DISCOVERY_PORT, target, () => {});
          } catch {
            // Socket may already be closed.
          }
        }
      };
      socket.on('error', finish);
      socket.on('message', (message, rinfo) => {
        const text = message.toString('utf8');
        if (!text.startsWith(DISCOVER_REPLY_PREFIX)) return;
        let data;
        try {
          data = JSON.parse(text.slice(DISCOVER_REPLY_PREFIX.length));
        } catch {
          return;
        }
        if (!data || data.id === config.id) return;
        const peer = parsePeerResponse(data, rinfo.address);
        if (peer) peers.set(peer.id, peer);
      });
      const waitMs = Math.max(600, Math.min(6000, Number(timeoutMs) || 1700));
      socket.bind(0, () => {
        try {
          socket.setBroadcast(true);
        } catch {
          // Ignore.
        }
        const targets = new Set(['255.255.255.255']);
        for (const item of getInterfaces()) {
          try {
            targets.add(broadcastAddress(item.address, item.netmask));
          } catch {
            // Ignore malformed interfaces.
          }
        }
        const payload = Buffer.from(DISCOVER_REQUEST, 'utf8');
        sendBurst(targets, payload);
        if (waitMs >= DISCOVER_SECOND_BURST_MS + 250) {
          burstTimer = setTimeout(() => sendBurst(targets, payload), DISCOVER_SECOND_BURST_MS);
        }
      });
      doneTimer = setTimeout(finish, waitMs);
    });
  }

  function probe(host, port) {
    return new Promise((resolve) => {
      const cleanHost = normalizeHost(host);
      const numericPort = Number(port) || HTTP_PORT_START;
      if (!cleanHost || numericPort < 1 || numericPort > 65535) {
        resolve(null);
        return;
      }
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      let request;
      try {
        request = http.get({ host: cleanHost, port: numericPort, path: '/api/ping', timeout: 2500 }, (response) => {
          if (response.statusCode !== 200) {
            response.resume();
            finish(null);
            return;
          }
          const chunks = [];
          let total = 0;
          response.on('data', (chunk) => {
            total += chunk.length;
            if (total > 32768) {
              request.destroy();
              finish(null);
              return;
            }
            chunks.push(chunk);
          });
          response.on('end', () => {
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              if (!data || data.id === config.id) {
                finish(null);
                return;
              }
              finish(parsePeerResponse(data, cleanHost));
            } catch {
              finish(null);
            }
          });
          response.on('error', () => finish(null));
        });
      } catch {
        finish(null);
        return;
      }
      request.on('timeout', () => {
        request.destroy();
        finish(null);
      });
      request.on('error', () => finish(null));
    });
  }

  function sendFileOne(params) {
    const { peer, senderName, item, batchId } = params;
    return new Promise((resolve) => {
      const id = sanitizeTransferId(item.id);
      const rawName = String(item.name || 'file');
      const fileName = sanitizeFileName(path.basename(rawName.replace(/\\/g, '/')));
      const mime = sanitizeHeaderValue(item.mime || guessMime(fileName)) || 'application/octet-stream';
      const filePath = item.path;
      let size = Number(item.size) || 0;
      let bytes = 0;
      let lastEmit = 0;
      let finished = false;
      let streamingStarted = false;
      let req = null;
      let readStream = null;

      const base = {
        id,
        batchId,
        direction: 'send',
        transport: 'wifi',
        fileName,
        fileSize: size,
        bytes: 0,
        mime,
        peerName: peer.name,
        host: peer.host,
      };

      const finish = (status, error) => {
        if (finished) return;
        finished = true;
        activeSends.delete(id);
        if (status !== 'done' && readStream) {
          try {
            readStream.destroy();
          } catch {
            // Ignore.
          }
        }
        emit({ ...base, status, waiting: false, bytes, fileSize: size || bytes, error, timestamp: Date.now() });
        resolve();
      };

      activeSends.set(id, {
        cancel: () => {
          try {
            if (readStream) readStream.destroy();
          } catch {
            // Ignore.
          }
          try {
            if (req) req.destroy();
          } catch {
            // Ignore.
          }
          finish('cancelled');
        },
      });

      let stat;
      try {
        stat = fs.statSync(filePath);
        if (!stat.isFile()) throw new Error('not a file');
      } catch {
        finish('error', 'Файл не найден или недоступен для чтения.');
        return;
      }
      size = stat.size;
      base.fileSize = size;

      const useExpectContinue = size > 0;
      emit({ ...base, status: 'started', waiting: useExpectContinue, timestamp: Date.now() });

      const headers = {
        'Content-Type': mime,
        'Content-Length': String(size),
        'X-Boom-Id': sanitizeHeaderValue(config.id),
        'X-Boom-Name': encodeURIComponent(senderName || activeName),
        'X-Boom-File-Name': encodeURIComponent(fileName),
        'X-Boom-File-Size': String(size),
        'X-Boom-Mime': encodeURIComponent(mime),
        'X-Boom-Transfer-Id': id,
      };
      if (useExpectContinue) headers.Expect = '100-continue';

      req = http.request({
        host: normalizeHost(peer.host),
        port: peer.port,
        path: '/api/upload',
        method: 'POST',
        headers,
      });
      // Exceeds the receiver's 120s confirmation timeout so clean 403 replies arrive first.
      req.setTimeout(OFFER_TIMEOUT_MS + 30000, () => {
        req.destroy(Object.assign(new Error('Время ожидания истекло.'), { code: 'ETIMEDOUT' }));
      });

      const startStreaming = () => {
        if (finished || streamingStarted) return;
        streamingStarted = true;
        if (useExpectContinue) {
          emit({ ...base, status: 'started', waiting: false, timestamp: Date.now() });
        }
        if (size === 0) {
          req.end();
          return;
        }
        readStream = fs.createReadStream(filePath, { highWaterMark: 512 * 1024 });
        readStream.on('data', (chunk) => {
          if (finished) return;
          bytes += chunk.length;
          const ok = req.write(chunk);
          const now = Date.now();
          if (now - lastEmit >= 100) {
            lastEmit = now;
            emit({ ...base, status: 'progress', waiting: false, bytes, timestamp: now });
          }
          if (!ok) {
            readStream.pause();
            req.once('drain', () => {
              if (!finished && readStream) readStream.resume();
            });
          }
        });

        readStream.on('end', () => {
          if (finished) return;
          if (bytes !== size) {
            try {
              req.destroy();
            } catch {
              // Ignore.
            }
            finish('error', 'Размер файла изменился во время отправки.');
            return;
          }
          req.end();
        });

        readStream.on('error', (error) => {
          if (finished) return;
          const message = error.code === 'ENOENT' ? 'Файл перемещён или удалён.' : `Не удалось прочитать файл: ${error.message}`;
          try {
            req.destroy();
          } catch {
            // Ignore.
          }
          finish('error', message);
        });
      };

      req.on('continue', startStreaming);
      req.flushHeaders();

      req.on('response', (response) => {
        const chunks = [];
        let total = 0;
        response.on('data', (chunk) => {
          total += chunk.length;
          if (total <= 65536) chunks.push(chunk);
        });
        response.on('end', () => {
          let payload = null;
          try {
            payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            payload = null;
          }
          if (response.statusCode === 200 && payload && payload.ok) {
            finish('done');
          } else {
            finish('error', (payload && payload.error) || `Устройство отклонило файл (код ${response.statusCode}).`);
          }
        });
        response.on('error', () => finish('error', 'Соединение прервано при ответе устройства.'));
      });

      req.on('error', (error) => {
        if (finished) return;
        if (readStream) {
          try {
            readStream.destroy();
          } catch {
            // Ignore.
          }
        }
        let message = error.message || 'Ошибка соединения.';
        if (error.code === 'ECONNREFUSED') message = 'Устройство не отвечает. Включён ли на нём приём?';
        else if (error.code === 'ECONNRESET') message = 'Соединение прервано.';
        else if (error.code === 'ETIMEDOUT') message = 'Время ожидания истекло.';
        else if (error.code === 'EHOSTUNREACH' || error.code === 'ENETUNREACH') message = 'Устройство недоступно в сети.';
        else if (error.code === 'EPIPE') message = 'Соединение закрыто устройством.';
        finish('error', message);
      });

      if (!useExpectContinue) {
        startStreaming();
      }
    });
  }

  async function sendFiles(params) {
    const peer = params && params.peer;
    const items = Array.isArray(params && params.items) ? params.items : [];
    if (!peer || typeof peer.host !== 'string' || !peer.host) throw new Error('Не указано устройство для отправки.');
    if (peer.transport === 'bluetooth') {
      for (const item of items) {
        emit({
          id: String(item.id || crypto.randomUUID()),
          batchId: params.batchId,
          direction: 'send',
          transport: 'bluetooth',
          status: 'error',
          fileName: String(item.name || 'file'),
          fileSize: Number(item.size) || 0,
          bytes: 0,
          mime: item.mime || 'application/octet-stream',
          peerName: peer.name || 'Устройство',
          host: peer.host,
          error: 'Bluetooth-передача доступна только в приложении KostylShare для Android.',
          timestamp: Date.now(),
        });
      }
      return;
    }
    const port = Number(peer.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Некорректный порт устройства.');
    for (const item of items) {
      await sendFileOne({
        peer: { ...peer, port },
        senderName: params.senderName,
        item,
        batchId: params.batchId,
      });
    }
  }

  function cancelTransfer(id) {
    const key = String(id || '');
    if (!key) return;
    const sending = activeSends.get(key);
    if (sending) {
      sending.cancel();
      return;
    }
    const pending = pendingOffers.get(key);
    if (pending) {
      pending.finish(false, 'Передача отменена.');
      return;
    }
    const receiving = activeReceives.get(key);
    if (receiving) {
      receiving.cancel();
      return;
    }
    rememberCancelledReceive(key);
  }

  function setAutoAccept(enabled) {
    config.autoAccept = Boolean(enabled);
    saveConfig();
    return config.autoAccept;
  }

  function setDeviceName(name) {
    const clean = sanitizeHeaderValue(name).slice(0, 40);
    if (!clean) return;
    activeName = clean;
    config.name = clean;
    saveConfig();
  }

  async function setDownloadDir(dir) {
    const clean = String(dir || '').trim();
    if (!clean) return downloadDir;
    const resolved = path.resolve(clean);
    await fsp.mkdir(resolved, { recursive: true });
    const stat = await fsp.stat(resolved);
    if (!stat.isDirectory()) throw new Error('Выбранный путь не является папкой.');
    await fsp.access(resolved, fs.constants.W_OK);
    downloadDir = resolved;
    config.downloadDir = resolved;
    saveConfig();
    return downloadDir;
  }

  function init() {
    return {
      platform: 'windows',
      defaultName: config.name,
      appVersion: version,
      deviceId: config.id,
      receiveRunning: running,
      autoAccept: config.autoAccept,
      network: getNetworkInfo(),
    };
  }

  async function shutdown() {
    await stopReceive();
    for (const state of [...activeSends.values()]) {
      try {
        state.cancel();
      } catch {
        // Ignore.
      }
    }
    activeSends.clear();
  }

  return {
    DISCOVERY_PORT,
    HTTP_PORT_START,
    init,
    startReceive,
    stopReceive,
    getNetworkInfo,
    discover,
    probe,
    sendFiles,
    respondOffer,
    cancelTransfer,
    setAutoAccept,
    getAutoAccept: () => config.autoAccept,
    setDeviceName,
    setDownloadDir,
    getDownloadDir: () => downloadDir,
    getDeviceId: () => config.id,
    isRunning: () => running,
    shutdown,
    guessMime,
    sanitizeFileName,
  };
}

module.exports = {
  createBackend,
  DISCOVERY_PORT,
  HTTP_PORT_START,
  DISCOVER_REQUEST,
  DISCOVER_REPLY_PREFIX,
  OFFER_TIMEOUT_MS,
  guessMime,
  sanitizeFileName,
  sanitizeHeaderValue,
  sanitizeTransferId,
  compareVersions,
  decodeHeader,
  openUniqueFile,
  broadcastAddress,
  interfaceScore,
};
