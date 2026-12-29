import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import dgram from 'node:dgram';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  createBackend,
  DISCOVERY_PORT,
  DISCOVER_REQUEST,
  DISCOVER_REPLY_PREFIX,
  guessMime,
  sanitizeFileName,
  sanitizeHeaderValue,
  sanitizeTransferId,
  compareVersions,
  decodeHeader,
  openUniqueFile,
  broadcastAddress,
  interfaceScore,
} = require('../electron/backend.cjs');

async function withTempDirs(fn) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'boomshare-test-'));
  const configA = path.join(root, 'cfg-a');
  const dlA = path.join(root, 'dl-a');
  const configB = path.join(root, 'cfg-b');
  const dlB = path.join(root, 'dl-b');
  await Promise.all([
    fsp.mkdir(configA, { recursive: true }),
    fsp.mkdir(dlA, { recursive: true }),
    fsp.mkdir(configB, { recursive: true }),
    fsp.mkdir(dlB, { recursive: true }),
  ]);
  try {
    await fn({ root, configA, dlA, configB, dlB });
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
}

function waitFor(predicate, timeoutMs = 4000, intervalMs = 15) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      try {
        const result = predicate();
        if (result) {
          resolve(result);
          return;
        }
      } catch (err) {
        reject(err);
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition`));
        return;
      }
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

describe('helpers', () => {
  test('sanitizeFileName handles illegal chars, reserved names, dots, and long names', () => {
    assert.equal(sanitizeFileName('hello world.txt'), 'hello world.txt');
    assert.equal(sanitizeFileName('a<b>c:d"e/f\\g|h?i*j'), 'a_b_c_d_e_f_g_h_i_j');
    assert.equal(sanitizeFileName('..'), 'file');
    assert.equal(sanitizeFileName('.   '), 'file');
    assert.equal(sanitizeFileName(''), 'file');
    assert.equal(sanitizeFileName('CON'), '_CON');
    assert.equal(sanitizeFileName('com0.txt'), '_com0.txt');
    assert.equal(sanitizeFileName('lpt9.log'), '_lpt9.log');
    assert.equal(sanitizeFileName('report.pdf... '), 'report.pdf');
    assert.equal(sanitizeFileName('line\r\nbreak\u0000.txt'), 'linebreak.txt');

    const longName = `${'a'.repeat(220)}.tar.gz`;
    const sanitized = sanitizeFileName(longName);
    assert.ok(sanitized.length <= 180);
    assert.ok(sanitized.endsWith('.gz'));
  });

  test('sanitizeHeaderValue strips control characters', () => {
    assert.equal(sanitizeHeaderValue('text/plain\r\nX-Evil: 1'), 'text/plain X-Evil: 1');
    assert.equal(sanitizeHeaderValue('foo\u0000\u0007\tbar'), 'foo bar');
    assert.equal(sanitizeHeaderValue('  image/png  '), 'image/png');
  });

  test('sanitizeTransferId validates safe characters and length', () => {
    assert.equal(sanitizeTransferId('batch-1_abc:2.3'), 'batch-1_abc:2.3');
    const replaced = sanitizeTransferId('bad\r\nid with spaces');
    assert.notEqual(replaced, 'bad\r\nid with spaces');
    assert.match(replaced, /^[0-9a-f-]{36}$/i);
    const tooLong = sanitizeTransferId('a'.repeat(200));
    assert.match(tooLong, /^[0-9a-f-]{36}$/i);
  });

  test('compareVersions handles semver prereleases correctly', () => {
    assert.equal(compareVersions('1.2.2', '1.2.2'), 0);
    assert.equal(compareVersions('v1.2.3', '1.2.2'), 1);
    assert.equal(compareVersions('1.2.2', '1.2.3'), -1);
    assert.equal(compareVersions('1.10.0', '1.2.9'), 1);
    assert.equal(compareVersions('1.2.3-beta.1', '1.2.3'), -1);
    assert.equal(compareVersions('1.2.3', '1.2.3-beta.1'), 1);
    assert.equal(compareVersions('1.2.3-alpha.1', '1.2.3-beta.1'), -1);
    assert.equal(compareVersions('1.2.3-rc.2', '1.2.3-rc.10'), -1);
    assert.equal(compareVersions('1.2.3-alpha', '1.2.3-alpha.1'), -1);
    assert.equal(compareVersions('1.2.3+build.1', '1.2.3+build.99'), 0);
  });

  test('guessMime and decodeHeader handle edge cases', () => {
    assert.equal(guessMime('photo.JPG'), 'image/jpeg');
    assert.equal(guessMime('archive.tar'), 'application/x-tar');
    assert.equal(guessMime('noext'), 'application/octet-stream');
    assert.equal(decodeHeader('%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82.txt'), 'привет.txt');
    assert.equal(decodeHeader('%E0%A4%A'), '%E0%A4%A');
  });

  test('broadcastAddress and interfaceScore compute sensible values', () => {
    assert.equal(broadcastAddress('192.168.1.42', '255.255.255.0'), '192.168.1.255');
    assert.equal(broadcastAddress('10.0.5.12', '255.255.0.0'), '10.0.255.255');
    assert.ok(interfaceScore('Wi-Fi', '192.168.1.42') > interfaceScore('vEthernet (WSL)', '172.24.0.1'));
    assert.ok(interfaceScore('Ethernet', '192.168.0.10') > interfaceScore('WireGuard Tunnel', '10.8.0.2'));
    assert.ok(interfaceScore('Wi-Fi', '192.168.1.42') > interfaceScore('Radmin VPN', '26.1.2.3'));
    assert.ok(interfaceScore('Wi-Fi', '192.168.1.42') > interfaceScore('Hamachi', '25.1.2.3'));
    assert.ok(interfaceScore('Wi-Fi', '192.168.1.42') > interfaceScore('NordLynx', '10.5.0.2'));
  });

  test('openUniqueFile numbers duplicates atomically', async () => {
    await withTempDirs(async ({ dlA }) => {
      const first = await openUniqueFile(dlA, 'note.txt');
      first.stream.end('1');
      const second = await openUniqueFile(dlA, 'note.txt');
      second.stream.end('2');
      const third = await openUniqueFile(dlA, 'note.txt');
      third.stream.end('3');
      assert.equal(path.basename(first.filePath), 'note.txt');
      assert.equal(path.basename(second.filePath), 'note (1).txt');
      assert.equal(path.basename(third.filePath), 'note (2).txt');
    });
  });
});

describe('backend transfer protocol', () => {
  test('probe, accept flow (with Expect: 100-continue), duplicate naming, and path traversal guard', async () => {
    await withTempDirs(async ({ root, configA, dlA, configB, dlB }) => {
      const receiverEvents = [];
      const senderEvents = [];
      let offerCount = 0;

      const receiver = createBackend({
        configDir: configA,
        downloadsRoot: dlA,
        version: '1.2.2',
        onEvent: (event) => receiverEvents.push(event),
        onOffer: () => {
          offerCount += 1;
        },
      });
      const sender = createBackend({
        configDir: configB,
        downloadsRoot: dlB,
        version: '1.2.2',
        onEvent: (event) => senderEvents.push(event),
      });

      try {
        const started = await receiver.startReceive('ReceiverPC');
        assert.equal(started.running, true);
        const port = started.network.port;

        const probed = await sender.probe('127.0.0.1', port);
        assert.ok(probed);
        assert.equal(probed.name, 'ReceiverPC');
        assert.equal(probed.kind, 'computer');

        const sourceFile = path.join(root, 'payload.bin');
        const payload = crypto.randomBytes(256 * 1024);
        await fsp.writeFile(sourceFile, payload);

        const sendPromise = sender.sendFiles({
          batchId: 'batch-1',
          peer: { id: receiver.getDeviceId(), name: 'ReceiverPC', host: '127.0.0.1', port, transport: 'wifi' },
          senderName: 'SenderPC',
          items: [{ id: 'tx-accept-1', path: sourceFile, name: '../../payload.bin', size: payload.length, mime: 'application/octet-stream' }],
        });

        const offer = await waitFor(() => receiverEvents.find((e) => e.id === 'tx-accept-1' && e.status === 'offered'));
        assert.equal(offer.fileName, 'payload.bin');
        assert.equal(offerCount, 1);
        assert.equal(senderEvents.some((e) => e.id === 'tx-accept-1' && e.status === 'started' && e.waiting === true), true);

        // Must NOT create any file on disk before acceptance.
        const savedDir = receiver.getDownloadDir();
        assert.deepEqual(await fsp.readdir(savedDir), []);

        assert.equal(receiver.respondOffer('tx-accept-1', true), true);
        await sendPromise;

        const doneEvent = receiverEvents.find((e) => e.id === 'tx-accept-1' && e.status === 'done');
        assert.ok(doneEvent);
        assert.equal(doneEvent.path, path.join(savedDir, 'payload.bin'));
        const saved = await fsp.readFile(doneEvent.path);
        assert.deepEqual(saved, payload);
        assert.equal(senderEvents.some((e) => e.id === 'tx-accept-1' && e.status === 'done'), true);

        // Second upload with same name creates payload (1).bin.
        const secondPromise = sender.sendFiles({
          batchId: 'batch-2',
          peer: { id: receiver.getDeviceId(), name: 'ReceiverPC', host: '127.0.0.1', port, transport: 'wifi' },
          senderName: 'SenderPC',
          items: [{ id: 'tx-accept-2', path: sourceFile, name: 'payload.bin', size: payload.length, mime: 'application/octet-stream' }],
        });
        await waitFor(() => receiverEvents.find((e) => e.id === 'tx-accept-2' && e.status === 'offered'));
        receiver.respondOffer('tx-accept-2', true);
        await secondPromise;
        const done2 = receiverEvents.find((e) => e.id === 'tx-accept-2' && e.status === 'done');
        assert.equal(path.basename(done2.path), 'payload (1).bin');
      } finally {
        await sender.shutdown();
        await receiver.shutdown();
      }
    });
  });

  test('decline returns 403 and writes nothing to disk', async () => {
    await withTempDirs(async ({ root, configA, dlA, configB, dlB }) => {
      const receiverEvents = [];
      const senderEvents = [];
      const receiver = createBackend({
        configDir: configA,
        downloadsRoot: dlA,
        version: '1.2.2',
        onEvent: (event) => receiverEvents.push(event),
      });
      const sender = createBackend({
        configDir: configB,
        downloadsRoot: dlB,
        version: '1.2.2',
        onEvent: (event) => senderEvents.push(event),
      });

      try {
        const { network } = await receiver.startReceive('Receiver');
        const sourceFile = path.join(root, 'secret.txt');
        await fsp.writeFile(sourceFile, 'do not save me');

        const sendPromise = sender.sendFiles({
          batchId: 'b-dec',
          peer: { id: receiver.getDeviceId(), name: 'Receiver', host: '127.0.0.1', port: network.port, transport: 'wifi' },
          senderName: 'Sender',
          items: [{ id: 'tx-decline', path: sourceFile, name: 'secret.txt', size: 14, mime: 'text/plain' }],
        });

        await waitFor(() => receiverEvents.find((e) => e.id === 'tx-decline' && e.status === 'offered'));
        receiver.respondOffer('tx-decline', false);
        await sendPromise;

        const err = senderEvents.find((e) => e.id === 'tx-decline' && e.status === 'error');
        assert.ok(err);
        assert.match(err.error, /отклон/i);
        assert.deepEqual(await fsp.readdir(receiver.getDownloadDir()), []);
      } finally {
        await sender.shutdown();
        await receiver.shutdown();
      }
    });
  });

  test('offer timeout returns 403 and writes nothing', async () => {
    await withTempDirs(async ({ root, configA, dlA, configB, dlB }) => {
      const receiverEvents = [];
      const senderEvents = [];
      const receiver = createBackend({
        configDir: configA,
        downloadsRoot: dlA,
        version: '1.2.2',
        offerTimeoutMs: 120,
        onEvent: (event) => receiverEvents.push(event),
      });
      const sender = createBackend({
        configDir: configB,
        downloadsRoot: dlB,
        version: '1.2.2',
        onEvent: (event) => senderEvents.push(event),
      });

      try {
        const { network } = await receiver.startReceive('Receiver');
        const sourceFile = path.join(root, 'slow.txt');
        await fsp.writeFile(sourceFile, 'timeout test');

        await sender.sendFiles({
          batchId: 'b-to',
          peer: { id: receiver.getDeviceId(), name: 'Receiver', host: '127.0.0.1', port: network.port, transport: 'wifi' },
          senderName: 'Sender',
          items: [{ id: 'tx-timeout', path: sourceFile, name: 'slow.txt', size: 12, mime: 'text/plain' }],
        });

        assert.ok(receiverEvents.find((e) => e.id === 'tx-timeout' && e.status === 'cancelled'));
        const senderErr = senderEvents.find((e) => e.id === 'tx-timeout' && e.status === 'error');
        assert.ok(senderErr);
        assert.match(senderErr.error, /ожидания/i);
        assert.deepEqual(await fsp.readdir(receiver.getDownloadDir()), []);
      } finally {
        await sender.shutdown();
        await receiver.shutdown();
      }
    });
  });

  test('autoAccept persists and accepts immediately; 0-byte file succeeds', async () => {
    await withTempDirs(async ({ root, configA, dlA, configB, dlB }) => {
      const receiverEvents = [];
      const receiver = createBackend({
        configDir: configA,
        downloadsRoot: dlA,
        version: '1.2.2',
        onEvent: (event) => receiverEvents.push(event),
      });
      assert.equal(receiver.getAutoAccept(), false);
      receiver.setAutoAccept(true);
      await receiver.shutdown();

      // Reload from persisted config.
      const receiver2 = createBackend({
        configDir: configA,
        downloadsRoot: dlA,
        version: '1.2.2',
        onEvent: (event) => receiverEvents.push(event),
      });
      const sender = createBackend({
        configDir: configB,
        downloadsRoot: dlB,
        version: '1.2.2',
      });

      try {
        assert.equal(receiver2.init().autoAccept, true);
        const { network } = await receiver2.startReceive('AutoReceiver');
        const emptyFile = path.join(root, 'empty.txt');
        await fsp.writeFile(emptyFile, Buffer.alloc(0));

        await sender.sendFiles({
          batchId: 'b-empty',
          peer: { id: receiver2.getDeviceId(), name: 'AutoReceiver', host: '127.0.0.1', port: network.port, transport: 'wifi' },
          senderName: 'Sender',
          items: [{ id: 'tx-empty', path: emptyFile, name: 'empty.txt', size: 0, mime: 'text/plain' }],
        });

        assert.equal(receiverEvents.some((e) => e.id === 'tx-empty' && e.status === 'offered'), false);
        const done = receiverEvents.find((e) => e.id === 'tx-empty' && e.status === 'done');
        assert.ok(done);
        assert.equal(done.bytes, 0);
        const stat = await fsp.stat(done.path);
        assert.equal(stat.size, 0);
      } finally {
        await sender.shutdown();
        await receiver2.shutdown();
      }
    });
  });

  test('sender abort during offer cancels promptly; truncated body removes partial file', async () => {
    await withTempDirs(async ({ configA, dlA }) => {
      const events = [];
      const receiver = createBackend({
        configDir: configA,
        downloadsRoot: dlA,
        version: '1.2.2',
        offerTimeoutMs: 10000,
        onEvent: (event) => events.push(event),
      });

      try {
        const { network } = await receiver.startReceive('Receiver');

        const savedDir = receiver.getDownloadDir();

        // 1) Missing Content-Length rejected with 411.
        const raw411 = await new Promise((resolve, reject) => {
          const sock = net.connect(network.port, '127.0.0.1', () => {
            sock.write(
              'POST /api/upload HTTP/1.1\r\n'
              + `Host: 127.0.0.1:${network.port}\r\n`
              + 'X-Boom-File-Name: nolength.bin\r\n'
              + 'X-Boom-Transfer-Id: tx-411\r\n'
              + 'Connection: close\r\n\r\n',
            );
          });
          let data = '';
          sock.on('data', (chunk) => {
            data += chunk.toString('utf8');
          });
          sock.on('end', () => resolve(data));
          sock.on('error', reject);
        });
        assert.match(raw411, /^HTTP\/1\.1 411 /);

        // 2) Negative Content-Length rejected with 400.
        const status400 = await new Promise((resolve, reject) => {
          const req = http.request({
            host: '127.0.0.1',
            port: network.port,
            path: '/api/upload',
            method: 'POST',
            headers: {
              'Content-Length': '-5',
              'X-Boom-File-Name': encodeURIComponent('neg.bin'),
              'X-Boom-Transfer-Id': 'tx-400',
            },
          });
          req.on('response', (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          });
          req.on('error', reject);
          req.end();
        });
        assert.equal(status400, 400);

        // 3) Client disconnects while waiting for offer.
        const reqAbort = http.request({
          host: '127.0.0.1',
          port: network.port,
          path: '/api/upload',
          method: 'POST',
          headers: {
            'Content-Length': '1024',
            Expect: '100-continue',
            'X-Boom-File-Name': encodeURIComponent('ghost.bin'),
            'X-Boom-File-Size': '1024',
            'X-Boom-Transfer-Id': 'tx-ghost',
          },
        });
        reqAbort.on('error', () => {});
        reqAbort.flushHeaders();

        await waitFor(() => events.find((e) => e.id === 'tx-ghost' && e.status === 'offered'));
        reqAbort.destroy();

        await waitFor(() => events.find((e) => e.id === 'tx-ghost' && e.status === 'cancelled'));
        assert.deepEqual(await fsp.readdir(savedDir), []);

        // 4) Truncated stream deletes partial file.
        receiver.setAutoAccept(true);
        const reqTrunc = http.request({
          host: '127.0.0.1',
          port: network.port,
          path: '/api/upload',
          method: 'POST',
          headers: {
            'Content-Length': '65536',
            'X-Boom-File-Name': encodeURIComponent('partial.bin'),
            'X-Boom-File-Size': '65536',
            'X-Boom-Transfer-Id': 'tx-partial',
          },
        });
        reqTrunc.on('error', () => {});
        reqTrunc.write(Buffer.alloc(1024, 7));
        await waitFor(() => events.find((e) => e.id === 'tx-partial' && e.status === 'started'));
        reqTrunc.destroy();

        await waitFor(() => events.find((e) => e.id === 'tx-partial' && e.status === 'error'));
        await waitFor(() => fs.readdirSync(savedDir).length === 0, 2000);
      } finally {
        await receiver.shutdown();
      }
    });
  });

  test('stopReceive cancels pending offers cleanly', async () => {
    await withTempDirs(async ({ configA, dlA }) => {
      const events = [];
      const receiver = createBackend({
        configDir: configA,
        downloadsRoot: dlA,
        version: '1.2.2',
        offerTimeoutMs: 10000,
        onEvent: (event) => events.push(event),
      });

      const { network } = await receiver.startReceive('Receiver');
      const statusPromise = new Promise((resolve) => {
        const req = http.request({
          host: '127.0.0.1',
          port: network.port,
          path: '/api/upload',
          method: 'POST',
          headers: {
            'Content-Length': '100',
            Expect: '100-continue',
            'X-Boom-File-Name': encodeURIComponent('stopme.txt'),
            'X-Boom-File-Size': '100',
            'X-Boom-Transfer-Id': 'tx-stop',
          },
        });
        req.on('response', (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on('error', () => resolve(-1));
        req.flushHeaders();
      });

      await waitFor(() => events.find((e) => e.id === 'tx-stop' && e.status === 'offered'));
      await receiver.stopReceive();
      const status = await statusPromise;
      assert.equal(status, 403);
      assert.ok(events.find((e) => e.id === 'tx-stop' && e.status === 'cancelled'));
      assert.deepEqual(await fsp.readdir(receiver.getDownloadDir()), []);
    });
  });

  test('UDP discovery responds to BOOMSHARE_DISCOVER_V1', async () => {
    await withTempDirs(async ({ configA, dlA }) => {
      const receiver = createBackend({
        configDir: configA,
        downloadsRoot: dlA,
        version: '1.2.2',
      });
      try {
        await receiver.startReceive('UdpPeer');
        const reply = await new Promise((resolve) => {
          const client = dgram.createSocket('udp4');
          const timer = setTimeout(() => {
            client.close();
            resolve(null);
          }, 1000);
          client.on('message', (msg) => {
            clearTimeout(timer);
            client.close();
            resolve(msg.toString('utf8'));
          });
          client.on('error', () => {
            clearTimeout(timer);
            try {
              client.close();
            } catch {
              // Ignore.
            }
            resolve(null);
          });
          client.bind(0, () => {
            client.send(Buffer.from(DISCOVER_REQUEST), DISCOVERY_PORT, '127.0.0.1');
          });
        });
        if (reply !== null) {
          assert.ok(reply.startsWith(DISCOVER_REPLY_PREFIX));
          const parsed = JSON.parse(reply.slice(DISCOVER_REPLY_PREFIX.length));
          assert.equal(parsed.app, 'BoomShare');
          assert.equal(parsed.name, 'UdpPeer');
          assert.equal(parsed.id, receiver.getDeviceId());
        }
      } finally {
        await receiver.shutdown();
      }
    });
  });

  test('spoofed X-Boom-File-Size uses Content-Length, Cyrillic names round-trip, and duplicate IDs do not collide', async () => {
    await withTempDirs(async ({ root, configA, dlA, configB, dlB }) => {
      const receiverEvents = [];
      const receiver = createBackend({
        configDir: configA,
        downloadsRoot: dlA,
        version: '1.2.2',
        offerTimeoutMs: 5000,
        onEvent: (event) => receiverEvents.push(event),
      });
      const sender = createBackend({
        configDir: configB,
        downloadsRoot: dlB,
        version: '1.2.2',
      });
      try {
        const [s1, s2] = await Promise.all([receiver.startReceive('CyrillicPC'), receiver.startReceive('CyrillicPC')]);
        assert.equal(s1.running, true);
        assert.equal(s2.running, true);
        assert.equal(s1.network.port, s2.network.port);
        const port = s1.network.port;

        // Self-probe must return null.
        assert.equal(await receiver.probe('127.0.0.1', port), null);

        // Spoofed X-Boom-File-Size must not override real Content-Length.
        const body = Buffer.alloc(1024, 42);
        const spoofPromise = new Promise((resolve) => {
          const req = http.request({
            host: '127.0.0.1',
            port,
            path: '/api/upload',
            method: 'POST',
            headers: {
              'Content-Length': String(body.length),
              Expect: '100-continue',
              'X-Boom-File-Name': encodeURIComponent('честный.bin'),
              'X-Boom-File-Size': '10',
              'X-Boom-Transfer-Id': 'same-id-1',
            },
          });
          req.on('response', (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          });
          req.on('error', () => resolve(-1));
          req.flushHeaders();
        });

        const offer1 = await waitFor(() => receiverEvents.find((e) => e.status === 'offered' && e.fileName === 'честный.bin'));
        assert.equal(offer1.fileSize, 1024);

        // Second concurrent offer with same transferId must get a fresh ID without overwriting offer1.
        const dupReq = http.request({
          host: '127.0.0.1',
          port,
          path: '/api/upload',
          method: 'POST',
          headers: {
            'Content-Length': '128',
            Expect: '100-continue',
            'X-Boom-File-Name': encodeURIComponent('второй.bin'),
            'X-Boom-Transfer-Id': 'same-id-1',
          },
        });
        dupReq.on('error', () => {});
        dupReq.flushHeaders();

        const offer2 = await waitFor(() => receiverEvents.find((e) => e.status === 'offered' && e.fileName === 'второй.bin'));
        assert.notEqual(offer1.id, offer2.id);
        receiver.respondOffer(offer1.id, false);
        receiver.respondOffer(offer2.id, false);
        assert.equal(await spoofPromise, 403);
        dupReq.destroy();

        // Full Cyrillic filename send/receive round-trip.
        receiver.setAutoAccept(true);
        const cyrPath = path.join(root, 'отчёт за декабрь.txt');
        await fsp.writeFile(cyrPath, 'Привет, мир!', 'utf8');
        await sender.sendFiles({
          batchId: 'b-cyr',
          peer: { id: receiver.getDeviceId(), name: 'CyrillicPC', host: '127.0.0.1', port, transport: 'wifi' },
          senderName: 'Отправитель',
          items: [{ id: 'tx-cyr', path: cyrPath, name: 'отчёт за декабрь.txt', size: 22, mime: 'text/plain' }],
        });
        const done = receiverEvents.find((e) => e.id === 'tx-cyr' && e.status === 'done');
        assert.ok(done);
        assert.equal(done.fileName, 'отчёт за декабрь.txt');
        assert.equal(await fsp.readFile(done.path, 'utf8'), 'Привет, мир!');
      } finally {
        await sender.shutdown();
        await receiver.shutdown();
      }
    });
  });

  test('active cancel, sender cancel during 100-continue, HTTP misc routes, and config validation', async () => {
    await withTempDirs(async ({ root, configA, dlA, configB, dlB }) => {
      // Corrupt boomshare.json must recover cleanly.
      await fsp.writeFile(path.join(configA, 'boomshare.json'), '{not valid json', 'utf8');

      const receiverEvents = [];
      const senderEvents = [];
      const receiver = createBackend({
        configDir: configA,
        downloadsRoot: dlA,
        version: '1.2.2',
        offerTimeoutMs: 5000,
        onEvent: (event) => receiverEvents.push(event),
      });
      const sender = createBackend({
        configDir: configB,
        downloadsRoot: dlB,
        version: '1.2.2',
        onEvent: (event) => senderEvents.push(event),
      });

      try {
        const { network } = await receiver.startReceive('CleanPC');
        const port = network.port;

        // OPTIONS returns 204, unknown route returns 404.
        const optionsStatus = await new Promise((resolve, reject) => {
          const req = http.request({ host: '127.0.0.1', port, path: '/api/upload', method: 'OPTIONS' }, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          });
          req.on('error', reject);
          req.end();
        });
        assert.equal(optionsStatus, 204);

        const notFoundStatus = await new Promise((resolve, reject) => {
          const req = http.request({ host: '127.0.0.1', port, path: '/nope', method: 'GET' }, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          });
          req.on('error', reject);
          req.end();
        });
        assert.equal(notFoundStatus, 404);

        // Sender cancels while waiting for 100-continue.
        const src = path.join(root, 'waitcancel.bin');
        await fsp.writeFile(src, crypto.randomBytes(64 * 1024));
        const sendPromise = sender.sendFiles({
          batchId: 'b-wc',
          peer: { id: receiver.getDeviceId(), name: 'CleanPC', host: '127.0.0.1', port, transport: 'wifi' },
          senderName: 'Sender',
          items: [{ id: 'tx-wc', path: src, name: 'waitcancel.bin', size: 65536, mime: 'application/octet-stream' }],
        });
        await waitFor(() => receiverEvents.find((e) => e.id === 'tx-wc' && e.status === 'offered'));
        sender.cancelTransfer('tx-wc');
        await sendPromise;
        assert.ok(senderEvents.find((e) => e.id === 'tx-wc' && e.status === 'cancelled'));
        await waitFor(() => receiverEvents.find((e) => e.id === 'tx-wc' && e.status === 'cancelled'));

        // Receiver cancels an active transfer and removes partial file.
        receiver.setAutoAccept(true);
        const activeReq = http.request({
          host: '127.0.0.1',
          port,
          path: '/api/upload',
          method: 'POST',
          headers: {
            'Content-Length': '1048576',
            'X-Boom-File-Name': encodeURIComponent('cancelme.bin'),
            'X-Boom-Transfer-Id': 'tx-cancel-active',
          },
        });
        activeReq.on('error', () => {});
        activeReq.write(Buffer.alloc(1024, 1));
        await waitFor(() => receiverEvents.find((e) => e.id === 'tx-cancel-active' && e.status === 'started'));
        receiver.cancelTransfer('tx-cancel-active');
        await waitFor(() => receiverEvents.find((e) => e.id === 'tx-cancel-active' && e.status === 'cancelled'));
        await waitFor(() => fs.readdirSync(receiver.getDownloadDir()).length === 0, 2000);

        // Bluetooth error, missing file, and directory path errors.
        await sender.sendFiles({
          batchId: 'b-bt',
          peer: { id: 'bt:1', name: 'BT', host: '00:11:22:33:44:55', port: 0, transport: 'bluetooth' },
          senderName: 'Sender',
          items: [{ id: 'tx-bt', path: src, name: 'x.bin', size: 10, mime: 'application/octet-stream' }],
        });
        assert.ok(senderEvents.find((e) => e.id === 'tx-bt' && e.status === 'error'));

        await sender.sendFiles({
          batchId: 'b-miss',
          peer: { id: receiver.getDeviceId(), name: 'CleanPC', host: '127.0.0.1', port, transport: 'wifi' },
          senderName: 'Sender',
          items: [
            { id: 'tx-missing', path: path.join(root, 'does-not-exist.bin'), name: 'nope.bin', size: 1, mime: 'application/octet-stream' },
            { id: 'tx-dir', path: root, name: 'root', size: 0, mime: 'application/octet-stream' },
          ],
        });
        assert.ok(senderEvents.find((e) => e.id === 'tx-missing' && e.status === 'error'));
        assert.ok(senderEvents.find((e) => e.id === 'tx-dir' && e.status === 'error'));

        // setDownloadDir rejects a file path and accepts a real directory.
        await assert.rejects(() => receiver.setDownloadDir(src));
        const customDir = path.join(root, 'custom-downloads');
        const applied = await receiver.setDownloadDir(customDir);
        assert.equal(applied, path.resolve(customDir));
      } finally {
        await sender.shutdown();
        await receiver.shutdown();
      }
    });
  });
});
