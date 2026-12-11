'use strict';

// Public GitHub Releases are a delivery channel. The independent pinned-key
// verifier in core.cjs decides whether a downloaded application may be staged.
const API_HOST = 'api.github.com';
const DOWNLOAD_HOSTS = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com']);
const MAX_API_BYTES = 2 * 1024 * 1024;
const MAX_UPDATE_BYTES = 65 * 1024 * 1024;

function failure(message, code = 'UPDATE_NETWORK') {
  return Object.assign(new Error(message), {code});
}

function parseRepository(input) {
  let value = String(input ?? '').trim();
  if (!value) return '';
  if (/^https:\/\//i.test(value)) {
    let url; try { url = new URL(value); } catch { throw failure('Enter a GitHub repository as owner/repository.', 'UPDATE_REPOSITORY'); }
    if (url.hostname !== 'github.com' || url.username || url.password || url.port || url.search || url.hash) throw failure('Use a public github.com repository URL.', 'UPDATE_REPOSITORY');
    value = url.pathname.replace(/^\/+|\/+$/g, '');
  }
  value = value.replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value)) throw failure('Enter a GitHub repository as owner/repository.', 'UPDATE_REPOSITORY');
  return value;
}

function versionParts(value) {
  const match = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.exec(String(value));
  if (!match) throw failure('The release has an unsupported version number.', 'UPDATE_VERSION');
  return match.slice(1).map(Number);
}

function compareVersions(a, b) {
  const left = versionParts(a), right = versionParts(b);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  return 0;
}

function safeURL(value, kind) {
  let url; try { url = new URL(value); } catch { throw failure('GitHub returned an invalid update address.'); }
  const allowed = kind === 'api' ? url.hostname === API_HOST : DOWNLOAD_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' || !allowed || url.username || url.password || url.port || url.hash) throw failure('The update address is outside the approved GitHub hosts.', 'UPDATE_HOST');
  return url;
}

async function readLimited(response, maximum) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maximum) {
    await response.body?.cancel().catch(() => {});
    throw failure('The update response is larger than allowed.', 'UPDATE_SIZE');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader(), chunks = []; let length = 0;
  try {
    while (true) {
      const {done, value} = await reader.read(); if (done) break;
      length += value.byteLength;
      if (length > maximum) { await reader.cancel(); throw failure('The update response is larger than allowed.', 'UPDATE_SIZE'); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, length);
}

function validateAssetURL(value, repository, tag, filename) {
  const url = safeURL(value, 'download');
  if (url.hostname !== 'github.com' || url.search) throw failure('The release asset must belong to the configured GitHub repository.', 'UPDATE_ASSET');
  let parts; try { parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent); } catch { throw failure('The release asset path is invalid.', 'UPDATE_ASSET'); }
  const [owner, repo] = repository.split('/');
  if (parts.length !== 6 || parts[0].toLowerCase() !== owner.toLowerCase() || parts[1].toLowerCase() !== repo.toLowerCase() || parts[2] !== 'releases' || parts[3] !== 'download' || parts[4] !== tag || parts[5] !== filename) throw failure('The release asset does not match this repository and version.', 'UPDATE_ASSET');
  return url.href;
}

function createGitHubClient({fetchImpl = globalThis.fetch, now = () => new Date().toISOString(), timeoutMs = 60000} = {}) {
  async function get(url, kind, limit) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs); timer.unref?.();
    try {
      let address = safeURL(url, kind);
      for (let redirects = 0; redirects <= 3; redirects++) {
        const response = await fetchImpl(address.href, {method:'GET', redirect:'manual', signal:controller.signal, headers:{'User-Agent':'ChurchKit-Updater/1', Accept:kind === 'api' ? 'application/vnd.github+json' : 'application/octet-stream', ...(kind === 'api' ? {'X-GitHub-Api-Version':'2022-11-28'} : {})}});
        if ([301,302,303,307,308].includes(response.status)) {
          const location = response.headers.get('location'); await response.body?.cancel().catch(() => {});
          if (!location || redirects === 3) throw failure('GitHub redirected the update too many times.');
          address = safeURL(new URL(location, address).href, kind); continue;
        }
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          if (response.status === 404) throw failure('No published release was found. Check the public repository name and publish a release first.', 'UPDATE_NOT_FOUND');
          if (response.status === 403 || response.status === 429) throw failure('GitHub has temporarily limited update requests. Try again later.', 'UPDATE_RATE_LIMIT');
          throw failure('GitHub could not provide the update (HTTP ' + response.status + ').');
        }
        return await readLimited(response, limit);
      }
      throw failure('The update could not be downloaded.');
    } catch (error) {
      if (controller.signal.aborted || error.name === 'AbortError') throw failure('The update request timed out. Check your connection and try again.', 'UPDATE_TIMEOUT');
      if (error.code?.startsWith('UPDATE_')) throw error;
      throw failure('Could not reach GitHub. Check your connection and try again.');
    } finally { clearTimeout(timer); }
  }

  async function check(repository, currentVersion) {
    repository = parseRepository(repository);
    if (!repository) throw failure('Set the public GitHub repository first.', 'UPDATE_REPOSITORY');
    const bytes = await get('https://api.github.com/repos/' + repository + '/releases/latest', 'api', MAX_API_BYTES);
    let release; try { release = JSON.parse(bytes.toString('utf8')); } catch { throw failure('GitHub returned an unreadable release.'); }
    if (!release || release.draft || release.prerelease || typeof release.tag_name !== 'string') throw failure('A published stable release is required.', 'UPDATE_RELEASE');
    const version = release.tag_name.replace(/^v/, '');
    const newer = compareVersions(version, currentVersion) > 0;
    const result = {status:newer ? 'available' : 'current', version, releaseNotes:typeof release.body === 'string' ? release.body.slice(0,16000) : '', lastChecked:now(), repository};
    if (!newer) return result;
    const filename = 'ChurchKit-' + version + '.churchkit-update';
    const assets = Array.isArray(release.assets) ? release.assets.filter(asset => asset?.name === filename && asset.state === 'uploaded') : [];
    if (assets.length !== 1) throw failure('This release has no compatible small update file. Its publisher must attach ' + filename + '.', 'UPDATE_ASSET');
    const asset = assets[0];
    if (!Number.isSafeInteger(asset.size) || asset.size < 100 || asset.size > MAX_UPDATE_BYTES) throw failure('The release update size is invalid.', 'UPDATE_SIZE');
    const url = validateAssetURL(asset.browser_download_url, repository, release.tag_name, filename);
    return {...result, downloadBytes:asset.size, asset:{url, filename, size:asset.size, tag:release.tag_name}};
  }

  async function download(release) {
    if (release?.status !== 'available' || !release.asset) throw failure('Check for an available update first.', 'UPDATE_NOT_READY');
    const repository = parseRepository(release.repository);
    const filename = 'ChurchKit-' + release.version + '.churchkit-update';
    if (release.asset.filename !== filename || !Number.isSafeInteger(release.asset.size) || release.asset.size < 100 || release.asset.size > MAX_UPDATE_BYTES) throw failure('The selected update is invalid.', 'UPDATE_ASSET');
    const url = validateAssetURL(release.asset.url, repository, release.asset.tag, filename);
    const buffer = await get(url, 'download', release.asset.size);
    if (buffer.length !== release.asset.size) throw failure('The update download was incomplete. Try again.', 'UPDATE_SIZE');
    return {buffer, filename};
  }

  return {check, download};
}

module.exports = {parseRepository, compareVersions, createGitHubClient, MAX_UPDATE_BYTES};
