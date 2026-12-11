'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {EventEmitter} = require('node:events');
const {PassThrough} = require('node:stream');
const {createChromeSpeechLauncher, MIN_CHROME_MAJOR} = require('../desktop/chrome-speech.cjs');

const ORIGIN = 'http://127.0.0.1:47821';
const TOKEN = 'a'.repeat(64);
const URL = ORIGIN + '/speech-helper#' + TOKEN;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const ALTERNATE = 'D:\\Church tools\\Google Chrome\\chrome.exe';

function fixture(t, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churchkit-chrome-launcher-'));
  const calls = [], events = [], children = [], files = new Map();
  const state = {metadata: {productName: 'Google Chrome', originalFilename: 'chrome.exe', companyName: 'Google LLC', major: 135, version: '135.0.7049.0'},
    chromeError: null, chromeExit: undefined, metadataError: null, focused: true, gracefulExit: true, forceExit: true, taskkillError: null, nextPID: 4100};
  if (options.chrome !== false) files.set(CHROME, {size: 1000, mtimeMs: 1});
  function statSync(filename) {
    const item = files.get(filename);
    if (item) return {...item, isFile: () => !item.directory, isDirectory: () => !!item.directory};
    // Keep the fixture independent of Chrome installed on a Windows CI runner.
    if (path.win32.isAbsolute(filename) && filename !== dataDir && !filename.startsWith(dataDir + path.sep)) throw Object.assign(new Error('File not found'), {code: 'ENOENT'});
    return fs.statSync(filename);
  }
  const fakeFS = {...fs, statSync};
  function child() {
    const value = new EventEmitter(); value.pid = state.nextPID++; value.stdout = new PassThrough(); value.stderr = new PassThrough(); value.kills = 0;
    value.kill = () => { value.kills++; queueMicrotask(() => { value.emit('exit', null, 'SIGTERM'); value.emit('close', null); }); return true; };
    return value;
  }
  function spawn(executable, args, spawnOptions) {
    const process = child(), call = {executable, args: [...args], options: spawnOptions, child: process}; calls.push(call);
    if (path.win32.basename(executable).toLowerCase() === 'powershell.exe') {
      const script = Buffer.from(args.at(-1), 'base64').toString('utf16le'); call.script = script;
      queueMicrotask(() => {
        if (state.metadataError && script.includes('FileVersionInfo')) { process.stderr.end(state.metadataError); process.emit('close', 1); return; }
        const value = script.includes('FileVersionInfo') ? state.metadata : {focused: state.focused};
        process.stdout.end(JSON.stringify(value)); process.emit('close', 0);
      });
    } else if (path.win32.basename(executable).toLowerCase() === 'taskkill.exe') {
      queueMicrotask(() => {
        const target = children.find(value => String(value.pid) === args[1]);
        if (state.taskkillError) { process.stderr.end(state.taskkillError); process.emit('close', 1); return; }
        if (target && (args.includes('/F') ? state.forceExit : state.gracefulExit)) target.emit('exit', 0, null);
        process.emit('close', 0);
      });
    } else {
      children.push(process);
      queueMicrotask(() => {
        if (state.chromeError) { process.emit('error', Object.assign(new Error(state.chromeError), {code: 'EACCES'})); return; }
        process.emit('spawn');
        if (state.chromeExit !== undefined) process.emit('exit', state.chromeExit, null);
      });
    }
    return process;
  }
  const base = {dataDir, platform: 'win32', trustedOrigin: ORIGIN,
    env: {ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\Operator\\AppData\\Local', SystemRoot: 'C:\\Windows'},
    fs: fakeFS, spawn, onStatus: value => events.push(value), utilityTimeoutMs: 1000, startTimeoutMs: 500, startupGraceMs: 10, closeTimeoutMs: 10, forceTimeoutMs: 10, ...options.launcher};
  const launchers = [];
  function create(changes = {}) { const value = createChromeSpeechLauncher({...base, ...changes}); launchers.push(value); return value; }
  const launcher = create();
  t.after(async () => { state.taskkillError = null; state.gracefulExit = true; state.forceExit = true; for (const value of launchers) await value.close().catch(() => {}); fs.rmSync(dataDir, {recursive: true, force: true}); });
  return {launcher, create, state, calls, events, children, files, dataDir, fakeFS,
    chromeCalls: () => calls.filter(value => path.win32.basename(value.executable).toLowerCase() === 'chrome.exe'),
    utilityCalls: name => calls.filter(value => path.win32.basename(value.executable).toLowerCase() === name)};
}

test('Chrome discovery is read-only, checks standard Windows locations, and never starts a browser at startup', t => {
  const f = fixture(t);
  assert.equal(f.launcher.status().supported, true); assert.equal(f.launcher.status().available, true); assert.equal(f.launcher.status().executablePath, CHROME);
  assert.equal(f.launcher.status().running, false); assert.deepEqual(f.calls, []);
  f.files.delete(CHROME);
  const perUser = 'C:\\Users\\Operator\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
  f.files.set(perUser, {size: 10, mtimeMs: 1}); assert.equal(f.launcher.status().executablePath, perUser);
  const x86 = 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
  f.files.set(x86, {size: 10, mtimeMs: 1}); assert.equal(f.launcher.status().executablePath, x86);
  assert.deepEqual(f.calls, []);
});

test('unsupported platforms and a missing install fail without opening any executable', async t => {
  const f = fixture(t, {chrome: false});
  assert.equal(f.launcher.status().available, false);
  await assert.rejects(f.launcher.launch({url: URL}), {code: 'CHROME_NOT_FOUND'});
  assert.match(f.launcher.status().error, /Install Google Chrome or choose/);
  const other = f.create({platform: 'linux'}); assert.equal(other.status().supported, false);
  await assert.rejects(other.launch({url: URL}), {code: 'CHROME_UNSUPPORTED'});
  assert.deepEqual(f.calls, []);
});

test('only the exact configured loopback helper path and token can be launched', async t => {
  const f = fixture(t);
  for (const url of ['https://example.com/speech-helper#' + TOKEN, 'http://localhost:47821/speech-helper#' + TOKEN,
    ORIGIN + '/other#' + TOKEN, ORIGIN + '/speech-helper?source=other#' + TOKEN, ORIGIN + '/speech-helper#short',
    ORIGIN + '/speech-helper#' + TOKEN + '%20', 'http://user@127.0.0.1:47821/speech-helper#' + TOKEN,
    'http://127.0.0.1:47822/speech-helper#' + TOKEN, 'file:///speech-helper#' + TOKEN]) {
    await assert.rejects(f.launcher.launch({url}), {code: 'CHROME_URL'}, url);
  }
  assert.deepEqual(f.calls, []);
  assert.throws(() => f.create({trustedOrigin: 'https://example.com'}), /exact local/);
});

test('launch verifies branded Chrome 135+, uses only the dedicated profile, and opens a visible consent window', async t => {
  const f = fixture(t), started = await f.launcher.launch({url: URL});
  assert.equal(started.running, true); assert.equal(started.chromeMajor, MIN_CHROME_MAJOR); assert.equal(started.phase, 'running');
  const verification = f.utilityCalls('powershell.exe')[0];
  assert.ok(verification.script.includes('FileVersionInfo')); assert.ok(!verification.script.includes(CHROME));
  assert.equal(verification.options.env.CHURCHKIT_CHROME_EXECUTABLE, CHROME); assert.equal(verification.options.shell, false);
  assert.deepEqual(verification.args.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand']);
  const launched = f.chromeCalls()[0], profile = path.join(f.dataDir, 'ChromeSpeech');
  assert.ok(fs.statSync(profile).isDirectory()); assert.equal(launched.executable, CHROME);
  assert.deepEqual(launched.args, ['--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--window-size=520,640', '--app=' + URL]);
  assert.deepEqual(launched.options, {shell: false, detached: false, windowsHide: false, stdio: 'ignore'});
  assert.ok(!launched.args.some(value => /headless|fake|remote-debugging|use-file-for-fake|disable-web-security|start-minimized/.test(value)));
  assert.ok(!JSON.stringify(started).includes(TOKEN));
});

test('Chromium, renamed binaries and Chrome before 135 are rejected before browser launch', async t => {
  const f = fixture(t);
  for (const [patch, code] of [[{productName: 'Chromium'}, 'CHROME_EXECUTABLE'], [{originalFilename: 'electron.exe'}, 'CHROME_EXECUTABLE'],
    [{companyName: 'Other publisher'}, 'CHROME_EXECUTABLE'], [{major: 134}, 'CHROME_OUTDATED']]) {
    const previous = {...f.state.metadata}; Object.assign(f.state.metadata, patch);
    await assert.rejects(f.launcher.launch({url: URL}), {code}); f.state.metadata = previous;
  }
  assert.equal(f.chromeCalls().length, 0);
});

test('the native chooser selection is verified then saved, and survives a launcher restart', async t => {
  const f = fixture(t, {chrome: false}); f.files.set(ALTERNATE, {size: 2000, mtimeMs: 1});
  const selected = await f.launcher.selectExecutable(ALTERNATE); assert.equal(selected.available, true); assert.equal(selected.running, false); assert.equal(selected.executablePath, ALTERNATE);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dataDir, 'chrome-speech-launcher.json'), 'utf8')), {schema: 1, executablePath: ALTERNATE});
  assert.equal(f.chromeCalls().length, 0);
  const reopened = f.create(); assert.equal(reopened.status().executablePath, ALTERNATE);
  await reopened.launch({url: URL}); assert.equal(f.chromeCalls()[0].executable, ALTERNATE);
  await assert.rejects(f.launcher.selectExecutable('chrome.exe'), {code: 'CHROME_EXECUTABLE'});
  await assert.rejects(f.launcher.selectExecutable('D:\\Apps\\msedge.exe'), {code: 'CHROME_EXECUTABLE'});
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dataDir, 'chrome-speech-launcher.json'), 'utf8')).executablePath, ALTERNATE);
});

