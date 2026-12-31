'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {setTimeout: delay} = require('node:timers/promises');
const {chromium} = require('playwright-core');
const {createChurchKitServer} = require('../server/index.cjs');

const browserPath = [process.env.CHROME_PATH,
  ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).flatMap(p => [
    path.join(p,'Google','Chrome','Application','chrome.exe'), path.join(p,'Microsoft','Edge','Application','msedge.exe')
  ]), '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find(p => p && fs.existsSync(p));

// Substitute only device discovery and capture. Each device produces a real
// MediaStream on a separate audio clock. Run the production mixer and worklet.
function testMicrophones() {
  const devices = [
    ['default', 'Default - Pulpit', 'a'], ['communications', 'Default - Choir', 'b'],
    ['a', 'Pulpit', 'a'], ['b', 'Choir', 'b'], ['c', 'Lectern', 'c']
  ];
  const state = window.mics = {allowed: false, blocked: 'b', streams: {}, requests: []};
  navigator.mediaDevices.enumerateDevices = async () => state.allowed ?
    devices.slice(0, state.aliasesOnly ? 2 : devices.length)
      .map(([deviceId, label, groupId]) => ({kind: 'audioinput', deviceId, label, groupId})) :
    [{kind: 'audioinput', deviceId: '', groupId: '', label: ''}];
  navigator.mediaDevices.getUserMedia = async ({audio, video}) => {
    const id = audio === true ? 'probe' : audio.deviceId.exact;
    state.requests.push({id, video});
    if (state.blocked === id) throw Error('Input busy');
    state.allowed = true;
    const context = new AudioContext({sampleRate: id === 'b' ? 44100 : 48000});
    const source = context.createOscillator(), gain = context.createGain();
    source.frequency.value = id === 'a' ? 420 : 970;
    gain.gain.value = 0.2;
    const destination = context.createMediaStreamDestination();
    source.connect(gain).connect(destination);
    source.start();
    await context.resume();
    const [track] = destination.stream.getAudioTracks();
    const settings = track.getSettings();
    track.getSettings = () => ({...settings, deviceId: id === 'probe' ? state.probeId : id});
    const stop = track.stop.bind(track);
    track.stop = () => {
      stop();
      if (context.state !== 'closed') void context.close();
    };
    state.streams[id] = track;
    if (state.wait === id) await new Promise(resolve => {state.release = resolve;});
    return destination.stream;
  };
  state.unplug = id => {
    state.streams[id].stop();
    state.streams[id].dispatchEvent(new Event('ended'));
  };
}

// Measure each independent signal in the exact signed 16-bit PCM posted to AudioCue.
function amplitude(bytes, hz) {
  let re = 0, im = 0;
  for (let i = 0; i < bytes.length / 2; i++) {
    const angle = 2 * Math.PI * hz * i / 16000;
    const sample = bytes.readInt16LE(i * 2) / 32768;
    re += Math.cos(angle) * sample;
    im += Math.sin(angle) * sample;
  }
  return Math.hypot(re, im) * 4 / bytes.length;
}

