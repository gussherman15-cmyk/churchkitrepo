'use strict';

// Chrome owns its online recognition service and its microphone consent UI.
// This launcher opens the installed Google Chrome in a separate ChurchKit profile.
const nodeFS = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const MIN_CHROME_MAJOR = 135;
const DEFAULT_ORIGIN = 'http://127.0.0.1:47821';
const VERSION_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$v = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($env:CHURCHKIT_CHROME_EXECUTABLE)
@{ productName = $v.ProductName; originalFilename = $v.OriginalFilename; companyName = $v.CompanyName; major = $v.FileMajorPart; version = $v.FileVersion } | ConvertTo-Json -Compress`;
const FOCUS_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ChurchKitChromeWindow {
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
}
'@
$owned = [System.Diagnostics.Process]::GetProcessById([int]$env:CHURCHKIT_CHROME_PID)
$window = $owned.MainWindowHandle
if ($window -eq [IntPtr]::Zero) { throw 'The Chrome speech window is not ready yet.' }
[void][ChurchKitChromeWindow]::ShowWindowAsync($window, 9)
$focused = [ChurchKitChromeWindow]::SetForegroundWindow($window)
@{ focused = [bool]$focused } | ConvertTo-Json -Compress`;

function failure(code, message, cause) { const error = new Error(message); error.code = code; if (cause) error.cause = cause; return error; }

