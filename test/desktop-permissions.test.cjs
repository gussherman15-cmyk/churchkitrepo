'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {installPermissions} = require('../desktop/permissions.cjs');

const origin = 'http://127.0.0.1:47821';
const controller = {getURL: () => origin + '/#audio'};
let check, request;
installPermissions({
  setPermissionCheckHandler(fn) { check = fn; },
  setPermissionRequestHandler(fn) { request = fn; }
}, origin, controller);

function ask(wc, requestingUrl, mediaTypes) {
  let allowed;
  request(wc, 'media', value => { allowed = value; }, {requestingUrl, mediaTypes});
  return allowed;
}

test('the Windows controller can enumerate and open mics with either origin spelling', () => {
  for (const url of [origin, origin + '/']) {
    assert.equal(check(controller, 'media', url, {mediaType: 'audio'}), true);
  }
  for (const url of [origin + '/#audio', origin + '/modules/versecue.html']) {
    assert.equal(ask(controller, url, ['audio']), true);
  }
});

test('mic permission stays local to the controller, exact port and audio only', () => {
  for (const url of [origin + '0/', 'http://127.0.0.1:47822/', 'http://localhost:47821/',
    'https://127.0.0.1:47821/', origin + '@example.org/', 'null', 'about:blank', 'blob:' + origin + '/id']) {
    assert.equal(check(controller, 'media', url, {mediaType: 'audio'}), false);
    assert.equal(ask(controller, url, ['audio']), false);
  }
  for (const wc of [null, {getURL: () => origin + '/output'}]) {
    assert.equal(check(wc, 'media', origin + '/', {mediaType: 'audio'}), false);
    assert.equal(ask(wc, origin + '/output', ['audio']), false);
  }
  for (const types of [[], ['video'], ['audio', 'video'], undefined]) {
    assert.equal(ask(controller, origin + '/', types), false);
  }
  assert.equal(check(controller, 'media', origin + '/', {mediaType: 'video'}), false);
  assert.equal(check(controller, 'display-capture', origin, {}), false);
  assert.equal(check(controller, 'clipboard-sanitized-write', origin, {}), true);
});

// The browser mixer tests cannot exercise Electron's permission callbacks.
// Windows CI uses the pinned desktop runtime with synthetic capture devices.
test('AudioCue lists a named microphone in Electron and stays off after refresh', {
  skip: process.platform !== 'win32' || !(process.env.GITHUB_ACTIONS || process.env.CHURCHKIT_TEST_ELECTRON),
  timeout: 90000
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-desktop-audio-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true, maxRetries: 5}));
  const result = path.join(dir, 'result.txt');
  try {
    await promisify(execFile)(require('electron'), [path.join(__dirname, 'electron-microphones.cjs'), dir],
      {timeout: 45000});
  } catch (error) {
    const stage = fs.existsSync(result) ? fs.readFileSync(result, 'utf8') : 'launching Electron';
    throw new Error('Desktop microphone test failed while ' + stage, {cause: error});
  }
  assert.equal(fs.readFileSync(result, 'utf8'), 'passed');
});
