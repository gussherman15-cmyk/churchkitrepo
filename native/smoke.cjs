'use strict';

const path = require('node:path');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {PacketReader} = require('./worker.cjs');

const profile = process.argv.includes('--release') ? 'release' : 'debug';
const exe = path.join(__dirname, 'target', profile, 'churchkit-audio.exe');
const data = execFileSync(exe, ['self-test'], {windowsHide: true, timeout: 10000});
const reader = new PacketReader();
let frames = 0, peak = 0, positive = 0, last = 0;
for (let pos = 0; pos < data.length; pos += 457) {
  reader.read(data.subarray(pos, pos + 457), pcm => {
    frames++;
    for (let i = 0; i < pcm.length; i += 2) {
      const sample = pcm.readInt16LE(i);
      peak = Math.max(peak, Math.abs(sample));
      // Count crossings well above the filter's sub-0.2% startup ripple.
      if (last <= 1000 && sample > 1000) positive++;
      last = sample;
    }
  });
}
assert.equal(frames, 50);
assert.equal(reader.dropped, 0);
assert.equal(reader.tail.length, 0);
assert.ok(peak > 16000 && peak < 17000);
assert.equal(positive, 440, 'Expected exactly 440 rising crossings in one second');
console.log('Rust to Node passed for one second of 48 kHz synthetic audio, 50 ordered packets.');
