'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createMediaManager, validateVideoURL } = require('../server/media.cjs');

const URL = 'https://www.youtube.com/watch?v=YE7VzlLtp-4';

function fixture(t, handler = () => {}, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'churchkit-media-'));
  const dataDir = path.join(root, 'data');
  const mediaDir = path.join(root, 'media');
  const toolsDir = path.join(root, 'tools');
  fs.mkdirSync(toolsDir, { recursive: true });
  for (const name of ['yt-dlp', 'ffmpeg', 'ffprobe', 'deno', 'node']) {
    const file = path.join(toolsDir, name + (process.platform === 'win32' ? '.exe' : ''));
    fs.writeFileSync(file, 'test fixture');
    fs.chmodSync(file, 0o755);
  }
  const invocations = [];
  const downloads = [];
  let active = 0;
  let peak = 0;
  const spawnImpl = (command, args, spawnOptions) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.pid = undefined;
    let closed = false;
    child.end = code => {
      if (closed) return;
      closed = true;
      if (child.isDownload) active--;
      child.stdout.end(); child.stderr.end(); child.emit('close', code);
    };
    child.kill = () => { child.killed = true; setImmediate(() => child.end(null)); return true; };
    invocations.push({ command, args, options: spawnOptions, child });
    setImmediate(() => {
      const tool = path.basename(command).replace(/\.exe$/, '');
      if (args[0] === '--version' || args[0] === '-version') {
        if (options.deferProbes) return;
        child.stdout.write(options.versions?.[tool] || (tool === 'deno' ? 'deno 2.4.1\n' : tool === 'node' ? 'v24.0.0\n' : tool === 'yt-dlp' ? '2026.12.10\n' : `${tool} version 8.0\n`));
        child.end(options.probeExitCodes?.[tool] || 0);
      } else if (args.includes('--dump-single-json')) {
        handler({ kind: 'inspect', command, args, options: spawnOptions, child, root, mediaDir });
      } else {
        child.isDownload = true; active++; peak = Math.max(active, peak); downloads.push(child);
        handler({ kind: 'download', command, args, options: spawnOptions, child, root, mediaDir });
      }
    });
    return child;
  };
  const manager = createMediaManager({ dataDir, mediaDir, toolsDir, spawnImpl, ...(options.nowImpl ? { nowImpl: options.nowImpl } : {}) });
  t.after(async () => { await manager.shutdown(); await tick(); fs.rmSync(root, { recursive: true, force: true }); });
  return { manager, root, dataDir, mediaDir, toolsDir, invocations, downloads, get peak() { return peak; } };
}

