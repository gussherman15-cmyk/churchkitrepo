'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {ChromeSpeechHelper, browserVersion, validateCommand, createSSEParser} = require('../public/speech-helper.js');

function fixture(options = {}) {
  const posted = [], recognizers = [], tracks = [], calls = {getUserMedia: 0, close: 0};
  const makeStream = () => {
    const track = {kind: 'audio', readyState: 'live', stops: 0, addEventListener() {}, stop() { this.readyState = 'ended'; this.stops++; }};
    tracks.push(track); return {getTracks: () => [track], getAudioTracks: () => [track]};
  };
  class Recognition {
    constructor() { recognizers.push(this); this.processLocally = true; }
    start(track) { this.track = track; this.starts = (this.starts || 0) + 1; this.onstart?.(); }
    stop() { options.beforeStopEnd?.(this); this.onend?.(); }
    abort() { this.aborted = true; this.onend?.(); }
    result(items) { const results = items.map(([text, final]) => Object.assign([{transcript: text}], {isFinal: final})); this.onresult?.({resultIndex: 0, results}); }
  }
  const navigator = {userAgent: 'Mozilla/5.0 Chrome/135.0.0.0 Safari/537.36', vendor: 'Google Inc.', permissions: {query: async () => ({state: options.permission || 'granted'})}, mediaDevices: {
    getUserMedia: async constraints => { calls.getUserMedia++; calls.constraints = constraints; return options.getUserMedia ? options.getUserMedia(makeStream) : makeStream(); }, enumerateDevices: async () => []
  }};
  const window = {navigator, isSecureContext: true, setTimeout, clearTimeout, addEventListener() {}, close() { calls.close++; }, localStorage: {getItem: () => '', setItem() {}}};
  const fetch = async (url, init) => {
    const data = JSON.parse(init.body || '{}'); posted.push({url, data});
    if (options.fetch) return options.fetch(url, init, data);
    return {ok: true, json: async () => ({accepted: true})};
  };
  const helper = new ChromeSpeechHelper({window, navigator, Recognition, fetch, token: 'a'.repeat(64), stopWait: 20, eventTimeout: 100});
  helper.connected = true; helper.permission = options.permission || 'granted';
  const start = async (id = 'session-1', language = 'en-US') => { await helper.handleCommand({type: 'start', sessionId: id, language, localOnly: false}); await helper.current?.capturePromise; await helper.delivery; return helper.current; };
  const events = type => posted.filter(p => p.url.endsWith('/event') && (!type || p.data.type === type)).map(p => p.data);
  return {helper, navigator, recognizers, tracks, posted, calls, start, events, makeStream};
}

test('requires actual Chrome branding/version and bounds SSE parsing across chunks', () => {
  assert.equal(browserVersion({userAgent: 'Chrome/135.0.0.0', vendor: 'Google Inc.'}), 135);
  assert.equal(browserVersion({userAgent: 'Chrome/135.0.0.0 Electron/45.0.0', vendor: 'Google Inc.'}), 0);
  assert.equal(browserVersion({userAgent: 'Chrome/135.0.0.0 Edg/135.0.0.0', vendor: 'Google Inc.'}), 0);
  assert.equal(browserVersion({userAgent: 'Chrome/135.0.0.0', vendor: 'Google Inc.', userAgentData: {brands: [{brand: 'Chromium'}]}}), 0);
  const received = [], parse = createSSEParser(item => received.push(item));
  parse(': heartbeat\r\nevent: com'); parse('mand\r\ndata: {"type":"start","sessionId":"one","language":"ro-RO","localOnly":false}\r\n\r\n');
  assert.equal(received.length, 1); assert.equal(received[0].language, 'ro-RO');
  assert.throws(() => parse('x'.repeat(65537)), /too large/);
});

test('permission prompt waits for explicit helper Start and duplicate start is idempotent', async () => {
  const f = fixture({permission: 'prompt'}); await f.start();
  assert.equal(f.calls.getUserMedia, 0);
  assert.equal(f.events('status')[0].state, 'waiting-permission');
  await f.helper.startFromButton(); await f.helper.delivery;
  assert.equal(f.calls.getUserMedia, 1); assert.equal(f.recognizers[0].track, f.tracks[0]);
  await f.start(); assert.equal(f.calls.getUserMedia, 1); assert.equal(f.recognizers.length, 1);
  await f.helper.finish(f.helper.current); assert.equal(f.tracks[0].readyState, 'ended');
});

test('the helper sends selected and custom locales to Chrome without substituting English', async () => {
  const f = fixture(), views = [];
  f.helper.view = (...args) => views.push(args);
  for (const [language, expected, label] of [['FR-fr', 'fr-FR', 'French'], ['ar-EG', 'ar-EG', 'Arabic'], ['cmn-Hant-TW', 'cmn-Hant-TW', 'Chinese'], ['fr-CA', 'fr-CA', 'French']]) {
    const session = await f.start('session-' + language, language), recognition = f.recognizers.at(-1);
    assert.equal(recognition.lang, expected); assert.equal(recognition.processLocally, false);
    assert.ok(views.some(([title]) => title.startsWith('Listening in ') && title.includes(label)));
    await f.helper.finish(session);
  }
  assert.ok(f.tracks.every(track => track.readyState === 'ended'));
});