test('idempotent launch keeps the active process and microphone; Show setup restores only its owned PID', async t => {
  const f = fixture(t), first = await f.launcher.launch({url: URL});
  const [second, third] = await Promise.all([f.launcher.launch({url: URL}), f.launcher.launch({url: URL})]);
  assert.equal(second.pid, first.pid); assert.equal(third.pid, first.pid); assert.equal(f.chromeCalls().length, 1); assert.equal(f.utilityCalls('powershell.exe').length, 1);
  await f.launcher.showSetup({url: URL});
  const focus = f.utilityCalls('powershell.exe').at(-1); assert.equal(focus.options.env.CHURCHKIT_CHROME_PID, String(first.pid));
  assert.match(focus.script, /ShowWindowAsync/); assert.match(focus.script, /GetProcessById/); assert.doesNotMatch(focus.script, /Stop-Process|taskkill|Get-Process\s+chrome/);
  assert.equal(f.chromeCalls().length, 1); assert.equal(f.utilityCalls('taskkill.exe').length, 0); assert.equal(f.launcher.status().running, true);
  await assert.rejects(f.launcher.launch({url: ORIGIN + '/speech-helper#' + 'b'.repeat(64)}), {code: 'CHROME_BUSY'});
  assert.equal(f.chromeCalls().length, 1);
});