function tick() { return new Promise(resolve => setImmediate(resolve)); }
function probeCalls(fixture) { return fixture.invocations.filter(call => ['--version', '-version'].includes(call.args[0])); }
function toolPath(fixture, name) { return path.join(fixture.toolsDir, name + (process.platform === 'win32' ? '.exe' : '')); }
async function waitFor(predicate, label = 'condition') {
  for (let i = 0; i < 200; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error(`Timed out waiting for ${label}`);
}

test('YouTube URLs are canonical single videos; commands, lookalike hosts and playlists are rejected', () => {
  assert.equal(validateVideoURL('https://youtu.be/YE7VzlLtp-4?si=tracking'), URL);
  assert.equal(validateVideoURL('https://music.youtube.com/watch?v=YE7VzlLtp-4&list=ignored'), URL);
  assert.equal(validateVideoURL('https://www.youtube.com/shorts/YE7VzlLtp-4'), URL);
  for (const value of [
    'http://youtube.com/watch?v=YE7VzlLtp-4', 'https://youtube.com.evil.test/watch?v=YE7VzlLtp-4',
    'https://youtube.com@evil.test/watch?v=YE7VzlLtp-4', 'https://user@youtube.com/watch?v=YE7VzlLtp-4',
    'https://youtube.com:443/watch?v=YE7VzlLtp-4', 'https://youtube.com/playlist?list=anything',
    'https://youtube.com/watch?v=YE7VzlLtp-4&v=xxxxxxxxxxx', 'https://youtu.be/YE7VzlLtp-4/extra',
    'file:///etc/passwd', '--exec calc.exe', 'https://youtube.com/watch?v=abc;calc.exe'
  ]) assert.throws(() => validateVideoURL(value), { code: 'MEDIA_URL' }, value);
});

test('status verifies each local executable and a supported JavaScript runtime', async t => {
  const { manager, invocations, mediaDir } = fixture(t);
  const result = await manager.status();
  assert.equal(result.ready, true);
  assert.equal(result.mediaDir, mediaDir);
  assert.equal(result.dependencies.javascript.runtime, 'deno');
  assert.equal(result.dependencies.ffprobe.available, true);
  for (const call of invocations) { assert.equal(call.options.shell, false); assert.equal(call.options.windowsHide, true); }
});

test('media creation performs no probes; unchanged status is cached without starting Node when Deno works', async t => {
  const f = fixture(t);
  assert.equal(f.invocations.length, 0);
  const first = await f.manager.status();
  assert.equal(probeCalls(f).length, 4);
  assert.ok(!probeCalls(f).some(call => /[/\\]node(?:\.exe)?$/.test(call.command)));
  first.dependencies.ytDlp.available = false;
  const second = await f.manager.status();
  assert.equal(second.ready, true);
  assert.equal(second.dependencies.ytDlp.available, true, 'callers cannot mutate the cached result');
  assert.equal(probeCalls(f).length, 4);
});

test('concurrent checks coalesce, while an explicit later refresh runs a fresh check', async t => {
  const f = fixture(t);
  const results = await Promise.all([f.manager.status(), f.manager.status(), f.manager.status({ refresh: true })]);
  assert.ok(results.every(value => value.ready));
  assert.equal(probeCalls(f).length, 4);
  await f.manager.status({ refresh: true });
  assert.equal(probeCalls(f).length, 8);
});

test('successful status is bounded to five minutes; unchanged failures are retried after five seconds', async t => {
  let now = 1000;
  const success = fixture(t, () => {}, { nowImpl: () => now });
  await success.manager.status(); now += 299999; await success.manager.status();
  assert.equal(probeCalls(success).length, 4);
  now += 1; await success.manager.status();
  assert.equal(probeCalls(success).length, 8);
  const options = { nowImpl: () => now, probeExitCodes: { 'yt-dlp': 1 } };
  const failure = fixture(t, () => {}, options);
  assert.equal((await failure.manager.status()).ready, false);
  options.probeExitCodes['yt-dlp'] = 0;
  now += 4999;
  assert.equal((await failure.manager.status()).ready, false);
  assert.equal(probeCalls(failure).length, 4);
  now += 1;
  assert.equal((await failure.manager.status()).ready, true);
  assert.equal(probeCalls(failure).length, 8);
});

test('changed, missing and restored executable files invalidate a cached dependency check immediately', async t => {
  const f = fixture(t);
  await f.manager.status();
  fs.appendFileSync(toolPath(f, 'ffmpeg'), ' updated binary');
  await f.manager.status();
  assert.equal(probeCalls(f).length, 8);
  const removed = toolPath(f, 'yt-dlp');
  fs.unlinkSync(removed);
  const missing = await f.manager.status();
  assert.notEqual(missing.dependencies.ytDlp.path, removed);
  assert.ok(probeCalls(f).length > 8);
  if (!missing.dependencies.ytDlp.path) assert.equal(missing.ready, false);
  const beforeRestore = probeCalls(f).length;
  fs.writeFileSync(removed, 'replacement yt-dlp');fs.chmodSync(removed, 0o755);
  const restored = await f.manager.status();
  assert.equal(restored.dependencies.ytDlp.path, removed);
  assert.equal(restored.ready, true);
  assert.ok(probeCalls(f).length > beforeRestore);
});

test('an unsuitable Deno falls back to Node and an updated Deno regains preference', async t => {
  const options = { versions: { deno: 'deno 1.0.0\n' } };
  const f = fixture(t, () => {}, options);
  const first = await f.manager.status();
  assert.equal(first.dependencies.javascript.runtime, 'node');
  assert.equal(probeCalls(f).length, 5);
  await f.manager.status();
  assert.equal(probeCalls(f).length, 5);
  options.versions.deno = 'deno 2.5.0\n';
  fs.appendFileSync(toolPath(f, 'deno'), ' updated');
  const updated = await f.manager.status();
  assert.equal(updated.dependencies.javascript.runtime, 'deno');
  assert.equal(probeCalls(f).length, 9);
  await f.manager.status();
  assert.equal(probeCalls(f).length, 9);
});

test('inspection, enqueue and queue execution reuse validated unchanged tool versions', async t => {
  const f = fixture(t, ({ kind, child }) => {
    if (kind === 'inspect') { child.stdout.write(JSON.stringify({ id: 'YE7VzlLtp-4', title: 'Test clip' })); child.end(0); }
  });
  await f.manager.status();
  await f.manager.inspect({ url: URL });
  await f.manager.enqueue({ url: URL });
  await waitFor(() => f.downloads.length === 1);
  assert.equal(probeCalls(f).length, 4, 'download work must not repeat every dependency version probe');
});

test('a failed actual process launch is surfaced and invalidates the cached readiness check', async t => {
  const f = fixture(t, ({ kind, child }) => {
    if (kind === 'download') { child.emit('error', Object.assign(new Error('Executable disappeared before launch'), { code: 'ENOENT' })); child.end(1); }
  });
  await f.manager.enqueue({ url: URL });
  await waitFor(() => f.manager.list()[0]?.status === 'failed');
  assert.match(f.manager.list()[0].error, /disappeared/);
  assert.equal(probeCalls(f).length, 4);
  await f.manager.status();
  assert.equal(probeCalls(f).length, 8);
});

test('shutdown stops in-flight version checks and prevents cached readiness from being reused', async t => {
  const f = fixture(t, () => {}, { deferProbes: true });
  const pending = assert.rejects(f.manager.status(), { code: 'MEDIA_CLOSED' });
  await waitFor(() => probeCalls(f).length === 4);
  await f.manager.shutdown();
  await pending;
  assert.ok(probeCalls(f).every(call => call.child.killed));
  await assert.rejects(f.manager.status(), { code: 'MEDIA_CLOSED' });
  assert.equal(probeCalls(f).length, 4);
});

test('inspect uses explicit JSON output and filters metadata before returning it', async t => {
  const { manager, invocations } = fixture(t, ({ kind, child }) => {
    assert.equal(kind, 'inspect');
    child.stdout.write(JSON.stringify({ id: 'YE7VzlLtp-4', title: 'Church film', duration: 92, uploader: 'Our church', thumbnail: 'https://i.ytimg.com/vi/YE7VzlLtp-4/hqdefault.jpg', availability: 'public' }));
    child.end(0);
  });
  assert.deepEqual(await manager.inspect({ url: URL }), {
    id: 'YE7VzlLtp-4', title: 'Church film', duration: 92, channel: 'Our church',
    thumbnail: 'https://i.ytimg.com/vi/YE7VzlLtp-4/hqdefault.jpg', url: URL, availability: 'public'
  });
  const args = invocations.find(call => call.args.includes('--dump-single-json')).args;
  assert.ok(args.includes('--ignore-config')); assert.ok(args.includes('--no-plugin-dirs'));
  assert.ok(args.includes('--skip-download')); assert.deepEqual(args.slice(-2), ['--', URL]);
});

test('inspect refuses playlists and live streams even when a tool returns them for a video URL', async t => {
  let payload = { _type: 'playlist', entries: [] };
  const { manager } = fixture(t, ({ child }) => { child.stdout.write(JSON.stringify(payload)); child.end(0); });
  await assert.rejects(manager.inspect({ url: URL }), { code: 'MEDIA_METADATA' });
  payload = { id: 'YE7VzlLtp-4', title: 'Live service', is_live: true };
  await assert.rejects(manager.inspect({ url: URL }), { code: 'MEDIA_LIVE' });
});

test('queue runs one download at a time, parses progress, verifies files, and persists completed jobs', async t => {
  const f = fixture(t);
  const first = await f.manager.enqueue({ url: URL, format: 'mp4', quality: '1080', title: 'First' });
  const second = await f.manager.enqueue({ url: URL, format: 'mp3', quality: '720', title: 'Second' });
  await waitFor(() => f.downloads.length === 1, 'first download');
  const download = f.downloads[0];
  download.stdout.write('CKPROGRESS:{"status":"downloading","downloaded":50,"total":100,"estimate":null,"speed":10,"eta":5}\n');
  assert.equal(f.manager.list().find(job => job.id === first.id).progress, 50);
  const firstPath = path.join(f.mediaDir, first.id + '-Church_film.mp4');
  fs.writeFileSync(firstPath, 'media fixture');
  download.stdout.write('CKTITLE:"Our church film"\nCKFILE:' + JSON.stringify(firstPath) + '\n');
  download.end(0);
  await waitFor(() => f.downloads.length === 2, 'second download');
  assert.equal(f.manager.resolveFile(first.id), firstPath);
  assert.equal(f.manager.list().find(job => job.id === first.id).title, 'Our church film');
  assert.equal(f.peak, 1);
  const secondPath = path.join(f.mediaDir, second.id + '-Music.mp3');
  fs.writeFileSync(secondPath, 'audio fixture');
  f.downloads[1].stdout.write('CKFILE:' + JSON.stringify(secondPath) + '\n');
  f.downloads[1].end(0);
  await waitFor(() => f.manager.list().every(job => job.status === 'completed'), 'completed jobs');
  assert.equal(f.manager.resolveFile(second.id), secondPath);
  const saved = JSON.parse(fs.readFileSync(path.join(f.dataDir, 'media-jobs.json'), 'utf8'));
  assert.equal(saved.jobs.length, 2);
  assert.ok(saved.jobs.every(job => job.status === 'completed' && job.progress === 100));
  const calls = f.invocations.filter(call => call.args.includes('--no-simulate'));
  assert.ok(calls[0].args.includes('--merge-output-format'));
  assert.ok(calls[1].args.includes('--extract-audio'));
  assert.ok(calls.every(call => call.args.includes('--no-overwrites') && call.args.includes('--windows-filenames')));
  assert.ok(!calls.some(call => call.args.includes('--exec') || call.args.includes('--cookies')));
});

test('batch validates every row before running a tool or adding work', async t => {
  const f = fixture(t);
  for (const urls of [[], ['  '], [null], URL, [URL + ' ' + URL]]) {
    await assert.rejects(f.manager.enqueueBatch({urls}), {code: 'MEDIA_URL'});
  }
  await assert.rejects(f.manager.enqueueBatch({urls: [URL, 'bad', '', 'https://youtube.com/playlist?list=abc']}), /lines 2, 4/);
  await assert.rejects(f.manager.enqueueBatch({urls: Array(21).fill(URL)}), /20 links/);
  await assert.rejects(f.manager.enqueueBatch({urls: [URL], quality: '1080p'}), {code: 'MEDIA_QUALITY'});
  await assert.rejects(f.manager.enqueueBatch({urls: [URL], format: '--exec'}), {code: 'MEDIA_FORMAT'});
  assert.deepEqual(f.manager.list(), []);
  assert.deepEqual(f.invocations, []);
});

test('batch skips duplicate IDs, runs sequentially and continues after a failed item', async t => {
  const f = fixture(t);
  const urls = ['  ' + URL, '', 'https://youtu.be/YE7VzlLtp-4?si=test', 'https://youtu.be/abcdefghijk', 'https://youtu.be/zzzzzzzzzzz'];
  const {jobs, duplicates} = await f.manager.enqueueBatch({urls, format: 'mp3', quality: '720'});
  assert.equal(duplicates, 1);
  assert.equal(jobs.length, 3);
  assert.ok(jobs.every(j => j.format === 'mp3' && j.batchSize === 3 && j.batchId === jobs[0].batchId));
  assert.deepEqual(f.manager.list().map(j => j.batchIndex), [1, 2, 3]);
  assert.deepEqual(jobs.map(j => j.url.slice(-11)), ['YE7VzlLtp-4','abcdefghijk','zzzzzzzzzzz']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dataDir,'media-jobs.json'))).jobs.length, 3);
  await waitFor(() => f.downloads.length === 1);
  await f.manager.cancel(jobs[2].id);
  f.downloads[0].end(1);
  await waitFor(() => f.downloads.length === 2);
  const file = path.join(f.mediaDir, jobs[1].id + '-Song.mp3');
  fs.writeFileSync(file, 'audio test fixture');
  f.downloads[1].stdout.write('CKFILE:' + JSON.stringify(file) + '\n');
  f.downloads[1].end(0);
  await waitFor(() => f.manager.list()[1].status === 'completed');
  assert.deepEqual(f.manager.list().map(j => j.status), ['failed', 'completed', 'cancelled']);
  assert.equal(f.peak, 1);
  const calls = f.invocations.filter(item => item.args.includes('--no-simulate'));
  assert.deepEqual(calls.map(item => item.args.at(-1)), jobs.slice(0, 2).map(j => j.url));
  assert.ok(calls.every(c => c.args.includes('--extract-audio') && c.args.includes('--no-playlist') && !c.options.shell));
});

