'use strict';

// Development and portable preview host. Installed Electron builds never search for, execute
// or download another runtime. Keep the preview in its own data directory.
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const {randomBytes} = require('node:crypto');
const {spawn, execFileSync} = require('node:child_process');
const {createChurchKitServer} = require('../server/index.cjs');
const {createCapture} = require('../native/worker.cjs');

async function main() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('The preview needs 64-bit Windows and x64 Node.');
  const smoke = process.argv.includes('--smoke');
  const portable = process.argv.includes('--portable');
  const profile = process.argv.includes('--release') ? 'release' : 'debug';
  const root = path.resolve(__dirname, '..');
  if (!smoke && !portable) execFileSync(process.execPath, [path.join(__dirname, 'stage-song-ocr.cjs')], {
    cwd: root, windowsHide: true, stdio: 'inherit'
  });
  const bin = name => portable ? path.join(root, 'runtime', name + '.exe')
    : path.join(root, 'native', 'target', profile, name + '.exe');
  const audio = bin('churchkit-audio'), desktop = bin('churchkit-preview');
  if (!fs.existsSync(audio) || !fs.existsSync(desktop)) throw Error('Build the native workspace first. See docs/RUST-PREVIEW.md.');
  const dataDir = smoke ? fs.mkdtempSync(path.join(os.tmpdir(), 'ck-native-ci-'))
    : path.join(process.env.APPDATA, 'ChurchKit-RustPreview');
  const entryPath = '/preview/' + randomBytes(32).toString('hex');
  const capture = createCapture(audio);
  let host, timer, ready = false;
  const app = createChurchKitServer({dataDir, nativePreview: {
    entryPath, capture,
    onReady() {
      if (ready) return;
      ready = true;
      console.log('ChurchKit preview loaded in WebView2.');
      if (smoke) host.stdin.end();
    }
  }});
  const quit = () => { host?.stdin.end(); };
  try {
    const origin = await app.listen(47824);
    host = spawn(desktop, [], {cwd: root, windowsHide: true, stdio: ['pipe', 'inherit', 'inherit']});
    const done = new Promise((resolve, reject) => {
      host.once('error', reject);
      host.once('close', resolve);
      host.stdin.on('error', error => { if (error.code !== 'EPIPE') reject(error); });
    });
    process.once('SIGTERM', quit);
    process.once('SIGINT', quit);
    host.stdin.write(origin + entryPath + '\n');
    if (smoke) timer = setTimeout(() => host.kill(), 45000);
    const code = await done;
    if (code !== 0 || (smoke && !ready)) throw Error('The preview window did not complete its startup and shutdown check (exit ' + code + ').');
  } finally {
    clearTimeout(timer);
    process.removeListener('SIGTERM', quit);
    process.removeListener('SIGINT', quit);
    if (host?.exitCode === null && !host.killed) host.kill();
    capture.close();
    await app.close();
    if (smoke && path.dirname(path.resolve(dataDir)) === path.resolve(os.tmpdir()) &&
        path.basename(dataDir).startsWith('ck-native-ci-')) fs.rmSync(dataDir, {recursive: true, force: true});
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
