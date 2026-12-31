'use strict';

const {app, BrowserWindow, session} = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createChurchKitServer} = require('../server/index.cjs');
const {installPermissions} = require('../desktop/permissions.cjs');

const root = process.argv[2];
app.setPath('userData', root);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('use-fake-device-for-media-stream');

async function verify() {
  const local = createChurchKitServer({dataDir: root, songPort: 0});
  const origin = await local.listen(0);
  const win = new BrowserWindow({show: false, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false
  }});
  try {
    installPermissions(session.defaultSession, origin, win.webContents);
    await win.loadURL(origin + '/#audio');
    const result = await win.webContents.executeJavaScript(`(async () => {
      const probe = await navigator.mediaDevices.getUserMedia({audio: true, video: false});
      probe.getTracks().forEach(track => track.stop());
      document.getElementById('audio-refresh').click();
      const inputs = (await navigator.mediaDevices.enumerateDevices()).filter(d =>
        d.kind === 'audioinput' && d.label && d.deviceId && !['default','communications'].includes(d.deviceId));
      const names = () => Array.from(document.querySelectorAll('#audio-inputs strong'), e => e.textContent);
      for (let i = 0; i < 100 && !names().length; i++) await new Promise(r => setTimeout(r, 30));
      return {labels: inputs.map(d => d.label), rows: names(), count: document.getElementById('audio-count').textContent,
        link: document.getElementById('audio-link').value, stopped: probe.getTracks().every(t => t.readyState === 'ended')};
    })()`);
    assert.ok(result.labels.length > 0, 'Expected a named synthetic input after microphone access');
    assert.deepEqual(result.rows, result.labels);
    assert.equal(result.count, '1 selected');
    assert.equal(result.link, '');
    assert.equal(result.stopped, true);
  } finally {
    win.destroy();
    await local.close();
  }
}

app.whenReady().then(verify).then(() => {
  fs.writeFileSync(path.join(root, 'result.txt'), 'passed');
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
