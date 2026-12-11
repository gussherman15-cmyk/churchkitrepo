'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(require.resolve('../public/modules/versecue.html'), 'utf8');
const autoStart = html.indexOf('/* Chrome has one recognition locale.');
const autoSource = html.slice(autoStart, html.indexOf('</script>', autoStart));
const source = fs.readFileSync(require.resolve('../public/modules/versecue-bridge.js'), 'utf8');
const localeSource = fs.readFileSync(require.resolve('../public/speech-languages.js'), 'utf8');

function fixture(options = {}) {
  const requests = [], sources = [], timers = new Map(), callbacks = [], origin = 'http://127.0.0.1:47821';
  let number = 0, timerId = 0, microphoneRequests = 0;
  const fakeWindow = {location: {origin}, addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    SpeechLanguage: {detect: () => ({language: 'en', confidence: 1})},
    VerseCue: {state: {speechProvider: 'chrome', nativeEngineReady: false}},
    ChromeSpeech: class OriginalChromeSpeech {}, NativeSpeech: class OriginalNativeSpeech {}};
  const parent = {location: {origin}, postMessage() {}, ChurchKitBridge: {request: async (route, data) => {
    requests.push({route, data});
    if (options.request) { const value = options.request(route, data); if (value !== undefined) return value; }
    if (route.endsWith('/status')) return {available: true, connected: true, phase: 'ready'};
    if (route.endsWith('/start')) return {sessionId: 'session-' + (++number), phase: 'starting'};
    if (route.endsWith('/stop')) return {sessionId: data.sessionId, stopping: true};
    throw new Error('Unexpected route: ' + route);
  }}};
  fakeWindow.parent = parent;
  const navigator = {userAgent: options.browser ? 'Google Chrome/145' : 'Chrome/145 Electron/45.7.0', mediaDevices: {getUserMedia: async () => { microphoneRequests++; throw new Error('Electron must not open the microphone'); }}};
  fakeWindow.navigator = navigator;
  class EventSource {
    constructor(url) { this.url = url; this.listeners = {}; this.closed = false; sources.push(this); }
    addEventListener(name, listener) { this.listeners[name] = listener; }
    close() { this.closed = true; }
    emit(sequence, type, details = {}) {
      const sessionId = new URL(this.url, origin).searchParams.get('sessionId');
      this.listeners.speech({data: JSON.stringify({sessionId, sequence, type, ...details})});
    }
  }
  const context = {window: fakeWindow, navigator, location: {origin}, EventSource,
    document: {getElementById: () => null, querySelector: () => null},
    console, CustomEvent: class {constructor(type) {this.type = type;}},
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, {fn, ms}); return id; },
    clearTimeout: id => timers.delete(id), setInterval() {}, clearInterval() {}};
  vm.createContext(context); vm.runInContext(localeSource, context); vm.runInContext(autoSource, context);
  const originalAuto = fakeWindow.AutoChromeSpeech, originalChrome = fakeWindow.ChromeSpeech, originalNative = fakeWindow.NativeSpeech;
  vm.runInContext(source, context); fakeWindow.ChurchKitVerseBridge.installTransport();
  const make = () => new fakeWindow.AutoChromeSpeech(Object.fromEntries(['onInterim', 'onFinal', 'onGap', 'onStatus', 'onError', 'onLanguage'].map(name => [name, (...args) => callbacks.push({name, args})])));
  return {window: fakeWindow, requests, sources, callbacks, make, originalAuto, originalChrome, originalNative,
    get microphoneRequests() { return microphoneRequests; },
    runTimers(ms) { for (const [id, timer] of [...timers]) if (timer.ms <= ms) { timers.delete(id); timer.fn(); } }};
}
async function settle(predicate) { for (let i = 0; i < 50; i++) { if (predicate()) return; await Promise.resolve(); } throw new Error('Expected asynchronous action did not settle.'); }

test('the adapter uses real-helper capability without exposing fake browser speech or changing Parakeet', async () => {
  const f = fixture();
  assert.notEqual(f.window.AutoChromeSpeech, f.originalAuto);
  assert.equal(f.window.ChromeSpeech, f.originalChrome); assert.equal(f.window.NativeSpeech, f.originalNative);
  assert.equal(f.window.SpeechRecognition, undefined); assert.equal(f.window.webkitSpeechRecognition, undefined);
  assert.equal(f.window.ChurchKitVerseBridge.chromeSpeechSupported(), false);
  await f.window.ChurchKitVerseBridge.prepareChromeSpeech();
  assert.equal(f.window.ChurchKitVerseBridge.chromeSpeechSupported(), true);
  const speech = f.make(); await speech.start({language: 'en-US', localOnly: false});
  assert.equal(f.microphoneRequests, 0);
  assert.equal(f.requests.at(-1).route, '/api/chrome-speech/start');
  assert.deepEqual(JSON.parse(JSON.stringify(f.requests.at(-1).data)), {language: 'en-US', localOnly: false});
  assert.match(f.sources[0].url, /sessionId=session-1&after=0/);
  speech.destroy();
});

