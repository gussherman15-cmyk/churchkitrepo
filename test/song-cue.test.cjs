'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createChurchKitServer} = require('../server/index.cjs');
const {createSongInbox} = require('../server/song-inbox.cjs');
const {onSubnet, privateNetworks} = require('../server/private-network.cjs');
const {createSongAlert} = require('../desktop/song-alert.cjs');

// A one-pixel white JPEG.
const photo = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSgBBwcHCggKEwoKEygaFhooKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKP/AABEIAAEAAQMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/APqmgD//2Q==';
const entry = {requestId: 'a'.repeat(32), group: 'Choir', title: 'O Holy Night'};
const temp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'churchkit-song-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
};

test('SongCue only accepts private addresses on the selected subnet', () => {
  const network = {address: '192.168.0.7', netmask: '255.255.254.0'};
  assert.ok(onSubnet('192.168.1.24', network));
  for (const other of ['192.168.2.24', '10.0.0.2', '127.0.0.1', '8.8.8.8', '::1', 'not-an-address']) {
    assert.equal(onSubnet(other, network), false);
  }
});

test('require group and title or photo, reject invalid text, oversized and malformed photos', t => {
  const inbox = createSongInbox(temp(t));
  const huge = Buffer.from(photo, 'base64');
  huge.writeUInt16BE(40000, huge.indexOf(Buffer.from([0xff, 0xc0])) + 5);
  for (const bad of [
    {group: '  '}, {group: null}, {group: 'x'.repeat(101)}, {title: ' '}, {title: 'x'.repeat(181)},
    {title: 'bad\nsong'}, {title: 42}, {requestId: '../../file'}, {photo: 'SGVsbG8='},
    {photo: huge.toString('base64')}, {photo: 'a'.repeat(2800000)}
  ]) assert.throws(() => inbox.submit({...entry, ...bad}), e => [400, 413].includes(e.songStatus));
  assert.deepEqual(inbox.list(), []);
  assert.throws(() => inbox.photo('../secret'), {statusCode: 404});
});

test('locally saved photos stay out of lists, survive restarts and are removed on delete', t => {
  const dataDir = temp(t);
  let inbox = createSongInbox(dataDir);
  const first = inbox.submit({...entry, group: '  Choir ', title: '', photo});
  assert.deepEqual(first, {id: first.id, group: 'Choir', title: ''});
  assert.equal(inbox.submit({...entry, title: '', photo}), undefined);
  assert.equal(inbox.pending(), 1);
  const second = inbox.submit({...entry, requestId: 'b'.repeat(32), photo});
  inbox.mark({id: second.id, done: true});
  inbox = createSongInbox(dataDir);
  assert.equal(inbox.pending(), 1);
  assert.equal(inbox.list().length, 2);
  assert.equal(inbox.list()[0].done, true);
  assert.ok(inbox.list().every(r => r.hasPhoto && !('photo' in r) && !('requestId' in r)));
  assert.equal(inbox.photo(first.id).toString('base64'), photo);
  inbox.mark({id: second.id, done: false});
  assert.equal(inbox.pending(), 2);
  inbox.remove({id: first.id});
  assert.equal(fs.existsSync(path.join(dataDir, 'SongCue', first.id + '.jpg')), false);
  assert.equal(createSongInbox(dataDir).list().length, 1);
});

test('Windows alert is silent, focuses the operator on click and skips the foreground window', () => {
  const events = [];
  let notification, focused = true;
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor(options) { super(); this.options = options; notification = this; }
    show() { events.push('show'); }
    close() { events.push('close'); }
  }
  const win = {
    isDestroyed: () => false, isFocused: () => focused, isMinimized: () => true,
    flashFrame: state => events.push(state), restore: () => events.push('restore'),
    focus: () => events.push('focus'), webContents: {send: value => events.push(value)}
  };
  const alert = createSongAlert({Notification, getWindow: () => win});
  alert(1);
  assert.deepEqual(events, []);
  focused = false;
  alert(1);
  alert(2);
  assert.ok(notification.options.silent);
  assert.match(notification.options.body, /2 songs/);
  notification.emit('click');
  assert.deepEqual(events, [true, 'show', true, 'close', 'show', 'restore', 'focus', 'churchkit:open-songs']);
});

async function fixture(t) {
  const received = [];
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churchkit-song-api-'));
  let app, origin, headers;
  async function restart(songPort = 0) {
    if (app) await app.close();
    app = createChurchKitServer({dataDir, songPort, onSongSubmitted: n => received.push(n)});
    origin = await app.listen(0);
    const page = await fetch(origin, {headers: {Connection: 'close'}});
    const cookie = page.headers.get('set-cookie').split(';')[0];
    await page.arrayBuffer();
    headers = {Cookie: cookie, Origin: origin, 'X-ChurchKit-Client': '1', 'Content-Type': 'application/json'};
  }
  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, {recursive: true, force: true});
  });
  await restart();
  const operator = (route = '', data) => fetch(origin + '/api/songs' + route, {
    headers, ...(data ? {method: 'POST', body: JSON.stringify(data)} : {})
  });
  return {app, headers, origin, operator, received, restart, dataDir};
}