test('batch capacity is shared with single jobs and concurrent requests are atomic', async t => {
  const f = fixture(t);
  const urls = Array.from({length: 10}, (_, i) => 'https://youtu.be/' + String(i).padStart(11, '0'));
  const first = await f.manager.enqueue({url: URL});
  const results = await Promise.allSettled([f.manager.enqueueBatch({urls}), f.manager.enqueueBatch({urls})]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'MEDIA_QUEUE');
  assert.equal(f.manager.list().length, 11);
  assert.equal(f.manager.list().at(-1).id, first.id);
  await f.manager.enqueueBatch({urls: urls.slice(0,9)});
  await assert.rejects(f.manager.enqueue({url: URL}), {code: 'MEDIA_QUEUE'});
  assert.equal(f.manager.list().length, 20);
});

test('failed queue persistence rolls back the whole new batch', async t => {
  const f = fixture(t);
  const queuePath = path.join(f.dataDir, 'media-jobs.json');
  fs.mkdirSync(queuePath);
  try {
    await assert.rejects(f.manager.enqueueBatch({urls: [URL, 'https://youtu.be/abcdefghijk']}));
    assert.deepEqual(f.manager.list(), []);
    await tick();
    assert.equal(f.downloads.length, 0);
  } finally { fs.rmdirSync(queuePath); }
});

