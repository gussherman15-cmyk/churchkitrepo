'use strict';

// Only the browser module, WebAssembly and the fast language data are needed.
// Prepare them before development, tests and the signed Windows build.
const fs = require('node:fs');
const path = require('node:path');
const {gunzipSync} = require('node:zlib');
const {createHash} = require('node:crypto');
const root = path.join(__dirname, '..');
const target = path.join(root, 'public', 'song-ocr');
const pins = require('./song-ocr-assets.json');
function check(name, bytes) {
  const reference = pins.files[name];
  if (reference?.bytes !== bytes.length || reference.sha256 !== createHash('sha256').update(bytes).digest('hex')) {
    throw new Error('SongCue resource does not match its locked build input: ' + name);
  }
}
function stage() {
  const modules = path.join(root, 'node_modules');
  const dist = path.join(modules, 'tesseract-wasm', 'dist');
  fs.mkdirSync(target, {recursive: true});
  for (const name of ['lib.js', 'tesseract-core.wasm', 'tesseract-core-fallback.wasm']) {
    fs.copyFileSync(path.join(dist, name), path.join(target, name === 'lib.js' ? 'engine.mjs' : name));
  }
  for (const language of ['eng', 'ron']) {
    const file = language + '.traineddata';
    const source = path.join(modules, '@tesseract.js-data', language, '4.0.0_best_int', file + '.gz');
    fs.writeFileSync(path.join(target, file), gunzipSync(fs.readFileSync(source)));
  }
  for (const name of Object.keys(pins.files)) check(name, fs.readFileSync(path.join(target, name)));
}

function verify() {
  const asar = require('@electron/asar');
  const file = path.join(root, 'dist', 'win-unpacked', 'resources', 'churchkit-base.asar');
  for (const name of Object.keys(pins.files)) {
    const source = fs.readFileSync(path.join(target,name));
    const bundled = asar.extractFile(file,path.join('public','song-ocr',name));
    check(name, bundled);
    if (!source.equals(bundled)) throw new Error('Missing or mismatched SongCue file ' + name);
  }
  console.log('Verified both SongCue language models, the OCR module and both WebAssembly builds in the packaged application.');
}

if (require.main === module) {
  if (process.argv.includes('--verify')) verify();
  else stage();
}
module.exports = {stage,verify};
