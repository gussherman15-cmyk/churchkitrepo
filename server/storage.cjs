'use strict';
const fs = require('node:fs');
const path = require('node:path');
function writeJSON(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch(error) {
    if(error.code === 'ENOENT') return structuredClone(fallback);
    throw new Error('Could not read saved data at ' + file + '. Your original file has been preserved. ' + error.message);
  }
}
module.exports = {writeJSON,readJSON};