test('untrusted titles never enter executable arguments, and format or quality flags are rejected', async t => {
  const f = fixture(t);
  await assert.rejects(f.manager.enqueue({ url: URL, format: 'mp4 --exec calc.exe' }), { code: 'MEDIA_FORMAT' });
  await assert.rejects(f.manager.enqueue({ url: URL, quality: '1080];evil' }), { code: 'MEDIA_QUALITY' });
  await f.manager.enqueue({ url: URL, title: '$(cat secret) & calc.exe %USERPROFILE%' });
  await waitFor(() => f.downloads.length === 1);
  const call = f.invocations.find(item => item.args.includes('--no-simulate'));
  assert.ok(call.args.every(arg => !arg.includes('calc.exe') && !arg.includes('cat secret')));
  assert.equal(call.options.shell, false);
});

test('cancelled queued work never starts; cancelling active work ends that process', async t => {
  const f = fixture(t);
  const first = await f.manager.enqueue({ url: URL });
  const second = await f.manager.enqueue({ url: URL });
  await waitFor(() => f.downloads.length === 1);
  assert.equal((await f.manager.cancel(second.id)).status, 'cancelled');
  assert.equal((await f.manager.cancel(first.id)).status, 'cancelled');
  await tick(); await tick();
  assert.equal(f.downloads.length, 1);
  assert.ok(f.manager.list().every(job => job.status === 'cancelled'));
});