test('operator authentication, closed defaults and the update guard apply to SongCue', async t => {
  const {app, origin, operator} = await fixture(t);
  assert.equal((await fetch(origin + '/api/songs')).status, 401);
  assert.equal((await operator()).status, 200);
  assert.equal((await (await operator()).json()).active, false);
  assert.equal((await operator('/qr.svg')).status, 404);
  assert.equal((await operator('/start', {address: '127.0.0.1'})).status, 400);
  app.freezeForUpdate();
  assert.equal((await operator('/start', {address: '127.0.0.1'})).status, 503);
  app.cancelUpdate();
});

test('phone form writes once, alerts only the operator and keeps the QR when closed', {timeout: 20000}, async t => {
  const address = privateNetworks()[0]?.address;
  if (!address) return t.skip('No private IPv4 interface available');
  const {app, origin, operator, headers, received} = await fixture(t);
  const start = async () => {
    const response = await operator('/start', {address});
    assert.equal(response.status, 200);
    return (await response.json()).url;
  };
  const url = await start();
  assert.match(new URL(url).pathname, /^\/[a-z2-9]{10}$/);
  assert.throws(() => app.assertCanUpdate(), /SongCue/);
  assert.equal((await operator('/start', {address})).status, 400);
  assert.equal((await operator('/qr.svg')).headers.get('content-type'), 'image/svg+xml');
  const remote = new URL(url).origin;
  const send = (body, options) => fetch(url, {
    method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    headers: {Origin: remote, 'X-SongCue': '1', 'Content-Type': 'application/json', ...options}
  });
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /What are you singing/);
  assert.match(page.headers.get('content-security-policy'), /img-src 'self' data: blob:/);
  for (const name of ['form.js', 'form.css', 'mark.svg', 'font.ttf']) assert.equal((await fetch(url + '/' + name)).status, 200);
  assert.equal((await fetch(remote + '/api/songs')).status, 404);
  assert.equal((await fetch(remote + '/api/song-library')).status, 404);
  assert.equal((await fetch(remote + '/api/song-library/prepare')).status, 404);
  assert.equal((await fetch(remote + '/song-ocr/eng.traineddata')).status, 404);
  assert.equal((await fetch(remote + '/api/bootstrap')).status, 404);
  assert.equal((await send(entry, {Origin: 'https://example.org'})).status, 403);
  assert.equal((await send(entry, {'X-SongCue': '0'})).status, 403);
  assert.equal((await send({...entry, group: ''})).status, 400);
  assert.deepEqual(received, []);

  const signal = AbortSignal.timeout(10000);
  const stream = (await fetch(origin + '/api/events', {headers, signal})).body.getReader();
  const audience = (await fetch(origin + '/api/output/events', {signal})).body.getReader();
  try {
    const first = (await audience.read()).value;
    assert.doesNotMatch(Buffer.from(first).toString(), /event: songs/);
    const body = {...entry, photo};
    for (let i = 0; i < 2; i++) {
      const response = await send(body);
      assert.equal(response.status, 201);
      assert.deepEqual(await response.json(), {ok: true});
    }
    assert.deepEqual(received, [1]);
    const state = await (await operator()).json();
    assert.equal(state.songs.length, 1);
    const id = state.songs[0].id, route = '/' + id + '/photo';
    const file = await operator(route);
    assert.equal(file.headers.get('content-type'), 'image/jpeg');
    assert.equal(Buffer.from(await file.arrayBuffer()).toString('base64'), photo);
    assert.equal((await fetch(origin + '/api/songs' + route)).status, 401);
    assert.equal((await fetch(remote + '/api/songs' + route)).status, 404);
    assert.equal((await fetch(url + route)).status, 404);
    let operatorText = '';
    while (!operatorText.includes('O Holy Night')) operatorText += Buffer.from((await stream.read()).value).toString();
    assert.match(operatorText, /event: songs/);
    assert.ok(!operatorText.includes(photo));
    const output = await fetch(origin + '/api/output/scripture', {headers, method: 'POST',
      body: JSON.stringify({reference: 'John 1:1', text: 'In the beginning'})});
    assert.equal(output.status, 200);
    let audienceText = '';
    while (!audienceText.includes('John 1:1')) audienceText += Buffer.from((await audience.read()).value).toString();
    assert.doesNotMatch(audienceText, /event: songs|O Holy Night|Choir/);
    assert.equal((await operator('/mark', {id, done: true})).status, 200);
    assert.equal((await operator('/delete', {id})).status, 200);
    assert.deepEqual(received, [1]);
    assert.equal((await operator(route)).status, 404);
  } finally {
    await Promise.all([stream.cancel(), audience.cancel()]);
  }
  await operator('/stop', {});
  assert.doesNotThrow(() => app.assertCanUpdate());
  const closed = await (await fetch(url)).text();
  assert.match(closed, /Song submissions are currently closed/);
  assert.doesNotMatch(closed, /<form/);
  assert.equal((await send(entry)).status, 409);
  assert.deepEqual(received, [1]);
  assert.equal(await start(), url);
  assert.match(await (await fetch(url)).text(), /What are you singing/);
});

