import type { UpdateInfo } from '../types';

export const GITHUB_OWNER = 'bogdangotj';
export const GITHUB_REPO = 'BoomShare';
export const GITHUB_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`;
export const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

interface ParsedSemver {
  core: number[];
  prerelease: string[];
}

function parseSemver(version: string): ParsedSemver {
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

export function compareVersions(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  const coreLen = Math.max(left.core.length, right.core.length);
  for (let index = 0; index < coreLen; index += 1) {
    const diff = (left.core[index] || 0) - (right.core[index] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  const lp = left.prerelease;
  const rp = right.prerelease;
  if (lp.length === 0 && rp.length === 0) return 0;
  if (lp.length === 0) return 1;
  if (rp.length === 0) return -1;
  const preLen = Math.max(lp.length, rp.length);
  for (let index = 0; index < preLen; index += 1) {
    if (index >= lp.length) return -1;
    if (index >= rp.length) return 1;
    const la = lp[index];
    const ra = rp[index];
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

export function isNewerVersion(latest: string, current: string): boolean {
  return compareVersions(latest, current) > 0;
}

export function releaseAssetUrl(tag: string, fileName: string): string {
  return `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(fileName)}`;
}

function safeGithubUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return undefined;
    const host = parsed.hostname.toLowerCase();
    if (host === 'github.com' || host === 'objects.githubusercontent.com' || host === 'api.github.com') {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function buildUpdateInfo(currentVersion: string, latestVersion: string, url: string, downloadUrl?: string): UpdateInfo {
  return {
    available: Boolean(latestVersion) && isNewerVersion(latestVersion, currentVersion),
    currentVersion,
    latestVersion: latestVersion || currentVersion,
    url: safeGithubUrl(url) || GITHUB_URL,
    downloadUrl: safeGithubUrl(downloadUrl),
  };
}

/** Checks the latest GitHub release. `assetExt` picks the installable asset, e.g. ".apk". */
export async function checkGithubUpdate(currentVersion: string, assetExt: string): Promise<UpdateInfo> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 12000);
  try {
    let response: Response;
    try {
      response = await fetch(RELEASES_API_URL, {
        headers: { Accept: 'application/vnd.github+json' },
        signal: controller.signal,
        cache: 'no-store',
      });
    } catch {
      throw new Error('Нет связи с GitHub. Проверьте интернет.');
    }
    if (!response.ok) {
      throw new Error(response.status === 404 ? 'Релизы пока не опубликованы.' : `GitHub ответил ошибкой ${response.status}.`);
    }
    const release = (await response.json()) as {
      tag_name?: string;
      name?: string;
      html_url?: string;
      body?: string;
      published_at?: string;
      assets?: { name?: string; browser_download_url?: string }[];
    };
    const latestVersion = String(release.tag_name || release.name || '').replace(/^v/i, '');
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const asset = assets.find((item) => typeof item.name === 'string' && item.name.toLowerCase().endsWith(assetExt)) || null;
    return {
      available: Boolean(latestVersion) && isNewerVersion(latestVersion, currentVersion),
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      url: safeGithubUrl(release.html_url) || GITHUB_URL,
      downloadUrl: safeGithubUrl(asset?.browser_download_url),
      notes: typeof release.body === 'string' ? release.body : '',
      publishedAt: release.published_at,
    };
  } finally {
    window.clearTimeout(timer);
  }
}
