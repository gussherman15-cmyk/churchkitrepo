'use strict';

// MediaCue invokes locally installed tools directly. It never accepts CLI flags,
// credentials, cookie files, shell commands, or executable paths from the UI.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const JOB_ID = /^[a-f0-9-]{36}$/;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);
const FORMATS = new Set(['mp4', 'mp3']);
const QUALITIES = new Set(['720', '1080', '2160']);
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const BASE_ARGS = ['--ignore-config', '--no-plugin-dirs', '--no-remote-components', '--no-playlist', '--no-cache-dir', '--no-color', '--socket-timeout', '30', '--retries', '3', '--fragment-retries', '3'];
const STATUS_CACHE_MS = 5 * 60 * 1000;
const STATUS_FAILURE_CACHE_MS = 5000;
const MAX_ACTIVE = 20;

function mediaError(message, code = 'MEDIA_ERROR', httpStatus = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = httpStatus;
  return error;
}

function cleanText(value, max = 300) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
}

function validateVideoURL(input) {
  if (typeof input !== 'string' || input.length > 2048) throw mediaError('Enter a YouTube video URL.', 'MEDIA_URL');
  let url;
  try { url = new URL(input.trim()); } catch { throw mediaError('Enter a complete https:// YouTube video URL.', 'MEDIA_URL'); }
  const authority = input.trim().split('/')[2] || '';
  if (url.protocol !== 'https:' || !HOSTS.has(url.hostname) || url.username || url.password || url.port || authority.includes(':')) {
    throw mediaError('Use an HTTPS youtube.com or youtu.be video link without credentials or a port.', 'MEDIA_URL');
  }
  let id = '';
  if (url.hostname === 'youtu.be') {
    const match = /^\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname);
    id = match?.[1] || '';
  } else if (url.pathname === '/watch') {
    if (url.searchParams.getAll('v').length === 1) id = url.searchParams.get('v');
  } else {
    const match = /^\/(shorts|live|embed)\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname);
    id = match?.[2] || '';
  }
  if (!VIDEO_ID.test(id)) throw mediaError('Use a single YouTube video link. Channels and playlists are not supported.', 'MEDIA_URL');
  return `https://www.youtube.com/watch?v=${id}`;
}

function inside(directory, candidate) {
  const relative = path.relative(directory, candidate);
  return relative !== '' && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative);
}

