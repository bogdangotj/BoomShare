import type { UpdateInfo } from '../types';

export const GITHUB_OWNER = 'bogdangotj';
export const GITHUB_REPO = 'BoomShare';
export const GITHUB_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`;
export const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

function versionParts(version: string): number[] {
  return String(version || '')
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .map((part) => parseInt(part, 10) || 0);
}

export function isNewerVersion(latest: string, current: string): boolean {
  const left = versionParts(latest);
  const right = versionParts(current);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] || 0) - (right[index] || 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

export function releaseAssetUrl(tag: string, fileName: string): string {
  return `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(fileName)}`;
}

export function buildUpdateInfo(currentVersion: string, latestVersion: string, url: string, downloadUrl?: string): UpdateInfo {
  return {
    available: Boolean(latestVersion) && isNewerVersion(latestVersion, currentVersion),
    currentVersion,
    latestVersion: latestVersion || currentVersion,
    url,
    downloadUrl,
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
      url: release.html_url || GITHUB_URL,
      downloadUrl: asset?.browser_download_url,
      notes: typeof release.body === 'string' ? release.body : '',
      publishedAt: release.published_at,
    };
  } finally {
    window.clearTimeout(timer);
  }
}
