'use strict';

// Only the browser module, WebAssembly and the fast language data are needed.
// Prepare them before development, tests and the signed Windows build.
const fs = require('node:fs');
const path = require('node:path');
const {gunzipSync} = require('node:zlib');
const root = path.join(__dirname, '..');
const target = path.join(root, 'public', 'song-ocr');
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
}

if (require.main === module) {
  stage();
  // Resolve the registry checksums when preparing the initial dependency lock.
  for (const name of ['tesseract-wasm', 'comlink', '@tesseract.js-data/eng', '@tesseract.js-data/ron']) {
    const entry = require('../package-lock.json').packages['node_modules/' + name];
    if (!entry.integrity) {
      const url = 'https://registry.npmjs.org/' + name.replace('/', '%2F') + '/' + entry.version;
      fetch(url, {signal: AbortSignal.timeout(15000)}).then(r => r.json()).then(pkg => {
        if (pkg.dist.tarball !== entry.resolved) throw new Error('Unexpected source for ' + name);
        console.log('OCR lock', name, pkg.version, pkg.dist.integrity);
      });
    }
  }
}
