'use strict';

const {execFile, spawn} = require('node:child_process');
const {promisify} = require('node:util');

const PACKET = 648; // "CKA1", little-endian u32 sequence, 320 little-endian i16 samples
const MAX_LAG = 32000; // One second of mono audio. Never build up an unbounded transcript queue.

class PacketReader {
  constructor() {
    this.tail = Buffer.alloc(0);
    this.next = 0;
    this.dropped = 0;
  }

  read(chunk, emit) {
    const data = this.tail.length ? Buffer.concat([this.tail, chunk]) : chunk;
    let pos = 0;
    while (pos + PACKET <= data.length) {
      if (data.readUInt32BE(pos) !== 0x434b4131) throw Error('Unexpected Rust audio packet.');
      const seq = data.readUInt32LE(pos + 4);
      const missed = (seq - this.next) >>> 0;
      if (missed > 0x7fffffff) throw Error('Out of order Rust audio packet.');
      this.dropped += missed;
      this.next = (seq + 1) >>> 0;
      emit(data.subarray(pos + 8, pos + PACKET));
      pos += PACKET;
    }
    this.tail = Buffer.from(data.subarray(pos));
  }
}

// A microphone is opened only by a live operator action. The last subscriber
// closing releases the device, even after a page reload or a failed start.
function createCapture(executable, {launch = spawn, watchdogMs = 6000} = {}) {
  let session;
  let closed = false;

  async function devices() {
    if (closed) throw Error('The preview is closing.');
    const {stdout} = await promisify(execFile)(executable, ['list'], {
      windowsHide: true, timeout: 6000, maxBuffer: 128 * 1024, encoding: 'utf8'
    });
    const items = JSON.parse(stdout);
    if (!Array.isArray(items)) throw Error('Could not read Windows audio inputs.');
    return items;
  }

  function disconnect(s, reason) {
    if (s !== session) return;
    session = null;
    clearTimeout(s.timer);
    s.child.stdin.end();
    s.child.kill();
    for (const client of s.clients) {
      client.reject(reason);
      client.onEnd(reason);
    }
    s.clients.clear();
  }

  function start(deviceId) {
    if (typeof deviceId !== 'string' || !deviceId.length || deviceId.length > 2048 || deviceId.includes('\0')) {
      throw Error('Choose a Windows audio input.');
    }
    const child = launch(executable, ['capture', deviceId], {
      shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
    });
    const s = session = {child, deviceId, clients: new Set(), reader: new PacketReader(), message: ''};
    s.timer = setTimeout(() => disconnect(s, Error('Windows audio timed out. Check the selected input.')), watchdogMs);
    s.timer.unref();
    const fail = err => disconnect(s, err);
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.stderr.on('error', fail);
    child.stdout.on('error', fail);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { s.message = (s.message + chunk).slice(-1000); });
    child.once('close', () => fail(Error(s.message.trim() || 'Windows audio stopped unexpectedly.')));
    child.stdout.on('data', chunk => {
      if (s !== session) return;
      try {
        s.reader.read(chunk, pcm => {
          if (s !== session) return;
          s.timer.refresh();
          for (const client of s.clients) {
            try {
              client.onAudio(pcm);
              client.resolve();
            } catch (error) {
              client.release();
              client.onEnd(error);
            }
          }
        });
      } catch (error) { fail(error); }
    });
    return s;
  }

  function subscribe(deviceId, onAudio, onEnd) {
    if (closed) throw Error('The preview is closing.');
    const s = session || start(deviceId);
    if (s.deviceId !== deviceId) throw Error('Stop the other recording or broadcast before switching inputs.');
    const client = {onAudio, onEnd};
    const ready = new Promise((resolve, reject) => Object.assign(client, {resolve, reject}));
    client.release = () => {
      if (!s.clients.delete(client)) return;
      client.reject(Error('Audio capture cancelled.'));
      if (!s.clients.size) disconnect(s, Error('Audio input closed.'));
    };
    s.clients.add(client);
    return {ready, release: client.release, get dropped() { return s.reader.dropped; }};
  }

  async function streamToVerse(deviceId, res) {
    const lease = subscribe(deviceId, pcm => {
      if (!res.headersSent) res.writeHead(200, {
        'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
        'X-ChurchKit-Format': 's16le-16000-mono'
      });
      if (res.writableLength > MAX_LAG) throw Error('VerseCue is behind the live input.');
      res.write(pcm);
    }, () => { if (res.headersSent) res.destroy(); });
    res.once('close', lease.release);
    if (res.destroyed) lease.release();
    await lease.ready;
  }

  return {
    devices, subscribe, streamToVerse,
    get active() { return !!session; },
    close() {
      closed = true;
      if (session) disconnect(session, Error('The preview is closing.'));
    }
  };
}

module.exports = {createCapture, PacketReader};
