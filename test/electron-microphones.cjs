'use strict';

const {app, BrowserWindow, session} = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = process.argv[2];
function stage(value) { fs.writeFileSync(path.join(root, 'result.txt'), value); }
stage('starting Electron');
app.setPath('userData', root);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('use-fake-device-for-media-stream');

async function verify() {
  stage('starting the local server');
  const {createChurchKitServer} = require('../server/index.cjs');
  const {installPermissions} = require('../desktop/permissions.cjs');
  const local = createChurchKitServer({dataDir: root, songPort: 0});
  const origin = await local.listen(0);
  // Media device enumeration can wait for a visible, focused document.
  stage('opening the controller');
  const win = new BrowserWindow({show: true, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false
  }});
  try {
    installPermissions(session.defaultSession, origin, win.webContents);
    win.focus();
    stage('loading AudioCue');
    await win.loadURL(origin + '/#audio');
    stage('opening the synthetic microphone');
    const stopped = await win.webContents.executeJavaScript(`(async () => {
      const probe = await navigator.mediaDevices.getUserMedia({audio: true, video: false});
      probe.getTracks().forEach(track => track.stop());
      return probe.getTracks().every(track => track.readyState === 'ended');
    })()`);
    assert.equal(stopped, true);
    stage('listing microphones after refresh');
    const result = await win.webContents.executeJavaScript(`(async () => {
      document.getElementById('audio-refresh').click();
      const inputs = (await navigator.mediaDevices.enumerateDevices()).filter(d =>
        d.kind === 'audioinput' && d.label && d.deviceId && !['default','communications'].includes(d.deviceId));
      const names = () => Array.from(document.querySelectorAll('#audio-inputs strong'), e => e.textContent);
      for (let i = 0; i < 100 && !names().length; i++) await new Promise(r => setTimeout(r, 30));
      return {labels: inputs.map(d => d.label), rows: names(), count: document.getElementById('audio-count').textContent,
        link: document.getElementById('audio-link').value};
    })()`);
    assert.ok(result.labels.length > 0, 'Expected a named synthetic input after microphone access');
    assert.deepEqual(result.rows, result.labels);
    assert.equal(result.count, '1 selected');
    assert.equal(result.link, '');
    local.assertCanUpdate(); // Also checks that the server has no active broadcast.
  } finally {
    // This isolated process owns the controller and its event stream. Stop
    // accepting requests and close the stream before app.exit destroys the
    // window, so a keep-alive connection cannot delay the test result.
    local.server.close();
    local.server.closeAllConnections();
  }
}

app.whenReady().then(verify).then(() => {
  stage('passed');
  app.exit(0);
}).catch(error => {
  stage(String(error.stack || error));
  app.exit(1);
});
