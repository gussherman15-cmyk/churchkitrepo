'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {randomInt} = require('node:crypto');
const {privateNetworks, onSubnet} = require('./private-network.cjs');
const {createSongInbox, reject, MAX_BODY} = require('./song-inbox.cjs');

const PORT = 47823;

function formAssets(route) {
  const read = name => fs.readFileSync(path.join(__dirname, '../public', name));
  return new Map([
    [route + '/', ['text/html; charset=utf-8', read('song-form/index.html')]],
    [route + '/form.css', ['text/css; charset=utf-8', read('song-form/form.css')]],
    [route + '/form.js', ['text/javascript; charset=utf-8', read('song-form/form.js')]],
    [route + '/font.ttf', ['font/ttf', read('fonts/KumbhSans-variable.ttf')]],
    [route + '/mark.svg', ['image/svg+xml', read('mark.svg')]]
  ]);
}

async function readSubmission(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') reject(415, 'Use the song form.');
  if (Number(req.headers['content-length']) > MAX_BODY) reject(413, 'Choose a smaller photo.');
  let length = 0;
  const chunks = [];
  for await (const chunk of req.iterator({destroyOnReturn: false})) {
    length += chunk.length;
    if (length > MAX_BODY) reject(413, 'Choose a smaller photo.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { reject(400, 'Please check your song and try again.'); }
}

// Only this separate listener accepts phone connections. It has no routes for
// inbox reads, saved photos, operator commands or the audience snapshot.
function phoneHandler(session, receive) {
  const assets = formAssets(session.route);
  const attempts = new Map();
  let uploads = 0;
  function limit(ip) {
    const now = Date.now();
    for (const [key, item] of attempts) if (item.until <= now) attempts.delete(key);
    const item = attempts.get(ip) || {until: now + 60000, count: 0};
    if (++item.count > 12 || (!attempts.has(ip) && attempts.size >= 512)) {
      reject(429, 'Too many attempts. Wait a minute and try again.');
    }
    attempts.set(ip, item);
  }
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'");
    try {
      const remote = req.socket.remoteAddress;
      if (!session.host || req.headers.host !== session.host || !onSubnet(remote, session.network)) {
        reject(403, 'Join the church Wi-Fi and scan the code again.');
      }
      if (req.method === 'GET') {
        if (req.url === session.route) {
          res.writeHead(302, {Location: session.route + '/'});
          return res.end();
        }
        const asset = assets.get(req.url);
        if (!asset) {
          res.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8'});
          return res.end('This link is no longer valid. Ask the team for the latest SongCue QR code.');
        }
        res.writeHead(200, {'Content-Type': asset[0]});
        return res.end(asset[1]);
      }
      if (req.method !== 'POST' || req.url !== session.route) reject(404, 'Scan the current QR code and try again.');
      if (req.headers.origin !== 'http://' + session.host || req.headers['x-songcue'] !== '1') reject(403, 'Use the song form.');
      limit(remote);
      if (uploads >= 6) reject(503, 'Several photos are arriving. Try again in a moment.');
      uploads++;
      try { receive(await readSubmission(req)); }
      finally { uploads--; }
      res.writeHead(201, {'Content-Type': 'application/json'});
      res.end('{"ok":true}');
    } catch (error) {
      if (res.destroyed) return;
      // Never return file paths, system errors or other submissions to a phone.
      res.writeHead(error.songStatus || 500, {'Content-Type': 'application/json', Connection: 'close'});
      res.end(JSON.stringify({error: error.songStatus ? error.message : 'ChurchKit could not save this song. Please tell the operator.'}));
    }
  };
}

function createSongCue({dataDir, port = PORT, onChange = () => {}}) {
  const inbox = createSongInbox(dataDir);
  let current = null, lastError = '';

  function summary() {
    return {active: !!current?.server.listening, pending: inbox.pending()};
  }
  function status() {
    return {
      ...summary(), url: current?.url || '', address: current?.network.address || '',
      networks: privateNetworks().map(({name, address}) => ({name, address})),
      error: lastError, songs: inbox.list()
    };
  }
  function changed(received) {
    // Notifications are best effort. A delivery problem must not cause a
    // successfully saved song to be retried or announced a second time.
    try { onChange({...summary(), received}); }
    catch (error) { console.warn('SongCue alert failed:', error.message); }
  }
  async function start(address) {
    if (current) throw new Error('Close the current song form before opening another one.');
    const network = privateNetworks().find(n => n.address === address);
    if (!network) throw new Error('Choose the private network used by the singers.');
    inbox.pending(); // Check that saved songs are readable before sharing.
    const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
    const code = Array.from({length: 10}, () => alphabet[randomInt(alphabet.length)]).join('');
    const session = {network, route: '/' + code};
    const server = http.createServer({headersTimeout: 10000, requestTimeout: 30000}, phoneHandler(session, body => {
      if (current !== session || !session.host) reject(410, 'The song form has closed.');
      const received = inbox.submit(body);
      if (received) changed(received);
    }));
    server.maxConnections = 48;
    server.setTimeout(30000, socket => socket.destroy());
    current = session;
    session.server = server;
    lastError = '';
    try {
      await new Promise((resolve, rejectStart) => {
        server.once('error', rejectStart);
        server.listen(port, address, () => {
          server.removeListener('error', rejectStart);
          resolve();
        });
      });
      if (current !== session) throw new Error('The song form was closed.');
      server.on('error', error => { if (current === session) void stop(error.message); });
      session.host = address + ':' + server.address().port;
      session.url = 'http://' + session.host + session.route;
      session.qr = require('./vendor/uqr.cjs').renderSVG(session.url, {border: 4, ecc: 'M'});
      changed();
    } catch (error) {
      if (current === session) await stop();
      if (error.code === 'EADDRINUSE') throw new Error('SongCue port ' + port + ' is in use. Close the other instance and try again.');
      throw error;
    }
  }
  async function stop(reason = '') {
    if (!current) return;
    const old = current;
    current = null;
    old.host = '';
    lastError = reason;
    const closed = new Promise(resolve => old.server.close(resolve));
    old.server.closeAllConnections();
    changed();
    await closed;
  }

  return {
    start, stop, summary, status,
    get running() { return !!current; },
    qr: () => current?.qr,
    photo: inbox.photo,
    mark(body) { inbox.mark(body); changed(); },
    remove(body) { inbox.remove(body); changed(); }
  };
}

module.exports = {createSongCue, PORT};