test('replayed sequence numbers do not duplicate transcript text and stop waits for the last final and end', async () => {
  const f = fixture(), speech = f.make(); await speech.start({language: 'en-US'});
  const stream = f.sources[0]; stream.emit(1, 'status', {state: 'listening'}); stream.emit(2, 'interim', {text: 'John chapter three'});
  stream.emit(3, 'final', {text: 'John chapter three verse sixteen'}); stream.emit(3, 'final', {text: 'John chapter three verse sixteen'});
  assert.equal(f.callbacks.filter(value => value.name === 'onFinal').length, 1);
  const stopped = speech.stop(); let resolved = false; stopped.then(() => { resolved = true; });
  await settle(() => f.requests.some(value => value.route.endsWith('/stop'))); assert.equal(resolved, false);
  stream.emit(4, 'final', {text: 'For God so loved the world.'}); assert.equal(resolved, false);
  stream.emit(5, 'end'); await stopped;
  assert.equal(f.callbacks.filter(value => value.name === 'onFinal').length, 2); assert.equal(stream.closed, true);
  assert.equal(f.window.ChurchKitVerseBridge.isSpeechBusy(), false);
});

test('fixed Chrome locales retain their dialect through the desktop adapter and transcript metadata', async () => {
  for (const [requested, expected] of [['fr-FR', 'fr-FR'], ['ar-EG', 'ar-EG'], ['ja-JP', 'ja-JP'], ['fr-CA', 'fr-CA']]) {
    const f = fixture(), speech = f.make();
    await speech.start({language: requested, localOnly: false});
    assert.equal(f.requests.find(value => value.route.endsWith('/start')).data.language, expected);
    f.sources[0].emit(1, 'final', {text: 'A phrase in the selected language'});
    const metadata = f.callbacks.find(value => value.name === 'onFinal').args[1];
    assert.equal(metadata.recognitionLanguage, expected); assert.equal(metadata.language, expected); assert.equal(metadata.automatic, false);
    assert.equal(f.microphoneRequests, 0);
    speech.destroy();
  }
});

test('a malformed Chrome locale fails before requesting a helper session', async () => {
  const f = fixture();
  await assert.rejects(f.make().start({language: 'fr_FR', localOnly: false}), /language|locale/i);
  assert.equal(f.requests.some(value => value.route.endsWith('/start')), false);
});

test('fatal errors preserve an unfinished phrase once and end releases the recording resources', async () => {
  const f = fixture(), speech = f.make(); await speech.start({language: 'ro-RO'});
  const stream = f.sources[0]; stream.emit(1, 'interim', {text: 'Fiindcă atât de mult'});
  stream.emit(2, 'error', {code: 'helper-disconnected', message: 'Chrome disconnected', fatal: true});
  stream.emit(3, 'end'); await speech.stop();
  const gaps = f.callbacks.filter(value => value.name === 'onGap'); assert.equal(gaps.length, 1); assert.equal(gaps[0].args[0].partialText, 'Fiindcă atât de mult');
  assert.equal(f.callbacks.filter(value => value.name === 'onError').length, 1); assert.equal(stream.closed, true);
  assert.equal(f.window.ChurchKitVerseBridge.isSpeechBusy(), false);
});

test('a missed replay event fails visibly instead of silently accepting an incomplete transcript', async () => {
  const f = fixture(), speech = f.make(); await speech.start({language: 'en-US'});
  const stream = f.sources[0]; stream.emit(1, 'interim', {text: 'Received words'}); stream.emit(3, 'final', {text: 'Missing predecessor'}); stream.emit(4, 'end');
  assert.equal(f.callbacks.filter(value => value.name === 'onFinal').length, 0);
  assert.equal(f.callbacks.find(value => value.name === 'onError').args[0].code, 'transcript-gap');
  assert.equal(f.callbacks.filter(value => value.name === 'onGap').length, 1);
  assert.equal(f.window.ChurchKitVerseBridge.isSpeechBusy(), false);
});

test('a failed launch clears busy state and a late response after destruction is explicitly stopped', async () => {
  const failed = fixture({request: route => { if (route.endsWith('/start')) throw new Error('Google Chrome was not found'); }});
  await assert.rejects(failed.make().start({language: 'en-US'}), /not found/);
  assert.equal(failed.window.ChurchKitVerseBridge.isSpeechBusy(), false);
  let resolve;
  const f = fixture({request: route => route.endsWith('/start') ? new Promise(done => { resolve = done; }) : undefined});
  const speech = f.make(), pending = speech.start({language: 'en-US'}); await settle(() => !!resolve);
  speech.destroy(); resolve({sessionId: 'late-session'}); await pending;
  await settle(() => f.requests.some(value => value.route.endsWith('/stop') && value.data.sessionId === 'late-session'));
  assert.equal(f.sources.length, 0); assert.equal(f.window.ChurchKitVerseBridge.isSpeechBusy(), false);
});

test('the original automatic language lifecycle drains one helper session before starting the next locale', async () => {
  const f = fixture(), speech = f.make(); await speech.start({language: 'auto', initialLanguage: 'en-US'});
  const first = f.sources[0]; first.emit(1, 'status', {state: 'listening'});
  const switching = speech.changeLanguage('ro-RO'); await settle(() => f.requests.some(value => value.route.endsWith('/stop')));
  assert.equal(f.sources.length, 1);
  first.emit(2, 'final', {text: 'The final English phrase'}); first.emit(3, 'end'); await switching;
  assert.equal(f.sources.length, 2); assert.equal(f.requests.filter(value => value.route.endsWith('/start')).at(-1).data.language, 'ro-RO');
  assert.equal(f.callbacks.find(value => value.name === 'onLanguage').args[0].language, 'ro');
  assert.equal(f.callbacks.find(value => value.name === 'onFinal').args[1].recognitionLanguage, 'en-US');
  speech.destroy();
});

test('ordinary Chrome browser use keeps its original speech provider unchanged', () => {
  const f = fixture({browser: true});
  assert.equal(f.window.AutoChromeSpeech, f.originalAuto); assert.equal(f.window.ChurchKitVerseBridge.usesChromeHelper(), false);
  assert.equal(f.requests.length, 0);
});
