'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {PassThrough} = require('node:stream');
const {setTimeout: pause} = require('node:timers/promises');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {createCapture, PacketReader} = require('../native/worker.cjs');
const {createChurchKitServer} = require('../server/index.cjs');
const {createAudioCue} = require('../server/audio-cue.cjs');

function packet(sequence, sample = 16384) {
  const data = Buffer.alloc(648);
  data.write('CKA1');
  data.writeUInt32LE(sequence, 4);
  for (let pos = 8; pos < data.length; pos += 2) data.writeInt16LE(sample, pos);
  return data;
}

function fixture(watchdogMs = 5000) {
  const children = [];
  const capture = createCapture('audio.exe', {watchdogMs, launch(file, args, options) {
    assert.equal(file, 'audio.exe');
    assert.equal(options.shell, false);
    assert.deepEqual(args, ['capture', 'mixer']);
    const child = Object.assign(new EventEmitter(), {
      stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(),
      kill() { this.killed = true; }
    });
    children.push(child);
    return child;
  }});
  return {capture, children};
}

async function until(check) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await pause(20);
  }
  assert.fail('Audio condition timed out.');
}

test('audio parser handles fragmented and combined packets, wrap, loss and bad ordering', () => {
  const parsed = [];
  const reader = new PacketReader();
  const data = Buffer.concat([packet(0, -32768),packet(2, 8),packet(3, 32767)]);
  for (let p = 0; p < data.length; p += 911) {
    reader.read(data.subarray(p, p + 911), pcm => parsed.push(pcm.readInt16LE()));
  }
  assert.deepEqual(parsed, [-32768,8,32767]);
  assert.equal(reader.dropped, 1);
  assert.throws(() => reader.read(packet(2), () => {}), /order/);
  assert.throws(() => reader.read(Buffer.alloc(648), () => {}), /Unexpected/);
  reader.next = 0xffffffff;
  reader.read(Buffer.concat([packet(0xffffffff),packet(0)]), () => {});
  assert.equal(reader.dropped, 1);
});

test('two users share one child and late events from an old session cannot close its replacement', async () => {
  const {capture, children} = fixture();
  const a = [], b = [];
  const first = capture.subscribe('mixer', data => a.push(data[0]), assert.fail);
  const second = capture.subscribe('mixer', data => b.push(data[0]), assert.fail);
  assert.equal(children.length, 1);
  assert.throws(() => capture.subscribe('other', () => {}, assert.fail), /switching/);
  children[0].stdout.write(packet(0, 42));
  await Promise.all([first.ready, second.ready]);
  first.release();
  first.release();
  assert.ok(!children[0].killed);
  children[0].stdout.write(packet(1, 43));
  assert.deepEqual(a, [42]);
  assert.deepEqual(b, [42,43]);
  second.release();
  assert.ok(children[0].killed);
  assert.equal(capture.active, false);
  const fresh = capture.subscribe('mixer', () => {}, assert.fail);
  children[0].emit('close', 1);
  children[1].stdout.write(packet(0));
  await fresh.ready;
  fresh.release();
  capture.close();
  assert.throws(() => capture.subscribe('mixer', () => {}, assert.fail), /closing/);
});

test('unplug and startup timeout release capture and notify the operator', async () => {
  const {capture, children} = fixture(90);
  let message;
  const first = capture.subscribe('mixer', () => {}, error => {message = error.message;});
  children[0].stderr.write('The mixer disconnected');
  children[0].emit('close', 1);
  await assert.rejects(first.ready, /disconnected/);
  assert.match(message, /disconnected/);
  const second = capture.subscribe('mixer', () => {}, error => {message = error.message;});
  const alive = setTimeout(() => {}, 1000);
  try { await assert.rejects(second.ready, /timed out/); } finally { clearTimeout(alive); }
  assert.equal(capture.active, false);
  assert.ok(children[1].killed);
});

test('native AudioCue does not accept browser injection and releases only its own input', {timeout:10000}, async t => {
  const {capture, children} = fixture();
  const audio = createAudioCue({port:0, native:capture});
  const ip = audio.status().addresses[0];
  if (!ip) return t.skip('No private network adapter.');
  const verse = capture.subscribe('mixer', () => {}, assert.fail);
  const timer = setInterval(() => children[0].stdout.write(packet(sequence++)), 25);
  let sequence = 0;
  try {
    const state = await audio.start(ip, 'mixer');
    await verse.ready;
    assert.equal(children.length, 1);
    assert.equal(state.nativeActive, true);
    assert.equal(state.peak, 50);
    assert.ok(state.frames >= 1);
    assert.throws(() => audio.push('AAAA'), /already supplying/);
    await audio.stop();
    assert.ok(capture.active);
    verse.release();
    assert.ok(!capture.active);
  } finally {
    clearInterval(timer);
    verse.release();
    await audio.stop();
    capture.close();
  }
});