test('a successful process cannot publish an external or missing output file', async t => {
  const f = fixture(t);
  const job = await f.manager.enqueue({ url: URL });
  await waitFor(() => f.downloads.length === 1);
  const outside = path.join(f.root, job.id + '-wrong.mp4');
  fs.writeFileSync(outside, 'not in media');
  f.downloads[0].stdout.write('CKFILE:' + JSON.stringify(outside) + '\n');
  f.downloads[0].end(0);
  await waitFor(() => f.manager.list()[0].status === 'failed');
  assert.match(f.manager.list()[0].error, /unexpected output path/);
  assert.throws(() => f.manager.resolveFile(job.id), { code: 'MEDIA_NOT_FOUND' });
});

test('a failed download reports the tool error and never masquerades as complete', async t => {
  const f = fixture(t);
  const job = await f.manager.enqueue({ url: URL });
  await waitFor(() => f.downloads.length === 1);
  f.downloads[0].stderr.write('ERROR: Video unavailable\n');
  f.downloads[0].end(1);
  await waitFor(() => f.manager.list()[0].status === 'failed');
  assert.match(f.manager.list()[0].error, /Video unavailable/);
  assert.equal(f.manager.list()[0].retryable, true);
  assert.throws(() => f.manager.resolveFile(job.id));
});

test('an interrupted queue is recovered without restarting any downloads', async t => {
  const f = fixture(t);
  const job = await f.manager.enqueue({ url: URL });
  await waitFor(() => f.downloads.length === 1);
  await f.manager.shutdown();
  await tick();
  const restored = createMediaManager({ dataDir: f.dataDir, mediaDir: f.mediaDir, toolsDir: f.toolsDir,
    spawnImpl: () => { throw new Error('Recovery must not start external programs.'); } });
  assert.equal(restored.list()[0].id, job.id);
  assert.equal(restored.list()[0].status, 'interrupted');
  assert.equal(restored.list()[0].retryable, true);
  await restored.shutdown();
});

test('corrupt state is preserved as a recovery copy', async t => {
  const f = fixture(t);
  await f.manager.shutdown();
  fs.writeFileSync(path.join(f.dataDir, 'media-jobs.json'), '{bad json');
  const recovered = createMediaManager({ dataDir: f.dataDir, mediaDir: f.mediaDir, toolsDir: f.toolsDir });
  assert.equal(recovered.list().length, 0);
  assert.ok(fs.readdirSync(f.dataDir).some(name => name.includes('.recovery-')));
  await recovered.shutdown();
});