function createMediaManager({ dataDir, mediaDir, toolsDir, onChange = () => {}, spawnImpl = spawn, nowImpl = Date.now }) {
  if (!dataDir || !mediaDir || !toolsDir) throw new TypeError('MediaCue requires dataDir, mediaDir and toolsDir.');
  dataDir = path.resolve(dataDir);
  mediaDir = path.resolve(mediaDir);
  toolsDir = path.resolve(toolsDir);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(mediaDir, { recursive: true });
  const mediaRoot = fs.realpathSync(mediaDir);
  const queuePath = path.join(dataDir, 'media-jobs.json');
  let jobs = [];
  let current = null;
  let shuttingDown = false;
  let pumping = false;
  let statusPending = null;
  let statusCache = null;
  let persistTimer = null;
  let recoveryWarning = null;
  const inspections = new Set();
  const dependencyChecks = new Set();

  function publicJob(job) {
    return {
      id: job.id, url: job.url, title: job.title, format: job.format, quality: job.quality,
      ...(job.batchId ? {batchId: job.batchId, batchIndex: job.batchIndex, batchSize: job.batchSize} : {}),
      status: job.status, progress: job.progress || 0, speed: job.speed || null, eta: job.eta ?? null,
      createdAt: job.createdAt, updatedAt: job.updatedAt, completedAt: job.completedAt || null,
      fileName: job.fileName || null, size: job.size || null, error: job.error || null,
      retryable: ['failed', 'cancelled', 'interrupted'].includes(job.status),
      log: Array.isArray(job.log) ? job.log.slice(-8) : []
    };
  }
  function list() {
    // Newest submissions first, preserving the pasted order inside each batch.
    const groups = [];
    for (const job of jobs) {
      if (!job.batchId || groups.at(-1)?.[0].batchId !== job.batchId) groups.push([]);
      groups.at(-1).push(publicJob(job));
    }
    return groups.reverse().flat();
  }
  function persist() {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = null;
    const temporary = `${queuePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ version: 1, jobs }, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(temporary, queuePath);
    } finally {
      try { fs.unlinkSync(temporary); } catch {}
    }
  }
  function emit() { try { onChange(list()); } catch {} }
  function changed(immediate = true) {
    if (immediate) persist();
    else if (!persistTimer) {
      persistTimer = setTimeout(() => { persistTimer = null; try { persist(); } catch (error) { recoveryWarning = `Could not save the media queue: ${cleanText(error.message)}`; emit(); } }, 750);
      persistTimer.unref?.();
    }
    emit();
  }
  function update(job, patch, immediate = true) {
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    changed(immediate);
  }
  function log(job, text) {
    const value = cleanText(text, 600);
    if (!value) return;
    job.log = [...(job.log || []), value].slice(-24);
  }

  if (fs.existsSync(queuePath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
      if (saved.version !== 1 || !Array.isArray(saved.jobs)) throw new Error('Unknown queue format.');
      jobs = saved.jobs.filter(job => job && JOB_ID.test(job.id) && FORMATS.has(job.format) && QUALITIES.has(job.quality)).slice(-500);
      for (const job of jobs) {
        job.title = cleanText(job.title || 'YouTube media');
        job.log = Array.isArray(job.log) ? job.log.map(value => cleanText(value, 600)).slice(-24) : [];
        if (!TERMINAL.has(job.status)) {
          job.status = 'interrupted';
          job.error = 'ChurchKit closed before this download finished. Use Retry to start a new download.';
          job.updatedAt = new Date().toISOString();
        }
      }
      persist();
    } catch (error) {
      const backup = `${queuePath}.recovery-${Date.now()}.json`;
      fs.copyFileSync(queuePath, backup);
      recoveryWarning = 'The saved media queue could not be read. A recovery copy was preserved; existing media files are unchanged.';
      jobs = [];
    }
  }

  function locate(name) {
    const names = process.platform === 'win32' ? [`${name}.exe`] : [name];
    const directories = [toolsDir, ...(process.env.PATH || '').split(path.delimiter).map(value => value.replace(/^"|"$/g, ''))];
    for (const directory of directories) {
      if (!directory || !path.isAbsolute(directory)) continue;
      for (const filename of names) {
        const candidate = path.join(directory, filename);
        try {
          if (!fs.statSync(candidate).isFile()) continue;
          fs.accessSync(candidate, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
          return candidate;
        } catch {}
      }
    }
    return null;
  }

  function executableSignature(executable) {
    if (!executable) return null;
    try {
      const stat = fs.statSync(executable);
      if (!stat.isFile()) return null;
      fs.accessSync(executable, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
      return [executable, fs.realpathSync(executable), stat.size, stat.mtimeMs, stat.ctimeMs, stat.dev, stat.ino, stat.mode];
    } catch { return null; }
  }

  function discoverTools(includeNode) {
    const paths = { ytDlp: locate('yt-dlp'), ffmpeg: locate('ffmpeg'), ffprobe: locate('ffprobe'), deno: locate('deno') };
    // --ffmpeg-location selects both programs from one directory. Check the
    // actual sibling that will be used, including it in cache invalidation.
    if (paths.ffmpeg && (!paths.ffprobe || path.dirname(paths.ffmpeg) !== path.dirname(paths.ffprobe))) {
      const sibling = path.join(path.dirname(paths.ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
      paths.ffprobe = executableSignature(sibling) ? sibling : null;
    }
    if (includeNode) paths.node = locate('node');
    return paths;
  }

  function capture(command, args, { timeout = 10000, maxBytes = 65536, registry } = {}) {
    return new Promise((resolve, reject) => {
      let child, timer, done = false, stdout = '', stderr = '', bytes = 0;
      const finish = (error, code) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        registry?.delete(child);
        if (error) reject(error);
        else if (code !== 0) reject(mediaError(cleanText(stderr || stdout || `Media tool exited with code ${code}.`, 1200), 'MEDIA_TOOL', 502));
        else resolve({ stdout, stderr });
      };
      try { child = spawnImpl(command, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], cwd: mediaDir }); }
      catch (error) { statusCache = null; finish(mediaError(`Could not start the media tool: ${cleanText(error.message)}`, 'MEDIA_TOOL', 503)); return; }
      registry?.add(child);
      child.stdout?.setEncoding?.('utf8');
      child.stderr?.setEncoding?.('utf8');
      timer = setTimeout(() => { child.kill(); finish(mediaError('The media tool timed out. Check your internet connection and try again.', 'MEDIA_TIMEOUT', 504)); }, timeout);
      timer.unref?.();
      const read = (which, chunk) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > maxBytes) { child.kill(); finish(mediaError('The media tool returned too much data.', 'MEDIA_OUTPUT', 502)); return; }
        if (which === 'stdout') stdout += chunk.toString('utf8'); else stderr += chunk.toString('utf8');
      };
      child.stdout?.on('data', chunk => read('stdout', chunk));
      child.stderr?.on('data', chunk => read('stderr', chunk));
      child.once('error', error => { statusCache = null; finish(mediaError(`Could not run the media tool: ${cleanText(error.message)}`, 'MEDIA_TOOL', 503)); });
      child.once('close', code => finish(null, code));
    });
  }

  async function probe(name, executable) {
    if (!executable) return { available: false, path: null, version: null };
    try {
      const args = ['ffmpeg', 'ffprobe'].includes(name) ? ['-version'] : ['--version'];
      const result = await capture(executable, args, { timeout: 6000, registry: dependencyChecks });
      const version = cleanText(result.stdout.split(/\r?\n/)[0] || result.stderr.split(/\r?\n/)[0], 250);
      return { available: true, path: executable, version };
    } catch (error) { return { available: false, path: executable, version: null, error: cleanText(error.message) }; }
  }

  async function status({ refresh = false } = {}) {
    if (shuttingDown) throw mediaError('MediaCue is shutting down.', 'MEDIA_CLOSED', 503);
    // Even an explicit refresh shares an already running check. Repeated UI
    // visits and inspect/enqueue/pump calls must not launch duplicate processes.
    if (statusPending) return structuredClone(await statusPending);
    const paths = discoverTools(statusCache?.needsNode || false);
    const signatures = Object.fromEntries(Object.entries(paths).map(([name, executable]) => [name, executableSignature(executable)]));
    const signature = JSON.stringify(signatures);
    const now = nowImpl();
    if (!refresh && statusCache && statusCache.signature === signature && now >= statusCache.checkedAt && now < statusCache.expiresAt) {
      return structuredClone({ ...statusCache.result, recoveryWarning });
    }
    statusPending = (async () => {
      const [ytDlp, ffmpeg, ffprobe, deno] = await Promise.all([
        probe('yt-dlp', paths.ytDlp), probe('ffmpeg', paths.ffmpeg), probe('ffprobe', paths.ffprobe), probe('deno', paths.deno)
      ]);
      if (shuttingDown) throw mediaError('MediaCue is shutting down.', 'MEDIA_CLOSED', 503);
      const meets = (tool, major, minor = 0) => {
        const match = /(?:^|\s)v?(\d+)\.(\d+)/.exec(tool.version || '');
        return tool.available && match && (+match[1] > major || (+match[1] === major && +match[2] >= minor));
      };
      const needsNode = !meets(deno, 2, 3);
      let javascript;
      if (!needsNode) {
        javascript = { ...deno, runtime: 'deno' };
        delete signatures.node;
      } else {
        // Bundled Deno normally handles this. Avoid searching PATH or starting
        // an unnecessary Node process unless Deno is missing or unsuitable.
        const nodePath = paths.node ?? locate('node');
        signatures.node = executableSignature(nodePath);
        const node = await probe('node', nodePath);
        javascript = meets(node, 22) ? { ...node, runtime: 'node' }
          : { available: false, path: null, version: null, runtime: null, error: 'Install Deno 2.3+ or Node.js 22+ for YouTube downloads.' };
      }
      if (shuttingDown) throw mediaError('MediaCue is shutting down.', 'MEDIA_CLOSED', 503);
      const result = { ready: !!(ytDlp.available && ffmpeg.available && ffprobe.available && javascript.available), dependencies: { ytDlp, ffmpeg, ffprobe, javascript }, mediaDir, toolsDir, recoveryWarning };
      const checkedAt = nowImpl();
      statusCache = { result, needsNode, signature: JSON.stringify(signatures), checkedAt, expiresAt: checkedAt + (result.ready ? STATUS_CACHE_MS : STATUS_FAILURE_CACHE_MS) };
      return result;
    })();
    try { return structuredClone(await statusPending); } finally { statusPending = null; }
  }

  function needDependencies(result, inspectOnly = false) {
    const required = inspectOnly ? ['ytDlp', 'javascript'] : ['ytDlp', 'ffmpeg', 'ffprobe', 'javascript'];
    const labels = { ytDlp: 'yt-dlp', ffmpeg: 'FFmpeg', ffprobe: 'ffprobe', javascript: 'Deno 2.3+ or Node.js 22+' };
    const missing = required.filter(key => !result.dependencies[key].available).map(key => labels[key]);
    if (missing.length) throw mediaError(`Install ${missing.join(', ')} in the tools folder or on PATH, then check again.`, 'MEDIA_DEPENDENCIES', 503);
  }
  function runtimeArgs(dependencies) {
    return ['--no-js-runtimes', '--js-runtimes', `${dependencies.javascript.runtime}:${dependencies.javascript.path}`];
  }

  async function inspect({ url } = {}) {
    if (shuttingDown) throw mediaError('MediaCue is shutting down.', 'MEDIA_CLOSED', 503);
    const canonical = validateVideoURL(url);
    const result = await status();
    needDependencies(result, true);
    if (shuttingDown) throw mediaError('MediaCue is shutting down.', 'MEDIA_CLOSED', 503);
    if (inspections.size >= 2) throw mediaError('Wait for the current video checks to finish.', 'MEDIA_BUSY', 409);
    const { stdout } = await capture(result.dependencies.ytDlp.path,
      [...BASE_ARGS, ...runtimeArgs(result.dependencies), '--dump-single-json', '--skip-download', '--', canonical],
      { timeout: 60000, maxBytes: 8 * 1024 * 1024, registry: inspections });
    let metadata;
    try { metadata = JSON.parse(stdout); } catch { throw mediaError('yt-dlp returned invalid video details. Update yt-dlp and try again.', 'MEDIA_METADATA', 502); }
    if (!metadata || metadata._type === 'playlist' || Array.isArray(metadata.entries) || !VIDEO_ID.test(metadata.id)) throw mediaError('Only individual YouTube videos are supported.', 'MEDIA_METADATA');
    if (metadata.is_live || metadata.live_status === 'is_upcoming') throw mediaError('Choose a finished video. Live and upcoming streams are not supported.', 'MEDIA_LIVE');
    let thumbnail = null;
    try {
      const thumb = new URL(metadata.thumbnail);
      if (thumb.protocol === 'https:' && (thumb.hostname === 'i.ytimg.com' || thumb.hostname.endsWith('.ytimg.com'))) thumbnail = thumb.href;
    } catch {}
    return {
      id: metadata.id, title: cleanText(metadata.title || 'YouTube media'),
      duration: Number.isFinite(metadata.duration) ? Math.max(0, metadata.duration) : null,
      channel: cleanText(metadata.channel || metadata.uploader, 200), thumbnail,
      url: canonical, availability: cleanText(metadata.availability || 'unknown', 80)
    };
  }

  function buildDownloadArgs(job, dependencies) {
    // Escaped literal percent signs prevent Windows profile names from becoming
    // yt-dlp output-template expressions. Titles never become shell commands.
    const output = path.join(mediaDir, `${job.id}-%(title).80s.%(ext)s`);
    const prefix = mediaDir.replace(/%/g, '%%');
    const escapedOutput = path.join(prefix, path.basename(output));
    const args = [...BASE_ARGS, ...runtimeArgs(dependencies), '--no-simulate', '--newline', '--progress', '--progress-delta', '0.5',
      '--no-overwrites', '--no-post-overwrites', '--restrict-filenames', '--windows-filenames', '--no-mtime',
      '--ffmpeg-location', path.dirname(dependencies.ffmpeg.path),
      '--match-filters', 'live_status!=is_live & live_status!=is_upcoming',
      '--output', escapedOutput,
      '--print', 'before_dl:CKTITLE:%(title)j', '--print', 'after_move:CKFILE:%(filepath)j',
      '--progress-template', 'download:CKPROGRESS:{"status":%(progress.status)j,"downloaded":%(progress.downloaded_bytes)j,"total":%(progress.total_bytes)j,"estimate":%(progress.total_bytes_estimate)j,"speed":%(progress.speed)j,"eta":%(progress.eta)j}',
      '--progress-template', 'postprocess:CKPROCESS:%(progress.status)j'];
    if (job.format === 'mp3') {
      args.push('--format', 'bestaudio/best', '--extract-audio', '--audio-format', 'mp3', '--audio-quality', '192K');
    } else {
      // Prefer H.264/AAC when available. Resolution is an upper bound; the
      // selected codecs remain source dependent, so do not promise H.264 at 4K.
      args.push('--format', `bestvideo[height<=${job.quality}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${job.quality}][ext=mp4]/bestvideo[height<=${job.quality}]+bestaudio/best[height<=${job.quality}]`,
        '--format-sort', 'vcodec:h264,acodec:aac', '--merge-output-format', 'mp4', '--remux-video', 'mp4');
    }
    args.push('--', job.url);
    return args;
  }

  function validCompletedFile(job, candidate) {
    if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) throw mediaError('The downloader did not return an absolute file path.', 'MEDIA_PATH', 502);
    const resolved = path.resolve(candidate);
    if (!inside(mediaRoot, resolved) || !path.basename(resolved).startsWith(job.id + '-') || path.extname(resolved).toLowerCase() !== '.' + job.format) {
      throw mediaError('The downloader returned an unexpected output path.', 'MEDIA_PATH', 502);
    }
    const real = fs.realpathSync(resolved);
    if (!inside(mediaRoot, real)) throw mediaError('The downloaded file is outside the media folder.', 'MEDIA_PATH', 502);
    const stat = fs.statSync(real);
    if (!stat.isFile() || stat.size < 1) throw mediaError('The downloaded file is missing or empty.', 'MEDIA_FILE', 404);
    return { filePath: real, fileName: path.basename(real), size: stat.size };
  }

  async function stopChild(child) {
    if (!child) return;
    // taskkill is called directly with a numeric PID: cancellation also stops
    // FFmpeg child processes on Windows instead of leaving them in the booth.
    if (process.platform === 'win32' && Number.isInteger(child.pid) && child.pid > 0) {
      try { await capture(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { timeout: 7000 }); return; } catch {}
    }
    try { child.kill('SIGTERM'); } catch {}
  }

  function run(job, dependencies) {
    return new Promise(resolve => {
      let child, finished = false, finalPath = null;
      const buffers = { stdout: '', stderr: '' };
      let activityTimer = null;
      const finish = (error, code) => {
        if (finished) return;
        finished = true;
        clearTimeout(activityTimer);
        for (const key of Object.keys(buffers)) if (buffers[key]) line(buffers[key]);
        if (current?.job === job) current = null;
        try {
          if (job.status === 'cancelled' || job.status === 'interrupted') { /* preserve the explicit stop reason */ }
          else if (error || code !== 0) {
            job.status = 'failed';
            job.error = cleanText(error?.message || job.log?.filter(value => /error|warning/i.test(value)).slice(-2).join(' ') || `Download failed (exit ${code}). Update yt-dlp or try another authorised video.`, 1200);
          } else {
            Object.assign(job, validCompletedFile(job, finalPath));
            job.status = 'completed'; job.progress = 100; job.error = null; job.completedAt = new Date().toISOString();
          }
        } catch (failure) { job.status = 'failed'; job.error = cleanText(failure.message, 1200); }
        job.speed = null; job.eta = null; job.updatedAt = new Date().toISOString();
        try { changed(); } catch (failure) { recoveryWarning = `Could not save the media queue: ${cleanText(failure.message)}`; emit(); }
        resolve();
      };
      const resetActivity = () => {
        clearTimeout(activityTimer);
        activityTimer = setTimeout(() => {
          job.error = 'The media tool produced no activity for 10 minutes. It was stopped; try again.';
          stopChild(child).finally(() => finish(new Error(job.error), null));
        }, 10 * 60 * 1000);
        activityTimer.unref?.();
      };
      const line = value => {
        try {
          if (value.startsWith('CKPROGRESS:')) {
            const progress = JSON.parse(value.slice('CKPROGRESS:'.length));
            const downloaded = Number(progress.downloaded), total = Number(progress.total) || Number(progress.estimate);
            const percent = Number.isFinite(total) && total > 0 && Number.isFinite(downloaded) ? Math.max(0, Math.min(99, downloaded * 100 / total)) : job.progress;
            if (job.status === 'running' || job.status === 'processing') update(job, { status: 'running', progress: Math.round(percent * 10) / 10,
              speed: Number.isFinite(Number(progress.speed)) && Number(progress.speed) > 0 ? Number(progress.speed) : null,
              eta: Number.isFinite(Number(progress.eta)) && progress.eta !== null ? Number(progress.eta) : null }, false);
          } else if (value.startsWith('CKPROCESS:')) {
            if (job.status === 'running') update(job, { status: 'processing', speed: null, eta: null }, false);
          } else if (value.startsWith('CKFILE:')) { finalPath = JSON.parse(value.slice('CKFILE:'.length)); }
          else if (value.startsWith('CKTITLE:')) { update(job, { title: cleanText(JSON.parse(value.slice('CKTITLE:'.length)), 300) }, false); }
          else log(job, value);
        } catch { log(job, value); }
      };
      const consume = (key, data) => {
        resetActivity();
        buffers[key] += data.toString('utf8');
        // Keep only a bounded unfinished line. Completed diagnostic lines are
        // also bounded by log(), regardless of how noisy a tool becomes.
        if (buffers[key].length > 65536) buffers[key] = buffers[key].slice(-65536);
        const pieces = buffers[key].split(/\r?\n|\r/);
        buffers[key] = pieces.pop();
        for (const value of pieces) line(value);
      };
      try {
        child = spawnImpl(dependencies.ytDlp.path, buildDownloadArgs(job, dependencies), {
          shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], cwd: mediaDir
        });
      } catch (error) { statusCache = null; finish(error, null); return; }
      current = { job, child };
      resetActivity();
      child.stdout?.setEncoding?.('utf8');
      child.stderr?.setEncoding?.('utf8');
      child.stdout?.on('data', data => consume('stdout', data));
      child.stderr?.on('data', data => consume('stderr', data));
      child.once('error', error => { statusCache = null; finish(error, null); });
      child.once('close', code => finish(null, code));
    });
  }

  async function pump() {
    if (pumping || shuttingDown) return;
    pumping = true;
    try {
      while (!shuttingDown) {
        const job = jobs.find(value => value.status === 'queued');
        if (!job) break;
        try {
          const result = await status();
          if (shuttingDown || job.status !== 'queued') continue;
          needDependencies(result);
          update(job, { status: 'running', error: null });
          await run(job, result.dependencies);
        } catch (error) {
          if (job.status !== 'cancelled' && job.status !== 'interrupted') {
            try { update(job, { status: 'failed', error: cleanText(error.message, 1200) }); } catch { emit(); }
          }
        }
      }
    } finally { pumping = false; }
  }

  async function appendQueue(items, {format = 'mp4', quality = '1080'}) {
    if (shuttingDown) throw mediaError('MediaCue is shutting down.', 'MEDIA_CLOSED', 503);
    if (!FORMATS.has(format)) throw mediaError('Choose MP4 video or MP3 audio.', 'MEDIA_FORMAT');
    if (!QUALITIES.has(String(quality))) throw mediaError('Choose 720p, 1080p or 2160p.', 'MEDIA_QUALITY');
    const result = await status();
    needDependencies(result);
    if (shuttingDown) throw mediaError('MediaCue is shutting down.', 'MEDIA_CLOSED', 503);

    // Check capacity after the last await and persist the entire batch once.
    // A concurrent request or failed disk write cannot leave a partial batch.
    const free = MAX_ACTIVE - jobs.filter(job => !TERMINAL.has(job.status)).length;
    if (items.length > free) {
      throw mediaError('The queue has room for ' + Math.max(0, free) + ' more. Finish or cancel downloads before adding ' + items.length + '.', 'MEDIA_QUEUE', 409);
    }
    const now = new Date().toISOString();
    const additions = items.map(item => ({
      ...item, id: crypto.randomUUID(), format, quality: String(quality),
      status: 'queued', progress: 0, createdAt: now, updatedAt: now, error: null, log: []
    }));
    const previous = jobs;
    let prune = previous.length + additions.length - 500;
    jobs = previous.filter(job => {
      if (prune > 0 && TERMINAL.has(job.status)) { prune--; return false; }
      return true;
    }).concat(additions);
    try { changed(); } catch (error) { jobs = previous; throw error; }
    setImmediate(() => { pump().catch(() => {}); });
    return additions.map(publicJob);
  }

  async function enqueue({url, title, ...options} = {}) {
    const item = {url: validateVideoURL(url), title: cleanText(title || 'YouTube media')};
    return (await appendQueue([item], options))[0];
  }

  async function enqueueBatch({urls, ...options} = {}) {
    if (!Array.isArray(urls)) throw mediaError('Enter one YouTube video link per line.', 'MEDIA_URL');
    const unique = new Set(), invalid = [];
    let count = 0;
    for (const [index, raw] of urls.entries()) {
      if (typeof raw === 'string' && !raw.trim()) continue;
      if (++count > MAX_ACTIVE) throw mediaError('Add up to 20 links per batch.', 'MEDIA_QUEUE');
      if (typeof raw !== 'string' || /\s/.test(raw.trim())) { invalid.push(index + 1); continue; }
      try { unique.add(validateVideoURL(raw)); }
      catch { invalid.push(index + 1); }
    }
    if (!count) throw mediaError('Paste at least one YouTube video link.', 'MEDIA_URL');
    if (invalid.length) throw mediaError('Check ' + (invalid.length === 1 ? 'line ' : 'lines ') + invalid.join(', ') +
      '. Use one individual HTTPS YouTube video link per line. Nothing was queued.', 'MEDIA_URL');
    const batchId = crypto.randomUUID();
    const items = Array.from(unique, (url, index) => ({
      url, title: 'YouTube video ' + url.slice(-11), batchId, batchIndex: index + 1, batchSize: unique.size
    }));
    return {jobs: await appendQueue(items, options), duplicates: count - unique.size};
  }

  async function cancel(id) {
    const job = jobs.find(value => value.id === id);
    if (!job) throw mediaError('Download not found.', 'MEDIA_NOT_FOUND', 404);
    if (TERMINAL.has(job.status)) return publicJob(job);
    update(job, { status: 'cancelled', error: 'Download cancelled. Partial files may remain in the media folder.', speed: null, eta: null });
    if (current?.job === job) await stopChild(current.child);
    return publicJob(job);
  }

  function resolveFile(id) {
    const job = jobs.find(value => value.id === id);
    if (!job || job.status !== 'completed') throw mediaError('A completed media file was not found.', 'MEDIA_NOT_FOUND', 404);
    try { return validCompletedFile(job, job.filePath).filePath; }
    catch (error) { if (error.code === 'ENOENT') throw mediaError('This file was moved or removed from the media folder.', 'MEDIA_FILE', 404); throw error; }
  }

  async function shutdown() {
    shuttingDown = true;
    statusCache = null;
    for (const job of jobs) if (!TERMINAL.has(job.status)) {
      job.status = 'interrupted'; job.error = 'ChurchKit closed before this download finished. Use Retry to start a new download.';
      job.updatedAt = new Date().toISOString();
    }
    changed();
    await Promise.all([current?.child, ...inspections, ...dependencyChecks].filter(Boolean).map(stopChild));
  }

  return { status, inspect, enqueue, enqueueBatch, list, cancel, resolveFile, shutdown };
}

module.exports = { createMediaManager, validateVideoURL };