function createChromeSpeechLauncher({dataDir, trustedOrigin = DEFAULT_ORIGIN, platform = process.platform,
  env = process.env, spawn = childProcess.spawn, fs = nodeFS, onStatus = () => {},
  utilityTimeoutMs = 10000, startTimeoutMs = 10000, startupGraceMs = 750, closeTimeoutMs = 1500, forceTimeoutMs = 3000} = {}) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) throw new Error('Choose an absolute ChurchKit data directory.');
  const parsedOrigin = new URL(trustedOrigin);
  if (parsedOrigin.protocol !== 'http:' || parsedOrigin.hostname !== '127.0.0.1' || parsedOrigin.origin !== trustedOrigin || !parsedOrigin.port) {
    throw new Error('Chrome speech must use the exact local ChurchKit origin.');
  }
  const profileDir = path.join(dataDir, 'ChromeSpeech');
  const preferencesFile = path.join(dataDir, 'chrome-speech-launcher.json');
  const supported = platform === 'win32';
  const metadataCache = new Map();
  let selectedPath = null, chromeMajor = null, chromeVersion = null, lastURL = null, owned = null;
  let phase = 'idle', lastError = null, queue = Promise.resolve();

  function environment(name) { const key = Object.keys(env).find(value => value.toLowerCase() === name.toLowerCase()); return key ? env[key] : undefined; }
  function isFile(filename) { try { return fs.statSync(filename).isFile(); } catch { return false; } }
  function candidatePaths() {
    return [...new Set(['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].map(name => environment(name))
      .filter(value => typeof value === 'string' && path.win32.isAbsolute(value))
      .map(base => path.win32.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe')))];
  }
  function detectedPath() {
    if (!supported) return null;
    if (selectedPath && isFile(selectedPath)) return selectedPath;
    return candidatePaths().find(isFile) || null;
  }
  try {
    if (fs.existsSync(preferencesFile)) {
      if (fs.statSync(preferencesFile).size > 16384) throw new Error('Saved Chrome selection is too large.');
      const saved = JSON.parse(fs.readFileSync(preferencesFile, 'utf8'));
      if (saved.schema !== 1 || typeof saved.executablePath !== 'string' || !path.win32.isAbsolute(saved.executablePath) || path.win32.basename(saved.executablePath).toLowerCase() !== 'chrome.exe') throw new Error('Saved Chrome selection is invalid.');
      selectedPath = saved.executablePath;
    }
  } catch (error) { lastError = failure('CHROME_PREFERENCES', 'The saved Chrome selection could not be read. Choose Google Chrome again.', error); }

  function status() {
    const executablePath = owned?.executablePath || detectedPath();
    return {supported, available: supported && !!executablePath, running: !!owned && !owned.exited && owned.spawned,
      phase, pid: owned && !owned.exited && Number.isSafeInteger(owned.child.pid) ? owned.child.pid : null,
      executablePath, profileDir, chromeMajor, chromeVersion,
      error: lastError?.message || null, code: lastError?.code || null};
  }
  function emit() { const value = status(); try { onStatus(value); } catch {} return value; }
  function enqueue(operation) { const current = queue.then(operation); queue = current.catch(() => {}); return current; }
  function requireSupported() { if (!supported) throw failure('CHROME_UNSUPPORTED', 'Chrome speech is available in ChurchKit for Windows.'); }
  function validateURL(value) {
    if (typeof value !== 'string' || value.length > 4096) throw failure('CHROME_URL', 'Open the ChurchKit speech helper from VerseCue.');
    let url; try { url = new URL(value); } catch { throw failure('CHROME_URL', 'The ChurchKit speech helper address is invalid.'); }
    if (!value.startsWith(trustedOrigin + '/speech-helper#') || url.origin !== trustedOrigin || url.pathname !== '/speech-helper' || url.search || url.username || url.password || !/^#[A-Za-z0-9_-]{32,256}$/.test(url.hash)) {
      throw failure('CHROME_URL', 'Only the local ChurchKit speech helper can be opened.');
    }
    return url.href;
  }
  function windowsTool(relative) { return path.win32.join(environment('SystemRoot') || environment('WINDIR') || 'C:\\Windows', 'System32', ...relative); }
  function runUtility(executable, args, additions = {}) {
    return new Promise((resolve, reject) => {
      let child, timer, settled = false, stdout = '', stderr = '';
      function finish(error, value) { if (settled) return; settled = true; clearTimeout(timer); if (error) reject(error); else resolve(value); }
      try { child = spawn(executable, args, {shell: false, windowsHide: true, detached: false, stdio: ['ignore', 'pipe', 'pipe'], env: {...env, ...additions}}); }
      catch (error) { finish(error); return; }
      child.stdout?.on('data', chunk => { stdout += chunk.toString('utf8'); if (stdout.length > 32768) { child.kill(); finish(new Error('Windows returned an oversized response.')); } });
      child.stderr?.on('data', chunk => { stderr = (stderr + chunk.toString('utf8')).slice(-8192); });
      child.once('error', error => finish(error));
      child.once('close', code => code === 0 ? finish(null, stdout.replace(/^\uFEFF/, '').trim()) : finish(new Error(stderr.trim() || 'Windows command exited with code ' + code + '.')));
      timer = setTimeout(() => { child.kill(); finish(new Error('The Windows command did not finish in time.')); }, utilityTimeoutMs);
    });
  }
  function powershell(script, additions) {
    return runUtility(windowsTool(['WindowsPowerShell', 'v1.0', 'powershell.exe']),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], additions);
  }
  async function verifyChrome(filename) {
    if (typeof filename !== 'string' || filename.length > 4096 || filename.includes('\0') || !path.win32.isAbsolute(filename) || path.win32.basename(filename).toLowerCase() !== 'chrome.exe') {
      throw failure('CHROME_EXECUTABLE', 'Choose the installed Google Chrome application named chrome.exe.');
    }
    let stat;
    try { stat = fs.statSync(filename); if (!stat.isFile()) throw new Error('Not a file.'); }
    catch (error) { throw failure('CHROME_NOT_FOUND', 'Google Chrome was not found at that location. Choose its installed chrome.exe file.', error); }
    const key = filename.toLowerCase(), cached = metadataCache.get(key);
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.metadata;
    let value;
    try { value = JSON.parse(await powershell(VERSION_SCRIPT, {CHURCHKIT_CHROME_EXECUTABLE: filename})); }
    catch (error) { throw failure('CHROME_VERIFY_FAILED', 'Windows could not verify Google Chrome. Check that Chrome is installed and Windows PowerShell can run, then try again.', error); }
    if (value.productName !== 'Google Chrome' || String(value.originalFilename).toLowerCase() !== 'chrome.exe' || !/^Google (?:LLC|Inc\.?)$/i.test(String(value.companyName).trim())) {
      throw failure('CHROME_EXECUTABLE', 'Choose the installed Google Chrome application. Chromium, Edge and Electron cannot provide Chrome speech here.');
    }
    if (!Number.isSafeInteger(value.major) || value.major < MIN_CHROME_MAJOR) throw failure('CHROME_OUTDATED', 'Update Google Chrome to version ' + MIN_CHROME_MAJOR + ' or later, then try Chrome speech again.');
    const metadata = {major: value.major, version: String(value.version || value.major)};
    metadataCache.set(key, {size: stat.size, mtimeMs: stat.mtimeMs, metadata}); return metadata;
  }
  function saveSelection(filename) {
    fs.mkdirSync(dataDir, {recursive: true});
    const temporary = preferencesFile + '.tmp', descriptor = fs.openSync(temporary, 'w', 0o600);
    try { fs.writeFileSync(descriptor, JSON.stringify({schema: 1, executablePath: filename}, null, 2)); fs.fsyncSync(descriptor); }
    finally { fs.closeSync(descriptor); }
    fs.renameSync(temporary, preferencesFile);
  }
  async function selectExecutable(filename) {
    return enqueue(async () => {
      try {
        requireSupported();
        if (owned && !owned.exited && filename !== owned.executablePath) throw failure('CHROME_BUSY', 'Stop Chrome speech before choosing another Chrome application.');
        const metadata = await verifyChrome(filename); saveSelection(filename);
        selectedPath = filename; chromeMajor = metadata.major; chromeVersion = metadata.version; lastError = null;
        if (!owned) phase = 'idle'; return emit();
      } catch (error) { lastError = error; if (!owned) phase = 'error'; emit(); throw error; }
    });
  }
  function prepareProfile() {
    fs.mkdirSync(dataDir, {recursive: true});
    if (fs.existsSync(profileDir) && (fs.lstatSync(profileDir).isSymbolicLink() || !fs.statSync(profileDir).isDirectory())) {
      throw failure('CHROME_PROFILE', 'The dedicated ChurchKit Chrome profile must be a local folder. Choose another ChurchKit data location.');
    }
    fs.mkdirSync(profileDir, {recursive: true, mode: 0o700});
  }
  async function launchInternal(url, executablePath) {
    requireSupported(); url = validateURL(url);
    if (owned && !owned.exited) {
      if (url !== lastURL || executablePath && executablePath !== owned.executablePath) throw failure('CHROME_BUSY', 'Stop the current Chrome speech session before opening a different helper.');
      phase = 'running'; lastError = null; return emit();
    }
    phase = 'starting'; lastError = null; emit();
    const filename = executablePath || detectedPath();
    if (!filename) throw failure('CHROME_NOT_FOUND', 'Google Chrome is not installed in a standard location. Install Google Chrome or choose its chrome.exe file.');
    const metadata = await verifyChrome(filename); prepareProfile();
    const args = ['--user-data-dir=' + profileDir, '--no-first-run', '--no-default-browser-check', '--window-size=520,640', '--app=' + url];
    let child;
    try { child = spawn(filename, args, {shell: false, detached: false, windowsHide: false, stdio: 'ignore'}); }
    catch (error) { throw failure('CHROME_START_FAILED', 'Google Chrome could not open the ChurchKit speech window.', error); }
    let resolveExit;
    const record = {child, executablePath: filename, exited: false, spawned: false, intentional: false, exit: new Promise(resolve => { resolveExit = resolve; })};
    owned = record; selectedPath = filename; chromeMajor = metadata.major; chromeVersion = metadata.version; lastURL = url;
    await new Promise((resolve, reject) => {
      let settled = false, graceTimer;
      const timer = setTimeout(() => { if (!settled) { settled = true; reject(failure('CHROME_START_FAILED', 'Google Chrome did not finish starting. Close its ChurchKit window and try again.')); } }, startTimeoutMs);
      function end(code, signal, error) {
        if (record.exited) return;
        clearTimeout(graceTimer);
        record.exited = true; resolveExit();
        const closed = error || failure(code === 0 ? 'CHROME_PROFILE_OPEN' : 'CHROME_CLOSED',
          code === 0 ? 'The Chrome speech process closed. If an earlier ChurchKit Chrome speech window is still open, close it, then try again.' :
            'The Chrome speech window closed' + (code ? ' (exit code ' + code + ')' : '') + '. Start Chrome speech again.');
        if (owned === record) {
          owned = null;
          if (record.intentional) { phase = 'idle'; lastError = null; }
          else { phase = 'error'; lastError = closed; }
          emit();
        }
        if (!settled) { settled = true; clearTimeout(timer); reject(closed); }
      }
      child.on('error', error => end(null, null, failure('CHROME_START_FAILED', 'Google Chrome could not open the ChurchKit speech window.', error)));
      child.once('exit', (code, signal) => end(code, signal));
      child.once('spawn', () => {
        if (settled || record.exited) return;
        if (!Number.isSafeInteger(child.pid) || child.pid <= 0) { settled = true; clearTimeout(timer); reject(failure('CHROME_START_FAILED', 'Windows did not identify the Chrome speech process.')); return; }
        record.spawned = true; emit();
        // An existing dedicated-profile instance can accept the URL and make
        // this new process exit immediately. Do not report that relay as owned.
        graceTimer = setTimeout(() => { if (settled || record.exited) return; phase = 'running'; settled = true; clearTimeout(timer); emit(); resolve(); }, startupGraceMs);
      });
    });
    return emit();
  }
  function launch({url, executablePath} = {}) {
    return enqueue(async () => {
      try { return await launchInternal(url, executablePath); }
      catch (error) { lastError = error; phase = 'error'; emit(); throw error; }
    });
  }
  function showSetup({url} = {}) {
    return enqueue(async () => {
      try {
        requireSupported(); url = validateURL(url || lastURL);
        if (!owned || owned.exited) return await launchInternal(url);
        if (url !== lastURL) throw failure('CHROME_BUSY', 'The current Chrome speech session is still open. Stop it before opening another helper.');
        const record = owned;
        const result = JSON.parse(await powershell(FOCUS_SCRIPT, {CHURCHKIT_CHROME_PID: String(record.child.pid)}));
        if (owned !== record || record.exited) throw failure('CHROME_CLOSED', 'The Chrome speech window closed. Start Chrome speech again.');
        if (result.focused !== true) throw failure('CHROME_FOCUS', 'Chrome speech is running. Select its ChurchKit window on the Windows taskbar to bring it forward.');
        phase = 'running'; lastError = null; return emit();
      } catch (error) { lastError = error.code?.startsWith('CHROME_') ? error : failure('CHROME_FOCUS', 'The Chrome speech window could not be brought forward. Select it on the Windows taskbar.', error); emit(); throw lastError; }
    });
  }
  function waitForExit(record, timeout) {
    if (record.exited) return Promise.resolve(true);
    return new Promise(resolve => { const timer = setTimeout(() => resolve(record.exited), timeout); record.exit.then(() => { clearTimeout(timer); resolve(true); }); });
  }
  async function stopOwned() {
    const record = owned;
    if (!record || record.exited) { phase = 'idle'; lastError = null; return emit(); }
    if (!Number.isSafeInteger(record.child.pid) || record.child.pid <= 0) throw failure('CHROME_STOP_FAILED', 'Windows could not identify the owned Chrome speech process. Close its ChurchKit window.');
    record.intentional = true; phase = 'stopping'; emit();
    const args = ['/PID', String(record.child.pid), '/T'];
    try { await runUtility(windowsTool(['taskkill.exe']), args); } catch {}
    if (!await waitForExit(record, closeTimeoutMs)) {
      // Never use /IM chrome.exe: only the exact process tree we spawned is owned.
      if (owned === record && !record.exited) {
        try { await runUtility(windowsTool(['taskkill.exe']), [...args, '/F']); } catch {}
      }
      if (!await waitForExit(record, forceTimeoutMs)) throw failure('CHROME_STOP_FAILED', 'Chrome speech could not be closed. Close its ChurchKit window, then try again.');
    }
    phase = 'idle'; lastError = null; return emit();
  }
  function close() { return enqueue(async () => { try { return await stopOwned(); } catch (error) { phase = 'error'; lastError = error; emit(); throw error; } }); }

  return Object.freeze({status, selectExecutable, launch, showSetup, close});
}

module.exports = {createChromeSpeechLauncher, MIN_CHROME_MAJOR};
