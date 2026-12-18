'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {randomInt} = require('node:crypto');
const {privateIP, privateNetworks, onSubnet} = require('./private-network.cjs');
const {readJSON, writeJSON} = require('./storage.cjs');
const {createSongInbox, reject, MAX_BODY} = require('./song-inbox.cjs');

const PORT = 47823;

const CODE = /^[abcdefghjkmnpqrstuvwxyz23456789]{10}$/;
const CLOSED = 'Song submissions are currently closed.';

function newCode(previous) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  let code;
  do {
    code = Array.from({length: 10}, () => alphabet[randomInt(alphabet.length)]).join('');
  } while (code === previous);
  return code;
}

function formAssets() {
  const read = name => fs.readFileSync(path.join(__dirname, '../public', name));
  return new Map([
    ['/', ['text/html; charset=utf-8', read('song-form/index.html')]],
    ['/closed', ['text/html; charset=utf-8', read('song-form/closed.html')]],
    ['/form.css', ['text/css; charset=utf-8', read('song-form/form.css')]],
    ['/form.js', ['text/javascript; charset=utf-8', read('song-form/form.js')]],
    ['/font.ttf', ['font/ttf', read('fonts/KumbhSans-variable.ttf')]],
    ['/mark.svg', ['image/svg+xml', read('mark.svg')]]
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
  const assets = formAssets();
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
        const relative = req.url.startsWith(session.route + '/') ? req.url.slice(session.route.length) : '';
        const asset = assets.get(relative === '/' && !session.gate ? '/closed' : relative);
        if (!asset) {
          res.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8'});
          return res.end('This link is no longer valid. Ask the team for the latest SongCue QR code.');
        }
        res.writeHead(200, {'Content-Type': asset[0]});
        return res.end(asset[1]);
      }
      if (req.method !== 'POST' || req.url !== session.route) reject(404, 'Scan the current QR code and try again.');
      if (req.headers.origin !== 'http://' + session.host || req.headers['x-songcue'] !== '1') reject(403, 'Use the song form.');
      const gate = session.gate;
      if (!gate) reject(409, CLOSED);
      limit(remote);
      if (uploads >= 6) reject(503, 'Several photos are arriving. Try again in a moment.');
      uploads++;
      try {
        const body = await readSubmission(req);
        // An upload started before a close or QR replacement cannot cross it.
        if (gate !== session.gate) reject(409, 'The form changed. Open the current link and try again.');
        receive(body);
      }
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
  const file = path.join(dataDir, 'SongCue', 'link.json');
  let saved = null, current = null, lastError = '', timer = null, configError = '';
  let operation = Promise.resolve();

  // Serialise changes from multiple operator windows, network recovery and exit.
  function serial(action) {
    const result = operation.then(action);
    operation = result.catch(() => {});
    return result;
  }
  function makeLink({address, port, code}) {
    const url = 'http://' + address + ':' + port + '/' + code;
    const qr = require('./vendor/uqr.cjs').renderSVG(url, {border: 4, ecc: 'M'});
    return {address, port, code, url, qr};
  }
  function summary() {
    return {active: !!current?.gate, pending: inbox.pending()};
  }
  function status() {
    return {
      ...summary(), online: !!current?.server.listening,
      url: saved?.url || '', address: saved?.address || '',
      networks: privateNetworks().map(({name, address}) => ({name, address})),
      error: configError || lastError, songs: inbox.list()
    };
  }
  function changed(received) {
    try { onChange({...summary(), received}); }
    catch (error) { console.warn('SongCue alert failed:', error.message); }
  }
  async function disconnect(session) {
    if (!session) return;
    session.gate = null;
    session.host = '';
    if (current === session) current = null;
    const closed = new Promise(resolve => session.server.close(resolve));
    session.server.closeAllConnections();
    await closed;
  }
  async function listen(network) {
    const session = {network, gate: null, host: '', route: ''};
    const server = http.createServer({headersTimeout: 10000, requestTimeout: 30000}, phoneHandler(session, body => {
      const received = inbox.submit(body);
      if (received) changed(received);
    }));
    session.server = server;
    server.maxConnections = 48;
    server.setTimeout(30000, socket => socket.destroy());
    const bindPort = saved?.port || port;
    try {
      await new Promise((resolve, rejectStart) => {
        server.once('error', rejectStart);
        server.listen(bindPort, network.address, () => {
          server.removeListener('error', rejectStart);
          resolve();
        });
      });
    } catch (error) {
      if (error.code === 'EADDRINUSE') throw new Error('SongCue port ' + bindPort + ' is in use. Close the other instance and try again.');
      throw error;
    }
    server.on('error', error => {
      void serial(async () => {
        if (current !== session) return;
        await disconnect(session);
        lastError = error.message;
        changed();
      });
    });
    return session;
  }

  function watchNetwork() {
    if (timer) return;
    timer = setInterval(() => {
      void serial(async () => {
        if (!timer || !saved) return;
        const network = privateNetworks().find(n => n.address === saved.address);
        if (current && network && current.network.netmask === network.netmask) return;
        if (current) await disconnect(current);
        await reconnect(network);
      });
    }, 15000);
    timer.unref();
  }
  // The open/closed switch is deliberately never written to disk. Restoring
  // an existing link after a restart or network interruption only serves the
  // closed page until the operator opens submissions.
  async function reconnect(network) {
    const previousError = lastError;
    try {
      if (!network) throw new Error('The saved SongCue address ' + saved.address + ' is unavailable. Reconnect to the church network or restore the address on your router. Your QR code is unchanged.');
      await activate(network, saved.code, false);
    } catch (error) {
      lastError = error.message;
      if (previousError !== lastError) changed();
    }
  }
  async function restore() {
    if (saved || configError) return;
    try {
      const value = readJSON(file, null);
      if (!value) return;
      if (!privateIP(value.address) || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535 ||
          (port && port !== value.port) || typeof value.code !== 'string' || !CODE.test(value.code)) {
        throw new Error('The saved SongCue link is invalid. Check the SongCue link.json file.');
      }
      saved = makeLink(value);
      watchNetwork();
      await reconnect(privateNetworks().find(n => n.address === saved.address));
    } catch (error) {
      configError = error.message;
    }
  }
  async function activate(network, code, accepting) {
    const old = current;
    const session = old?.network.address === network.address ? old : await listen(network);
    try {
      const details = {address: network.address, port: session.server.address().port, code};
      if (!saved || saved.code !== code || saved.address !== network.address) {
        const link = makeLink(details);
        // Only advertise a new code after both the bind and atomic save succeed.
        writeJSON(file, details);
        saved = link;
      }
      session.network = network;
      session.host = saved.address + ':' + saved.port;
      session.route = '/' + saved.code;
      session.gate = accepting ? {} : null;
      current = session;
    } catch (error) {
      if (session !== old) await disconnect(session);
      throw error;
    }
    if (old !== session) await disconnect(old);
    lastError = '';
    watchNetwork();
    changed();
  }
  function networkFor(address) {
    if (configError) throw new Error(configError);
    const network = privateNetworks().find(n => n.address === address);
    if (!network) throw new Error('Choose the private network used by the singers.');
    return network;
  }
  async function start(address, previousLink) {
    if (current?.gate) throw new Error('The song form is already open.');
    if (saved && address !== saved.address) throw new Error('Keep the saved address to reuse your QR. Use Regenerate QR to change networks.');
    const network = networkFor(address);
    inbox.pending();
    let code = saved?.code;
    if (previousLink) {
      if (saved) throw new Error('A permanent QR is already set up.');
      const prefix = 'http://' + address + ':' + port + '/';
      const url = String(previousLink).trim().replace(/\/$/, '');
      if (!url.startsWith(prefix) || !CODE.test(url.slice(prefix.length))) {
        throw new Error('Paste the full SongCue link from the selected network, or leave the field empty to create a new code.');
      }
      code = url.slice(prefix.length);
    }
    await activate(network, code || newCode(), true);
  }
  async function regenerate({address, expectedUrl}) {
    if (!saved || saved.url !== expectedUrl) throw new Error('The song link has changed. Refresh SongCue before replacing it.');
    await activate(networkFor(address), newCode(saved.code), !!current?.gate);
  }
  return {
    restore: () => serial(restore),
    start: (address, previousLink) => serial(() => start(address, previousLink)),
    stop: () => serial(() => {
      if (current) current.gate = null;
      changed();
    }),
    regenerate: options => serial(() => regenerate(options)),
    shutdown: () => serial(async () => {
      clearInterval(timer);
      timer = null;
      await disconnect(current);
    }),
    summary, status,
    get running() { return !!current?.gate; },
    qr: () => saved?.qr,
    photo: inbox.photo,
    reading: inbox.reading,
    recognise(body) { const value = inbox.recognise(body); changed(); return value; },
    mark(body) { inbox.mark(body); changed(); },
    remove(body) { inbox.remove(body); changed(); }
  };
}

module.exports = {createSongCue, PORT};