test('invalid locale commands never acquire a microphone and unavailable locales fail visibly', async () => {
  const f = fixture();
  for (const language of ['auto', 'en_US', 'fr-FR\n', '<script>', 'und']) {
    assert.throws(() => validateCommand({type: 'start', sessionId: 'invalid', language, localOnly: false}), /valid language locale/);
    await assert.rejects(f.start('invalid', language), /valid language locale/);
  }
  assert.equal(f.calls.getUserMedia, 0);
  const session = await f.start('arabic', 'ar-EG');
  f.recognizers[0].onerror({error: 'language-not-supported'});
  assert.equal(f.tracks[0].readyState, 'ended');
  await f.helper.delivery; await new Promise(resolve => setImmediate(resolve)); await session.finishPromise;
  const error = f.events('error')[0];
  assert.equal(error.code, 'language-not-supported'); assert.equal(error.fatal, true);
  assert.match(error.message, /Arabic.*ar-EG/); assert.match(error.message, /another language or dialect/);
  assert.equal(f.recognizers.length, 1);
});

test('final slots are delivered once and orderly stop preserves a real last final', async () => {
  const f = fixture({beforeStopEnd: rec => rec.result([['In the beginning', true], ['was the Word', true]])});
  const session = await f.start(), rec = f.recognizers[0];
  rec.result([['In the beginning', true], ['was the', false]]);
  rec.result([['In the beginning', true], ['was the Word', false]]);
  await f.helper.finish(session); await f.helper.delivery;
  assert.deepEqual(f.events('final').map(e => [e.text, e.interimFallback]), [['In the beginning', false], ['was the Word', false]]);
  assert.equal(f.events('end').length, 1); assert.equal(f.tracks[0].readyState, 'ended');
  assert.deepEqual(f.events().map(e => e.sequence), f.events().map((_, i) => i + 1));
});

test('stop promotes only unconfirmed interim with its fallback flag and blocks late results', async () => {
  const f = fixture(), session = await f.start(), rec = f.recognizers[0];
  rec.result([['A pending phrase', false]]); await f.helper.finish(session);
  rec.result([['A late result after shutdown', true]]); await f.helper.delivery;
  assert.deepEqual(f.events('final').map(e => [e.text, e.interimFallback]), [['A pending phrase', true]]);
  assert.equal(f.events('end').length, 1);
});

test('stream loss releases tracks immediately and retires that session across reconnect', async () => {
  const f = fixture(); await f.start();
  const lost = f.helper.connectionLost(new Error('disconnected'));
  assert.equal(f.tracks[0].readyState, 'ended'); await lost;
  f.helper.connected = true; await f.start('session-1');
  assert.equal(f.calls.getUserMedia, 1);
  await f.start('session-2'); assert.equal(f.calls.getUserMedia, 2);
  await f.helper.finish(f.helper.current);
});

test('fatal service denial releases microphone before any terminal event acknowledgment', async () => {
  let block = false, release;
  const f = fixture({fetch: async () => { if (block) await new Promise(resolve => { release = resolve; }); return {ok: true, json: async () => ({accepted: true})}; }});
  await f.start(); block = true;
  f.recognizers[0].onerror({error: 'service-not-allowed'});
  assert.equal(f.tracks[0].readyState, 'ended');
  await new Promise(resolve => setImmediate(resolve)); block = false; release();
  await f.helper.delivery; await new Promise(resolve => setImmediate(resolve)); await f.helper.delivery;
  assert.equal(f.events('error')[0].fatal, true); assert.equal(f.recognizers.length, 1);
});

test('permission denial ends without a microphone or automatic retry', async () => {
  const f = fixture({getUserMedia: async () => { throw Object.assign(new Error('denied'), {name: 'NotAllowedError'}); }});
  await f.start(); await f.helper.delivery;
  assert.equal(f.calls.getUserMedia, 1); assert.equal(f.recognizers.length, 0); assert.equal(f.events('error')[0].code, 'not-allowed');
  await f.start(); assert.equal(f.calls.getUserMedia, 1);
});

test('event network retry preserves sequence, and a second failure aborts the command stream', async () => {
  let failures = 1, commandAborted = false;
  const f = fixture({fetch: async () => { if (failures-- > 0) throw new Error('network'); return {ok: true, json: async () => ({accepted: true})}; }});
  await f.start(); assert.equal(f.events()[0].sequence, f.events()[1].sequence);
  f.helper.connectionController = {abort() { commandAborted = true; }};
  failures = 2; f.recognizers[0].result([['Connection fails here', false]]);
  await f.helper.delivery;
  assert.equal(f.tracks[0].readyState, 'ended'); assert.equal(commandAborted, true); assert.equal(f.helper.connected, false);
});

test('a stopped pending permission request cannot start a late microphone stream', async () => {
  let resolveStream;
  const f = fixture({getUserMedia: make => new Promise(resolve => { resolveStream = () => resolve(make()); })});
  await f.helper.handleCommand({type: 'start', sessionId: 'pending', language: 'en-US', localOnly: false});
  const session = f.helper.current; await f.helper.finish(session); resolveStream(); await session.capturePromise;
  assert.equal(f.tracks[0].readyState, 'ended'); assert.equal(f.recognizers.length, 0);
});

test('shutdown releases tracks and attempts to close only the helper window', async () => {
  const f = fixture(); await f.start(); await f.helper.handleCommand({type: 'shutdown'});
  assert.equal(f.tracks[0].readyState, 'ended'); assert.equal(f.calls.close, 1); assert.equal(f.helper.disposed, true);
});