test('AudioCue mixes independent mics, handles live edits and releases all capture tracks',
  {timeout: 90000}, async t => {
  if (!browserPath) {
    assert.ok(!(process.platform === 'win32' && process.env.GITHUB_ACTIONS), 'Windows CI needs Chrome or Edge');
    return t.skip('Set CHROME_PATH for the browser mixer test');
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-audio-'));
  const app = createChurchKitServer({dataDir: root, songPort: 0});
  let browser;
  try {
    const origin = await app.listen(0);
    browser = await chromium.launch({executablePath: browserPath, headless: true});
    const page = await browser.newPage({viewport: {width: 1080, height: 700}});
    page.setDefaultTimeout(10000);
    const errors = [], frames = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(testMicrophones);
    // Keep this test independent of a physical LAN and avoid a port conflict
    // with the separate real listener test in audio-cue.test.cjs.
    const address = '192.168.1.20', url = 'http://' + address + ':47822/testlink';
    let active = false, starts = 0, stops = 0;
    await page.route('**/api/audio/*', async route => {
      const request = route.request(), action = request.url().split('/').pop();
      if (action === 'start') { active = true; starts++; }
      if (action === 'stop') { active = false; stops++; }
      if (action === 'frame') frames.push(Buffer.from(request.postDataJSON().data, 'base64'));
      await route.fulfill({json: {
        addresses: [address], networks: [{name: 'Wi-Fi', address}], active, listeners: 1,
        url: active ? url : '', frames: frames.length, peak: 20
      }});
    });
    const hear = async (a, b) => {
      const first = frames.length;
      let last;
      for (let i = 0; i < 100; i++) {
        await delay(70);
        if (frames.length < first + 3) continue;
        const data = frames.at(-1);
        assert.equal(data.length, 3200);
        last = [amplitude(data, 420), amplitude(data, 970)];
        if (Math.abs(last[0] - a) < 0.025 && Math.abs(last[1] - b) < 0.025) return;
      }
      assert.fail('Expected ' + [a, b] + ', heard ' + last + ' in ' + (frames.length - first) +
        ' frames. ' + await page.innerText('#audio-warning') + ' ' + errors.join(' '));
    };
    const tracks = () => page.evaluate(() => Object.fromEntries(
      Object.entries(window.mics.streams).map(([id, track]) => [id, track.readyState])
    ));
    await page.goto(origin + '/#audio');
    await page.evaluate(() => { window.mics.aliasesOnly = true; window.mics.probeId = 'default'; });
    await page.click('#audio-enable');
    await page.waitForFunction(() => document.querySelector('#audio-help').textContent.includes('still hidden'));
    assert.equal(await page.isDisabled('#audio-start'), true);
    assert.equal((await tracks()).probe, 'ended');
    // The capture track can identify the device before enumerateDevices does.
    await page.evaluate(() => { window.mics.probeId = 'a'; });
    await page.click('#audio-enable');
    await page.waitForSelector('#audio-inputs input:checked');
    assert.equal(await page.locator('#audio-inputs input[type=checkbox]').count(), 1);
    assert.equal((await tracks()).probe, 'ended');
    assert.equal(starts, 0);
    await page.evaluate(() => { window.mics.aliasesOnly = false; });
    await page.click('#audio-refresh');
    const pulpit = page.getByRole('checkbox', {name: 'Pulpit'});
    const choir = page.getByRole('checkbox', {name: 'Choir'});
    const lectern = page.getByRole('checkbox', {name: 'Lectern'});
    await pulpit.waitFor();
    assert.equal((await tracks()).probe, 'ended');
    assert.equal(await page.locator('#audio-inputs input[type=checkbox]').count(), 3);
    assert.equal(await pulpit.isChecked(), true);
    await choir.check();
    await page.click('#audio-start');
    await page.waitForFunction(() => document.querySelector('#audio-warning').textContent.includes('Choir'));
    assert.equal((await tracks()).a, 'ended');
    assert.equal(starts, 0, 'no partial broadcast on startup failure');

    await page.evaluate(() => {window.mics.blocked = '';});
    await page.click('#audio-start');
    await page.waitForSelector('#audio-stop:visible');
    await hear(0.2, 0.2);
    assert.equal(await page.inputValue('#audio-link'), url);
    assert.equal(await page.evaluate(() => window.mics.requests.every(r => r.video === false)), true);
    await page.getByRole('button', {name: 'Mute Pulpit'}).click();
    await hear(0, 0.2);
    await page.getByRole('button', {name: 'Mute Choir'}).click();
    await hear(0, 0);
    assert.equal(await page.inputValue('#audio-link'), url);
    await page.getByRole('button', {name: 'Mute Choir'}).click();
    await page.getByRole('button', {name: 'Mute Pulpit'}).click();
    await page.getByRole('slider', {name: 'Choir volume'}).evaluate(slider => {
      slider.value = '25';
      slider.dispatchEvent(new Event('input'));
    });
    await hear(0.2, 0.05);
    await page.click('#audio-refresh');
    await choir.uncheck();
    await hear(0.2, 0);
    assert.equal((await tracks()).b, 'ended');
    await choir.check();
    await hear(0.2, 0.05);
    await page.evaluate(() => {window.mics.blocked = 'c';});
    await lectern.click();
    await page.waitForFunction(() => document.querySelector('#audio-warning').textContent.includes('Lectern'));
    assert.equal(await lectern.isChecked(), false);
    await hear(0.2, 0.05);
    await page.evaluate(() => window.mics.unplug('b'));
    await hear(0.2, 0);
    assert.match(await page.innerText('#audio-warning'), /Choir disconnected/);
    assert.equal(await page.inputValue('#audio-link'), url);
    assert.equal(starts, 1);
    assert.equal(stops, 0);
    await page.evaluate(() => window.mics.unplug('a'));
    await page.waitForFunction(() => !document.querySelector('#audio-stop').offsetWidth);
    assert.equal(await page.inputValue('#audio-link'), '');
    assert.equal(await page.isDisabled('#audio-start'), true);

    await pulpit.check();
    await page.click('#audio-start');
    await hear(0.2, 0);
    await page.evaluate(() => {window.mics.wait = 'b';});
    await choir.check();
    await page.waitForFunction(() => !!window.mics.release);
    await page.click('#audio-stop');
    await page.evaluate(() => window.mics.release());
    await page.waitForFunction(() => window.mics.streams.b.readyState === 'ended');
    assert.deepEqual(await tracks(), {probe: 'ended', a: 'ended', b: 'ended'});
    assert.equal(stops, 2);
    await page.evaluate(() => {window.mics.release = null;});
    await page.click('#audio-start');
    await page.waitForFunction(() => !!window.mics.release);
    await page.getByRole('button', {name: 'Cancel', exact: true}).click();
    await page.evaluate(() => window.mics.release());
    await page.waitForFunction(() => window.mics.streams.b.readyState === 'ended');
    assert.deepEqual(await tracks(), {probe: 'ended', a: 'ended', b: 'ended'});
    assert.equal(starts, 2, 'cancelled startup must never open a listener link');
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await app.close();
    fs.rmSync(root, {recursive: true, force: true});
  }
});
