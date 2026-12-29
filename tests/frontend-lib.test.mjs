import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBytes,
  formatSpeed,
  formatPercent,
  dayLabel,
  fileIcon,
  guessMime,
  plural,
  isHexColor,
  isLightColor,
  sanitizeErrorMessage,
} from '../src/lib/format.ts';
import {
  compareVersions,
  isNewerVersion,
  releaseAssetUrl,
  buildUpdateInfo,
  GITHUB_URL,
} from '../src/lib/updates.ts';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

describe('src/lib/format.ts', () => {
  test('formatBytes, formatSpeed, and formatPercent', () => {
    assert.equal(formatBytes(0), '0 Б');
    assert.equal(formatBytes(-5), '0 Б');
    assert.equal(formatBytes(NaN), '0 Б');
    assert.equal(formatBytes(512), '512 Б');
    assert.match(formatBytes(1536), /1,5\sКБ/);
    assert.equal(formatSpeed(0), '—');
    assert.match(formatSpeed(1024 * 1024), /1,0\sМБ\/с/);
    assert.equal(formatPercent(0, 0), 0);
    assert.equal(formatPercent(50, 200), 25);
    assert.equal(formatPercent(300, 100), 100);
  });

  test('dayLabel, fileIcon, guessMime, plural, color helpers', () => {
    const now = Date.now();
    assert.equal(dayLabel(now), 'Сегодня');
    assert.equal(dayLabel(now - 86_400_000), 'Вчера');
    assert.match(dayLabel(new Date(2024, 0, 15).getTime()), /2024/);

    assert.equal(fileIcon('', 'photo.avif'), 'image');
    assert.equal(fileIcon('', 'main.ts'), 'code');
    assert.equal(fileIcon('', 'app.apk'), 'android');
    assert.equal(fileIcon('', 'archive.tar.gz'), 'folder_zip');
    assert.equal(guessMime('video.avi'), 'video/x-msvideo');
    assert.equal(guessMime('data.xml'), 'application/xml');

    assert.equal(plural(0, 'файл', 'файла', 'файлов'), 'файлов');
    assert.equal(plural(1, 'файл', 'файла', 'файлов'), 'файл');
    assert.equal(plural(2, 'файл', 'файла', 'файлов'), 'файла');
    assert.equal(plural(11, 'файл', 'файла', 'файлов'), 'файлов');
    assert.equal(plural(21, 'файл', 'файла', 'файлов'), 'файл');
    assert.equal(plural(-2, 'файл', 'файла', 'файлов'), 'файла');

    assert.equal(isHexColor('#a1b2c3'), true);
    assert.equal(isHexColor('#xyz'), false);
    assert.equal(isLightColor('#FFFFFF'), true);
    assert.equal(isLightColor('#000000'), false);
    assert.equal(sanitizeErrorMessage(new Error('boom')), 'boom');
    assert.equal(sanitizeErrorMessage('oops'), 'oops');
    assert.equal(sanitizeErrorMessage(null), 'Неизвестная ошибка');
  });
});

describe('src/lib/updates.ts', () => {
  test('semver comparison and URL sanitization', () => {
    assert.equal(compareVersions('1.2.3-beta.1', '1.2.3'), -1);
    assert.equal(isNewerVersion('1.2.3', '1.2.3-beta.1'), true);
    assert.equal(isNewerVersion('1.2.3-beta.1', '1.2.3'), false);
    assert.equal(isNewerVersion('1.2.3-rc.10', '1.2.3-rc.2'), true);
    assert.match(releaseAssetUrl('v1.2.3', 'BoomShare-1.2.3-release.apk'), /\/v1\.2\.3\/BoomShare-1\.2\.3-release\.apk$/);

    const safe = buildUpdateInfo('1.2.2', '1.2.3', 'https://evil.example/phish', 'https://user:pass@github.com/a.apk');
    assert.equal(safe.available, true);
    assert.equal(safe.url, GITHUB_URL);
    assert.equal(safe.downloadUrl, undefined);

    const valid = buildUpdateInfo(
      '1.2.2',
      '1.3.0',
      'https://github.com/bogdangotj/BoomShare/releases/tag/v1.3.0',
      'https://github.com/bogdangotj/BoomShare/releases/download/v1.3.0/BoomShare-1.3.0-release.apk',
    );
    assert.equal(valid.url, 'https://github.com/bogdangotj/BoomShare/releases/tag/v1.3.0');
    assert.ok(valid.downloadUrl?.startsWith('https://github.com/'));
  });
});

describe('src/lib/storage.ts', () => {
  test('loadSettings and loadHistory sanitize corrupted localStorage values', async () => {
    globalThis.localStorage = createMemoryStorage({
      'boomshare.settings.v1': JSON.stringify({
        deviceName: 'x'.repeat(100),
        themeMode: 'invalid',
        seedColor: 'red',
        useDynamicColor: 'yes',
        receiveOn: 1,
        autoAccept: true,
        autoReceive: false,
      }),
      'boomshare.history.v1': JSON.stringify([
        null,
        { id: '', fileName: 'bad' },
        { id: 'ok-1', fileName: 'report.pdf', direction: 'bogus', transport: 'bt', status: 'bogus', fileSize: -10, timestamp: 'bad' },
      ]),
    });

    const { loadSettings, loadHistory, DEFAULT_SEED } = await import('../src/lib/storage.ts');
    const settings = loadSettings();
    assert.equal(settings.deviceName.length, 40);
    assert.equal(settings.themeMode, 'system');
    assert.equal(settings.seedColor, DEFAULT_SEED);
    assert.equal(settings.useDynamicColor, true);
    assert.equal(settings.receiveOn, false);
    assert.equal(settings.autoAccept, true);

    const history = loadHistory();
    assert.equal(history.length, 1);
    assert.equal(history[0].id, 'ok-1');
    assert.equal(history[0].direction, 'receive');
    assert.equal(history[0].transport, 'wifi');
    assert.equal(history[0].status, 'done');
    assert.equal(history[0].fileSize, 0);
    assert.ok(history[0].timestamp > 0);
    assert.equal(history[0].peerName, 'Устройство');
  });
});