test('selection and focus errors are observable while the owned Chrome process stays running', async t => {
  const f = fixture(t); await f.launcher.launch({url: URL}); f.files.set(ALTERNATE, {size: 2000, mtimeMs: 1});
  await assert.rejects(f.launcher.selectExecutable(ALTERNATE), {code: 'CHROME_BUSY'});
  f.state.focused = false; await assert.rejects(f.launcher.showSetup({url: URL}), {code: 'CHROME_FOCUS'});
  assert.equal(f.launcher.status().running, true); assert.match(f.launcher.status().error, /Windows taskbar/);
  f.state.focused = true; await f.launcher.showSetup({url: URL}); assert.equal(f.launcher.status().error, null);
  assert.equal(f.utilityCalls('taskkill.exe').length, 0);
});

test('closing targets only the owned process tree, retains permissions/profile data, and allows relaunch', async t => {
  const f = fixture(t), first = await f.launcher.launch({url: URL});
  fs.writeFileSync(path.join(first.profileDir, 'permission-test.txt'), 'keep consent');
  await f.launcher.close(); await f.launcher.close();
  assert.equal(f.launcher.status().running, false); assert.equal(f.launcher.status().pid, null);
  const killers = f.utilityCalls('taskkill.exe'); assert.equal(killers.length, 1);
  assert.deepEqual(killers[0].args, ['/PID', String(first.pid), '/T']); assert.equal(killers[0].options.shell, false);
  assert.ok(killers.every(value => !value.args.includes('/IM')));
  assert.equal(fs.readFileSync(path.join(first.profileDir, 'permission-test.txt'), 'utf8'), 'keep consent');
  const next = await f.launcher.launch({url: URL}); assert.notEqual(next.pid, first.pid); assert.equal(f.chromeCalls().length, 2);
});

