'use strict';

/**
 * BoomShare desktop backend.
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

const MIME_BY_EXT = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  pdf: 'application/pdf',
  zip: 'application/zip',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
  apk: 'application/vnd.android.package-archive',
  exe: 'application/vnd.microsoft.portable-executable',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function guessMime(name) {
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  return MIME_BY_EXT[ext] || 'application/octet-stream';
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
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) name = `_${name}`;
  if (name.length > 180) {
    const ext = path.extname(name).slice(0, 16);
    name = name.slice(0, 180 - ext.length) + ext;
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
      return { filePath: candidate, stream: handle.createWriteStream() };
    } catch (error) {
      if (error && error.code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error('Не удалось создать файл для сохранения.');
}

function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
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
  if (/vethernet|hyper-v|virtualbox|vmware|docker|wsl|tailscale|zerotier|tun\d|tap\d|loopback|bluetooth/i.test(name)) score -= 10;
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

function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  for (let index = 0; index < 1000; index += 1) {
    const candidate = path.join(dir, index === 0 ? name : `${base} (${index})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return path.join(dir, `${base}-${Date.now()}${ext}`);
}

function createBackend(options) {
  const configDir = options.configDir;
  const downloadsRoot = options.downloadsRoot;
  const emit = typeof options.onEvent === 'function' ? options.onEvent : () => {};
  const emitState = typeof options.onReceiveState === 'function' ? options.onReceiveState : () => {};
  const version = options.version || '1.0.0';

  const configPath = path.join(configDir, 'boomshare.json');
  let config = { id: crypto.randomUUID(), name: os.hostname() || 'Компьютер', downloadDir: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (typeof parsed.id === 'string' && parsed.id) config.id = parsed.id;
    if (typeof parsed.name === 'string' && parsed.name.trim()) config.name = parsed.name.trim().slice(0, 40);
    if (typeof parsed.downloadDir === 'string' && parsed.downloadDir) config.downloadDir = parsed.downloadDir;
  } catch {
    // First launch: use defaults.
  }

  function saveConfig() {
    try {
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
    } catch {
      // The app still works without persisted preferences.
    }
  }
  saveConfig();

  let downloadDir = config.downloadDir || path.join(downloadsRoot, 'BoomShare');
  let activeName = config.name;
  let httpServer = null;
  let httpPort = 0;
  let discoverySocket = null;
  let running = false;
  const activeSends = new Map();
  const activeReceives = new Map();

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

  async function handleUpload(req, res) {
    const headers = req.headers;
    const rawName = decodeHeader(headers['x-boom-file-name']);
    if (!rawName) {
      req.resume();
      sendJson(res, 400, { ok: false, error: 'Не указано имя файла.' });
      return;
    }
    const fileName = sanitizeFileName(path.basename(rawName.replace(/\\/g, '/')));
    const headerSize = Number(headers['x-boom-file-size']);
    const contentLength = Number(headers['content-length']);
    let fileSize = Number.isFinite(headerSize) && headerSize >= 0 ? headerSize : Number.isFinite(contentLength) && contentLength >= 0 ? contentLength : 0;
    const transferId = String(headers['x-boom-transfer-id'] || crypto.randomUUID());
    const peerName = decodeHeader(headers['x-boom-name']) || 'Устройство';
    const mime = decodeHeader(headers['x-boom-mime']) || guessMime(fileName);

    let opened;
    try {
      opened = await openUniqueFile(downloadDir, fileName);
    } catch (error) {
      req.resume();
      sendJson(res, 500, { ok: false, error: `Не удалось сохранить файл: ${error.message}` });
      return;
    }

    const stream = opened.stream;
    const filePath = opened.filePath;
    const savedName = path.basename(filePath);
    let bytes = 0;
    let lastEmit = 0;
    let completed = false;
    let aborted = false;

    const baseEvent = {
      id: transferId,
      direction: 'receive',
      transport: 'wifi',
      fileName: savedName,
      fileSize,
      bytes: 0,
      mime,
      peerName,
      host: req.socket.remoteAddress || '',
    };

    const fail = (message, cancelled) => {
      if (completed || aborted) return;
      aborted = true;
      activeReceives.delete(transferId);
      try {
        stream.destroy();
      } catch {
        // Ignore.
      }
      try {
        req.destroy();
      } catch {
        // Ignore.
      }
      try {
        if (!res.destroyed) res.destroy();
      } catch {
        // Ignore.
      }
      setTimeout(() => {
        fsp.unlink(filePath).catch(() => {});
      }, 40);
      emit({
        ...baseEvent,
        status: cancelled ? 'cancelled' : 'error',
        bytes,
        fileSize: fileSize || bytes,
        error: cancelled ? undefined : message,
        timestamp: Date.now(),
      });
    };

    activeReceives.set(transferId, {
      cancel: () => fail('Соединение прервано.', true),
    });

    emit({ ...baseEvent, status: 'started', timestamp: Date.now() });

    req.on('data', (chunk) => {
      if (aborted) return;
      bytes += chunk.length;
      const ok = stream.write(chunk);
      const now = Date.now();
      if (now - lastEmit >= 120) {
        lastEmit = now;
        emit({ ...baseEvent, status: 'progress', bytes, fileSize: fileSize || bytes, timestamp: now });
      }
      if (!ok) {
        req.pause();
        stream.once('drain', () => {
          if (!aborted) req.resume();
        });
      }
    });

    req.on('end', () => {
      if (aborted) return;
      stream.end(() => {
        if (aborted) return;
        completed = true;
        activeReceives.delete(transferId);
        const finalized = { ...baseEvent, fileSize: bytes, bytes };
        emit({ ...finalized, status: 'done', timestamp: Date.now() });
        sendJson(res, 200, { ok: true, id: transferId, fileName: savedName, size: bytes });
      });
    });

    req.on('aborted', () => fail('Соединение прервано.', false));
    req.on('error', (error) => fail(error.message || 'Соединение прервано.', false));
    stream.on('error', (error) => fail(`Ошибка записи файла: ${error.message}`, false));
    res.on('error', () => {});
  }

  async function handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url || '/', 'http://boomshare.local');
    } catch {
      sendJson(res, 400, { ok: false, error: 'Некорректный запрос.' });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/ping') {
      sendJson(res, 200, pingPayload());
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/upload') {
      await handleUpload(req, res);
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    sendJson(res, 404, { ok: false, error: 'Метод не найден.' });
  }

  function createHttpServer() {
    return http.createServer((req, res) => {
      handleRequest(req, res).catch(() => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Внутренняя ошибка приёма.' });
        else res.destroy();
      });
    });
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
    const cleanName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 40) : config.name;
    activeName = cleanName;
    if (running) return { running: true, network: getNetworkInfo() };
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
    for (const state of [...activeReceives.values()]) {
      try {
        state.cancel();
      } catch {
        // Ignore.
      }
    }
    activeReceives.clear();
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
    if (!data || data.app !== 'BoomShare' || typeof data.id !== 'string') return null;
    const port = Number(data.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return {
      id: data.id,
      name: typeof data.name === 'string' && data.name ? data.name : 'Устройство',
      host,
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
      const finish = () => {
        if (settled) return;
        settled = true;
        try {
          socket.close();
        } catch {
          // Ignore.
        }
        resolve([...peers.values()]);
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
        for (const target of targets) {
          socket.send(payload, DISCOVERY_PORT, target, () => {});
        }
      });
      setTimeout(finish, Math.max(600, Math.min(6000, Number(timeoutMs) || 1700)));
    });
  }

  function probe(host, port) {
    return new Promise((resolve) => {
      const cleanHost = String(host || '').trim();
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
      const id = String(item.id || crypto.randomUUID());
      const rawName = String(item.name || 'file');
      const fileName = sanitizeFileName(path.basename(rawName.replace(/\\/g, '/')));
      const mime = String(item.mime || guessMime(fileName));
      const filePath = item.path;
      let size = Number(item.size) || 0;
      let bytes = 0;
      let lastEmit = 0;
      let finished = false;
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
        emit({ ...base, status, bytes, fileSize: size || bytes, error, timestamp: Date.now() });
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

      emit({ ...base, status: 'started', timestamp: Date.now() });

      readStream = fs.createReadStream(filePath, { highWaterMark: 512 * 1024 });
      req = http.request({
        host: peer.host,
        port: peer.port,
        path: '/api/upload',
        method: 'POST',
        headers: {
          'Content-Type': mime,
          'Content-Length': String(size),
          'X-Boom-Id': config.id,
          'X-Boom-Name': encodeURIComponent(senderName || activeName),
          'X-Boom-File-Name': encodeURIComponent(fileName),
          'X-Boom-File-Size': String(size),
          'X-Boom-Mime': encodeURIComponent(mime),
          'X-Boom-Transfer-Id': id,
        },
      });
      // Long enough for the receiver to confirm an incoming file.
      req.setTimeout(120000, () => {
        req.destroy(Object.assign(new Error('Время ожидания истекло.'), { code: 'ETIMEDOUT' }));
      });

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
        let message = error.message || 'Ошибка соединения.';
        if (error.code === 'ECONNREFUSED') message = 'Устройство не отвечает. Включён ли на нём приём?';
        else if (error.code === 'ECONNRESET') message = 'Соединение прервано.';
        else if (error.code === 'ETIMEDOUT') message = 'Время ожидания истекло.';
        else if (error.code === 'EHOSTUNREACH' || error.code === 'ENETUNREACH') message = 'Устройство недоступно в сети.';
        else if (error.code === 'EPIPE') message = 'Соединение закрыто устройством.';
        finish('error', message);
      });

      readStream.on('data', (chunk) => {
        if (finished) return;
        bytes += chunk.length;
        const ok = req.write(chunk);
        const now = Date.now();
        if (now - lastEmit >= 100) {
          lastEmit = now;
          emit({ ...base, status: 'progress', bytes, timestamp: now });
        }
        if (!ok) {
          readStream.pause();
          req.once('drain', () => {
            if (!finished && readStream) readStream.resume();
          });
        }
      });

      readStream.on('end', () => {
        if (!finished) req.end();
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
          error: 'Bluetooth-передача доступна только в приложении BoomShare для Android.',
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
    const sending = activeSends.get(String(id));
    if (sending) {
      sending.cancel();
      return;
    }
    const receiving = activeReceives.get(String(id));
    if (receiving) receiving.cancel();
  }

  function setDeviceName(name) {
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) return;
    activeName = clean;
    config.name = clean;
    saveConfig();
  }

  async function setDownloadDir(dir) {
    const clean = String(dir || '').trim();
    if (!clean) return downloadDir;
    await fsp.mkdir(clean, { recursive: true });
    downloadDir = clean;
    config.downloadDir = clean;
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
    cancelTransfer,
    setDeviceName,
    setDownloadDir,
    getDownloadDir: () => downloadDir,
    getDeviceId: () => config.id,
    isRunning: () => running,
    shutdown,
    guessMime,
    sanitizeFileName,
    _forTests: { uniquePath },
  };
}

module.exports = {
  createBackend,
  DISCOVERY_PORT,
  HTTP_PORT_START,
  DISCOVER_REQUEST,
  DISCOVER_REPLY_PREFIX,
  guessMime,
  sanitizeFileName,
  decodeHeader,
  openUniqueFile,
};