test('preview requires a single-use entry and authenticated POST, then streams only raw PCM to VerseCue', {timeout:15000}, async () => {
  const {capture, children} = fixture();
  capture.devices = async () => [{id:'mixer',name:'Test mixer',preferred:true}];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-native-test-'));
  const entryPath = '/preview/' + 'a'.repeat(64);
  const app = createChurchKitServer({dataDir:dir, nativePreview:{entryPath,capture}});
  let reader;
  try {
    const origin = await app.listen(0);
    const get = (url, options = {}) => fetch(origin + url, {redirect:'manual', signal:AbortSignal.timeout(6000), ...options});
    assert.equal((await get('/')).status, 401);
    const entry = await get(entryPath);
    assert.equal(entry.status, 303);
    assert.equal((await get(entryPath)).status, 401);
    const cookie = entry.headers.get('set-cookie').split(';')[0];
    const headers = {origin,cookie,'content-type':'application/json','x-churchkit-client':'1'};
    assert.equal((await get('/', {headers})).status, 200);
    assert.equal((await (await get('/api/bootstrap',{headers})).json()).nativePreview,true);
    assert.equal((await get('/api/native/inputs')).status, 401);
    assert.equal((await (await get('/api/native/inputs', {headers})).json())[0].name,'Test mixer');
    const send = {method:'POST', headers, body:JSON.stringify({deviceId:'mixer'})};
    assert.equal((await get('/api/native/verse', {...send,headers:{...headers, origin:'https://example.org'}})).status,403);
    assert.equal(children.length,0);
    const response = get('/api/native/verse',send);
    await until(() => children.length === 1);
    children[0].stdout.write(packet(0, -2048));
    const stream = await response;
    assert.equal(stream.headers.get('x-churchkit-format'), 's16le-16000-mono');
    reader = stream.body.getReader();
    const {value} = await reader.read();
    assert.equal(Buffer.from(value).readInt16LE(), -2048);
    assert.throws(() => app.assertCanUpdate(), /native audio/);
    await reader.cancel();
    await until(() => children[0].killed);
    assert.equal(capture.active,false);
    app.assertCanUpdate();
  } finally {
    await reader?.cancel().catch(() => {});
    await app.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('closing a window with both event streams connected does not write after end', {timeout:10000}, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'ck-native-close-'));
  const app = createChurchKitServer({dataDir:dir});
  let shutdown;
  try {
    const origin = await app.listen(0);
    const root = await fetch(origin);
    const cookie = root.headers.get('set-cookie').split(';')[0];
    await root.text();
    const headers = {cookie,origin};
    const operator = await fetch(origin+'/api/events',{headers});
    const screen = await fetch(origin+'/api/output/events',{headers});
    shutdown = app.close();
    const events = await Promise.all([operator.text(),screen.text(),shutdown]);
    assert.match(events[0],/ChurchKit connected/);
    assert.match(events[1],/ChurchKit connected/);
  } finally {
    await (shutdown || app.close());
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('a lost operator window stops native broadcasting while projector disconnects do not', {timeout:15000}, async t => {
  const {capture,children} = fixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'ck-native-lost-'));
  const entryPath = '/preview/' + 'c'.repeat(64);
  const app = createChurchKitServer({dataDir:dir,nativePreview:{entryPath,capture}});
  let timer, events, screen;
  try {
    const origin = await app.listen(0);
    const entry = await fetch(origin+entryPath,{redirect:'manual'});
    const cookie = entry.headers.get('set-cookie').split(';')[0];
    const headers = {origin,cookie,'content-type':'application/json','x-churchkit-client':'1'};
    const get = route => fetch(origin+route,{headers,signal:AbortSignal.timeout(7500)});
    const state = () => get('/api/audio/status').then(r=>r.json());
    const address = (await state()).addresses[0];
    if (!address) return t.skip('No private network adapter.');
    events = await get('/api/events');
    screen = await get('/api/output/events');
    let sequence = 0;
    timer = setInterval(() => children[0]?.stdout.write(packet(sequence++)),25);
    const result = await fetch(origin+'/api/audio/start',{method:'POST',headers,
      body:JSON.stringify({address,deviceId:'mixer'}),signal:AbortSignal.timeout(6500)});
    assert.equal((await result.json()).nativeActive,true);
    await screen.body.cancel();
    await pause(75);
    assert.ok((await state()).active);
    await events.body.cancel();
    await until(() => children[0].killed);
    assert.equal((await state()).active,false);
    assert.equal(capture.active,false);
  } finally {
    clearInterval(timer);
    await events?.body.cancel().catch(()=>{});
    await screen?.body.cancel().catch(()=>{});
    await app.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