test('a stubborn helper is force-closed only by its owned PID; failure stays observable and retryable', async t => {
  const f = fixture(t); f.state.gracefulExit = false;
  const first = await f.launcher.launch({url: URL}); await f.launcher.close();
  assert.deepEqual(f.utilityCalls('taskkill.exe').map(value => value.args), [['/PID', String(first.pid), '/T'], ['/PID', String(first.pid), '/T', '/F']]);
  const second = await f.launcher.launch({url: URL}); f.state.forceExit = false;
  await assert.rejects(f.launcher.close(), {code: 'CHROME_STOP_FAILED'}); assert.equal(f.launcher.status().running, true); assert.equal(f.launcher.status().pid, second.pid);
  assert.equal(f.launcher.status().code, 'CHROME_STOP_FAILED');
  f.state.forceExit = true; await f.launcher.close(); assert.equal(f.launcher.status().running, false); assert.equal(f.launcher.status().error, null);
  assert.ok(f.utilityCalls('taskkill.exe').every(value => value.args[0] === '/PID' && value.args[2] === '/T' && !value.args.includes('/IM')));
});

test('an exited helper is never killed later, including Chrome relaying into an orphaned dedicated profile', async t => {
  const f = fixture(t); f.state.chromeExit = 0;
  await assert.rejects(f.launcher.launch({url: URL}), {code: 'CHROME_PROFILE_OPEN'});
  assert.equal(f.launcher.status().running, false); assert.equal(f.launcher.status().pid, null); assert.match(f.launcher.status().error, /earlier ChurchKit Chrome speech window/);
  await f.launcher.close(); assert.equal(f.utilityCalls('taskkill.exe').length, 0);
  f.state.chromeExit = undefined; await f.launcher.launch({url: URL});
  f.children.at(-1).emit('exit', 17, null);
  assert.equal(f.launcher.status().running, false); assert.match(f.launcher.status().error, /exit code 17/);
  await f.launcher.close(); assert.equal(f.utilityCalls('taskkill.exe').length, 0);
});

test('PowerShell and executable start errors reject cleanly and are exposed in status', async t => {
  const f = fixture(t); f.state.metadataError = 'PowerShell unavailable';
  await assert.rejects(f.launcher.launch({url: URL}), {code: 'CHROME_VERIFY_FAILED'});
  assert.equal(f.chromeCalls().length, 0); assert.equal(f.launcher.status().code, 'CHROME_VERIFY_FAILED');
  f.state.metadataError = null; f.state.chromeError = 'Access denied';
  await assert.rejects(f.launcher.launch({url: URL}), {code: 'CHROME_START_FAILED'});
  assert.equal(f.launcher.status().running, false); assert.equal(f.launcher.status().pid, null); assert.equal(f.launcher.status().code, 'CHROME_START_FAILED');
  assert.ok(f.events.some(value => value.code === 'CHROME_START_FAILED'));
});