test('same QR survives restart, update freeze and deliberate replacement', {timeout: 20000}, async t => {
  const address = privateNetworks()[0]?.address;
  if (!address) return t.skip('No private IPv4 interface available');
  const {operator, restart, received, app} = await fixture(t);
  const state = async () => (await operator()).json();
  const qr = async () => (await operator('/qr.svg')).text();
  const initial = await (await operator('/start', {address})).json();
  const url = initial.url, svg = await qr();
  await operator('/stop', {});
  app.freezeForUpdate();
  assert.equal((await operator('/regenerate', {expectedUrl: url, address})).status, 503);
  app.cancelUpdate();
  assert.equal((await state()).url, url);
  assert.equal(await qr(), svg);
  await operator('/start', {address});
  await restart();
  assert.equal((await state()).active, false);
  assert.equal((await state()).online, true);
  assert.equal((await state()).url, url);
  assert.equal(await qr(), svg);
  assert.match(await (await fetch(url)).text(), /currently closed/);
  assert.equal((await operator('/start', {address: '127.0.0.1'})).status, 400);
  assert.equal((await operator('/start', {address, previousLink: url})).status, 400);
  assert.equal((await operator('/regenerate', {expectedUrl: 'stale', address})).status, 400);
  assert.equal(await qr(), svg);
  const next = await (await operator('/regenerate', {expectedUrl: url, address})).json();
  assert.notEqual(next.url, url);
  assert.notEqual(await qr(), svg);
  assert.equal(next.active, false);
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await fetch(url + '/form.js')).status, 404);
  assert.match(await (await fetch(next.url)).text(), /currently closed/);
  await restart();
  assert.equal((await state()).url, next.url);
  await operator('/start', {address});
  const post = target => fetch(target, {method: 'POST', headers: {Origin: new URL(target).origin,
    'X-SongCue': '1', 'Content-Type': 'application/json'}, body: JSON.stringify(entry)});
  assert.equal((await post(url)).status, 404);
  assert.equal((await post(next.url)).status, 201);
  assert.deepEqual(received, [1]);
  const live = await (await operator('/regenerate', {expectedUrl: next.url, address})).json();
  assert.equal(live.active, true);
  assert.equal((await post(next.url)).status, 404);
  assert.equal(live.songs.length, 1);
});

test('adopt a previous printed link only for the matching private network and port', async t => {
  const address = privateNetworks()[0]?.address;
  if (!address) return t.skip('No private IPv4 interface available');
  const {operator, restart, dataDir} = await fixture(t);
  const {url} = await (await operator('/start', {address})).json();
  const port = Number(new URL(url).port);
  fs.unlinkSync(path.join(dataDir, 'SongCue', 'link.json'));
  await restart(port);
  for (const previousLink of ['https://example.org/abcdefghjk', url + '?test', url + '/file', url.replace(address, '127.0.0.1')]) {
    assert.equal((await operator('/start', {address, previousLink})).status, 400);
  }
  const old = await (await operator('/start', {address, previousLink: url + '/'})).json();
  assert.equal(old.url, url);
  await restart(port);
  assert.equal((await (await operator()).json()).url, url);
  assert.match(await (await fetch(url)).text(), /currently closed/);
});

test('a malformed saved link stays offline and does not stop the ChurchKit workspace', async t => {
  const {operator, dataDir, restart} = await fixture(t);
  const dir = path.join(dataDir, 'SongCue');
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, 'link.json'), JSON.stringify({address: '0.0.0.0', port: 47823, code: 'abcdefghjk'}));
  await restart();
  const state = await (await operator()).json();
  assert.equal(state.online, false);
  assert.equal(state.url, '');
  assert.match(state.error, /invalid/);
});

test('operator photo text persists with the original title and cannot outlive a deleted entry',t=>{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'churchkit-transcription-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const inbox = createSongInbox(dir);
  const row = inbox.submit({...entry,photo});
  const plain = inbox.submit({...entry,requestId:'b'.repeat(32)});
  const reading = {id:row.id,language:'ron',text:'Cântă inimă\r\nVersul doi'};
  assert.throws(()=>inbox.recognise({...reading,language:'../eng'}));
  assert.throws(()=>inbox.recognise({...reading,text:'x'.repeat(12001)}));
  assert.throws(()=>inbox.recognise({...reading,id:plain.id}));
  inbox.recognise(reading);
  inbox.mark({id:row.id,done:true});
  const restored = createSongInbox(dir);
  assert.deepEqual(restored.reading(row.id),{title:entry.title,text:'Cântă inimă\nVersul doi',language:'ron'});
  assert.equal(restored.list().find(item=>item.id===row.id).reading.language,'ron');
  restored.remove({id:row.id});
  assert.throws(()=>restored.reading(row.id));
  assert.throws(()=>restored.recognise(reading));
  assert.ok(!fs.readFileSync(path.join(dir,'SongCue','inbox.json'),'utf8').includes('Versul doi'));
});
