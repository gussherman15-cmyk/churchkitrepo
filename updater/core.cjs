'use strict';

// The bootstrap owns this module. Imported code is never executed until its
// publisher signature, compatibility, complete payload, and ASAR are checked.
const fs = process.versions.electron ? require('original-fs') : require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const APP_ID = 'app.churchkit.desktop';
const BASE_RUNTIME_ID = 'churchkit-win-x64-e45.7.0-b1';
const MAGIC = Buffer.from('CKUPD001', 'ascii');
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;
const MAX_BUNDLE_BYTES = 12 + MAX_MANIFEST_BYTES + 64 + MAX_PAYLOAD_BYTES;
const MAX_ENVELOPE_BYTES = MAX_MANIFEST_BYTES * 3;
const SHA256 = /^[a-f0-9]{64}$/;
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const KEY_ID = /^[A-Za-z0-9._-]{1,80}$/;
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = value => structuredClone(value);
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

function updateError(message, code = 'UPDATE_INVALID') {
  return Object.assign(new Error(message), {code});
}

function cleanMessage(value, limit = 600) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, limit);
}

function compareVersions(left, right) {
  if (!VERSION.test(left) || !VERSION.test(right)) throw updateError('The release version must use three numbers, such as 0.4.1.', 'UPDATE_VERSION');
  const a = left.split('.').map(Number), b = right.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

function validateManifest(value, compatibility) {
  const allowed = ['formatVersion', 'appId', 'version', 'releaseSequence', 'platform', 'arch', 'baseRuntimeId', 'bootstrapApi', 'dataSchemaVersion', 'releaseNotes', 'publishedAt', 'keyId', 'compression', 'rawBytes', 'rawSha256', 'compressedBytes', 'compressedSha256'];
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key)) || allowed.some(key => !own(value, key))) throw updateError('The update manifest has an unsupported format.', 'UPDATE_MANIFEST');
  if (value.formatVersion !== 1 || value.compression !== 'gzip' || value.appId !== APP_ID) throw updateError('This file is not a supported ChurchKit application update.', 'UPDATE_MANIFEST');
  if (typeof value.version !== 'string' || !VERSION.test(value.version) || !Number.isSafeInteger(value.releaseSequence) || value.releaseSequence < 1) throw updateError('The update has an invalid release version or sequence.', 'UPDATE_VERSION');
  if (value.platform !== 'win32' || value.arch !== 'x64' || typeof value.baseRuntimeId !== 'string' || !/^[A-Za-z0-9._-]{1,120}$/.test(value.baseRuntimeId)) throw updateError('This update does not identify a supported Windows runtime.', 'UPDATE_COMPATIBILITY');
  if (!Number.isSafeInteger(value.bootstrapApi) || value.bootstrapApi < 1 || !Number.isSafeInteger(value.dataSchemaVersion) || value.dataSchemaVersion < 1) throw updateError('The update has invalid compatibility information.', 'UPDATE_COMPATIBILITY');
  if (typeof value.keyId !== 'string' || !KEY_ID.test(value.keyId)) throw updateError('The update publisher identifier is invalid.', 'UPDATE_SIGNATURE');
  if (typeof value.releaseNotes !== 'string' || value.releaseNotes.length > 16000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value.releaseNotes)) throw updateError('The update release notes are invalid.', 'UPDATE_MANIFEST');
  if (typeof value.publishedAt !== 'string' || value.publishedAt.length > 40 || !/^\d{4}-\d{2}-\d{2}T/.test(value.publishedAt) || !Number.isFinite(Date.parse(value.publishedAt))) throw updateError('The update publication date is invalid.', 'UPDATE_MANIFEST');
  for (const key of ['rawBytes', 'compressedBytes']) if (!Number.isSafeInteger(value[key]) || value[key] < 1 || value[key] > MAX_PAYLOAD_BYTES) throw updateError('This update exceeds the application update size limit.', 'UPDATE_SIZE');
  for (const key of ['rawSha256', 'compressedSha256']) if (typeof value[key] !== 'string' || !SHA256.test(value[key])) throw updateError('The update contains an invalid payload checksum.', 'UPDATE_MANIFEST');
  if (compatibility) {
    for (const key of ['appId', 'platform', 'arch', 'baseRuntimeId', 'bootstrapApi', 'dataSchemaVersion']) {
      if (compatibility[key] !== undefined && value[key] !== compatibility[key]) throw updateError('This update needs a different ChurchKit desktop runtime. Install its full Windows release instead.', 'UPDATE_COMPATIBILITY');
    }
  }
  return value;
}

function createSignedEnvelope(manifest, privateKey) {
  validateManifest(manifest);
  const text = JSON.stringify(manifest), bytes = Buffer.from(text, 'utf8');
  if (bytes.length > MAX_MANIFEST_BYTES) throw updateError('The update manifest is too large.', 'UPDATE_SIZE');
  let key;
  try { key = privateKey?.type === 'private' ? privateKey : crypto.createPrivateKey(privateKey); } catch { throw updateError('A valid release signing private key is required.', 'UPDATE_SIGNING_KEY'); }
  if (key.asymmetricKeyType !== 'ed25519') throw updateError('Release signing requires an Ed25519 key.', 'UPDATE_SIGNING_KEY');
  return {formatVersion: 1, manifest: text, signature: crypto.sign(null, bytes, key).toString('base64')};
}

function verifySignedEnvelope(envelope, trust, compatibility) {
  if (!object(envelope) || envelope.formatVersion !== 1 || typeof envelope.manifest !== 'string' || typeof envelope.signature !== 'string' || Object.keys(envelope).some(key => !['formatVersion', 'manifest', 'signature'].includes(key))) throw updateError('The signed update envelope is invalid.', 'UPDATE_SIGNATURE');
  const bytes = Buffer.from(envelope.manifest, 'utf8');
  if (!bytes.length || bytes.length > MAX_MANIFEST_BYTES) throw updateError('The update manifest exceeds its size limit.', 'UPDATE_SIZE');
  let manifest;
  try { manifest = JSON.parse(envelope.manifest); } catch { throw updateError('The update manifest could not be read.', 'UPDATE_MANIFEST'); }
  if (!object(manifest) || typeof manifest.keyId !== 'string' || !KEY_ID.test(manifest.keyId) || !object(trust?.keys) || !own(trust.keys, manifest.keyId)) throw updateError('This update was not signed by a trusted ChurchKit publisher.', 'UPDATE_SIGNATURE');
  const signature = Buffer.from(envelope.signature, 'base64');
  if (signature.length !== 64 || signature.toString('base64') !== envelope.signature) throw updateError('The update signature is invalid.', 'UPDATE_SIGNATURE');
  let verified = false;
  try {
    const supplied = trust.keys[manifest.keyId];
    const key = supplied?.type === 'public' ? supplied : crypto.createPublicKey(supplied);
    verified = key.asymmetricKeyType === 'ed25519' && crypto.verify(null, bytes, key, signature);
  } catch {}
  if (!verified) throw updateError('The update signature could not be verified. The file may be damaged or from another publisher.', 'UPDATE_SIGNATURE');
  return validateManifest(manifest, compatibility);
}

function validateAsar(buffer, expectedVersion) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16 || buffer.length > MAX_PAYLOAD_BYTES || buffer.readUInt32LE(0) !== 4) throw updateError('The application payload is not a valid ASAR archive.', 'UPDATE_ASAR');
  const headerBytes = buffer.readUInt32LE(4), pickleBytes = buffer.readUInt32LE(8), jsonBytes = buffer.readUInt32LE(12);
  if (headerBytes < 8 || headerBytes > 4 * 1024 * 1024 || headerBytes % 4 || pickleBytes !== headerBytes - 4 || jsonBytes < 2 || jsonBytes > headerBytes - 8 || headerBytes !== 8 + Math.ceil(jsonBytes / 4) * 4 || 8 + headerBytes > buffer.length) throw updateError('The application archive header is invalid.', 'UPDATE_ASAR');
  let header;
  try { header = JSON.parse(buffer.subarray(16, 16 + jsonBytes).toString('utf8')); } catch { throw updateError('The application archive header could not be read.', 'UPDATE_ASAR'); }
  const start = 8 + headerBytes, entries = new Map();
  let count = 0;
  function walk(node, prefix, depth) {
    if (!object(node) || depth > 64 || ++count > 30000 || own(node, 'link') || own(node, 'unpacked')) throw updateError('Application updates cannot contain links or external unpacked files.', 'UPDATE_ASAR');
    if (own(node, 'files')) {
      if (!object(node.files) || own(node, 'offset') || own(node, 'size')) throw updateError('The application archive directory is invalid.', 'UPDATE_ASAR');
      const names = new Set();
      for (const [name, child] of Object.entries(node.files)) {
        if (!name || name === '.' || name === '..' || /[/\\:\u0000-\u001f\u007f]/.test(name) || /[. ]$/.test(name) || names.has(name.toLowerCase())) throw updateError('The application archive contains an unsafe or ambiguous path.', 'UPDATE_ASAR');
        names.add(name.toLowerCase());
        walk(child, prefix ? prefix + '/' + name : name, depth + 1);
      }
    } else {
      if (!prefix || typeof node.offset !== 'string' || !/^(0|[1-9]\d*)$/.test(node.offset) || !Number.isSafeInteger(node.size) || node.size < 0) throw updateError('The application archive file entry is invalid.', 'UPDATE_ASAR');
      const offset = Number(node.offset);
      if (!Number.isSafeInteger(offset) || offset < 0 || start + offset > buffer.length || node.size > buffer.length - start - offset) throw updateError('An application archive file extends beyond the payload.', 'UPDATE_ASAR');
      entries.set(prefix, {offset: start + offset, size: node.size});
    }
  }
  if (!object(header) || !own(header, 'files')) throw updateError('The application archive has no file table.', 'UPDATE_ASAR');
  walk(header, '', 0);
  for (const required of ['package.json', 'desktop/main.cjs', 'desktop/preload.cjs', 'server/index.cjs', 'public/index.html']) if (!entries.has(required)) throw updateError('The application archive is missing ' + required + '.', 'UPDATE_ASAR');
  const info = entries.get('package.json');
  if (info.size > MAX_MANIFEST_BYTES) throw updateError('The application package metadata is too large.', 'UPDATE_ASAR');
  let packageJson;
  try { packageJson = JSON.parse(buffer.subarray(info.offset, info.offset + info.size).toString('utf8')); } catch { throw updateError('The application package metadata could not be read.', 'UPDATE_ASAR'); }
  if (!object(packageJson) || packageJson.name !== 'churchkit' || packageJson.main !== 'desktop/main.cjs' || packageJson.version !== expectedVersion) throw updateError('The application package version or entry point does not match its signed update.', 'UPDATE_ASAR');
  return {packageJson, files: entries.size};
}

function createUpdateBundle({asarBuffer, metadata, privateKey}) {
  if (!object(metadata)) throw updateError('Release metadata is required.', 'UPDATE_MANIFEST');
  validateAsar(asarBuffer, metadata.version);
  const compressed = zlib.gzipSync(asarBuffer, {level: 9});
  const manifest = {
    formatVersion: 1, appId: APP_ID, platform: 'win32', arch: 'x64', baseRuntimeId: BASE_RUNTIME_ID,
    bootstrapApi: 1, dataSchemaVersion: 1, releaseNotes: '', publishedAt: new Date().toISOString(),
    ...metadata, compression: 'gzip', rawBytes: asarBuffer.length, rawSha256: sha256(asarBuffer),
    compressedBytes: compressed.length, compressedSha256: sha256(compressed)
  };
  const envelope = createSignedEnvelope(manifest, privateKey);
  const manifestBytes = Buffer.from(envelope.manifest, 'utf8'), prefix = Buffer.alloc(12);
  MAGIC.copy(prefix); prefix.writeUInt32BE(manifestBytes.length, 8);
  return {buffer: Buffer.concat([prefix, manifestBytes, Buffer.from(envelope.signature, 'base64'), compressed]), manifest, envelope};
}

function verifyRawPayload(buffer, manifest) {
  if (buffer.length !== manifest.rawBytes || sha256(buffer) !== manifest.rawSha256) throw updateError('The application payload checksum does not match its signed release.', 'UPDATE_HASH');
  validateAsar(buffer, manifest.version);
}

function verifyUpdateBundle(buffer, trust, compatibility) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12 + 64 || buffer.length > MAX_BUNDLE_BYTES) throw updateError('The update file is incomplete or exceeds the size limit.', 'UPDATE_SIZE');
  if (!buffer.subarray(0, 8).equals(MAGIC)) throw updateError('Choose a ChurchKit .churchkit-update file.', 'UPDATE_FORMAT');
  const length = buffer.readUInt32BE(8);
  if (!length || length > MAX_MANIFEST_BYTES || 12 + length + 64 >= buffer.length) throw updateError('The update file has an invalid manifest length.', 'UPDATE_SIZE');
  const envelope = {formatVersion: 1, manifest: buffer.subarray(12, 12 + length).toString('utf8'), signature: buffer.subarray(12 + length, 12 + length + 64).toString('base64')};
  const manifest = verifySignedEnvelope(envelope, trust, compatibility);
  const compressed = buffer.subarray(12 + length + 64);
  // Neither decompression nor ASAR parsing happens before publisher verification.
  if (compressed.length !== manifest.compressedBytes || sha256(compressed) !== manifest.compressedSha256) throw updateError('The compressed update checksum does not match. Download or copy the file again.', 'UPDATE_HASH');
  let asarBuffer;
  try { asarBuffer = zlib.gunzipSync(compressed, {maxOutputLength: manifest.rawBytes}); } catch { throw updateError('The compressed application payload is damaged or exceeds its declared size.', 'UPDATE_COMPRESSION'); }
  verifyRawPayload(asarBuffer, manifest);
  return {manifest, envelope, asarBuffer, packageBytes: buffer.length};
}

function readBoundedFile(file, maxBytes) {
  let fd;
  try {
    if (fs.lstatSync(file).isSymbolicLink()) throw updateError('Update files must be regular files, not links.', 'UPDATE_PATH');
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) throw updateError('The update file is empty or exceeds its size limit.', 'UPDATE_SIZE');
    const buffer = Buffer.alloc(stat.size);
    let read = 0;
    while (read < buffer.length) {
      const bytes = fs.readSync(fd, buffer, read, buffer.length - read, read);
      if (!bytes) throw updateError('The update file was truncated while being read.', 'UPDATE_SIZE');
      read += bytes;
    }
    if (fs.readSync(fd, Buffer.alloc(1), 0, 1, buffer.length) !== 0 || fs.fstatSync(fd).size !== buffer.length) throw updateError('The update file changed while being read.', 'UPDATE_SIZE');
    return buffer;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function readJSON(file, maxBytes) {
  try { return JSON.parse(readBoundedFile(file, maxBytes).toString('utf8')); }
  catch (error) { if (error.code) throw error; throw updateError('Saved update metadata could not be read.', 'UPDATE_STATE'); }
}

function durableWrite(file, data) {
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, data); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
    fs.renameSync(temporary, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temporary); } catch {}
  }
}

function ensureDirectory(directory) {
  fs.mkdirSync(directory, {recursive: true, mode: 0o700});
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw updateError('The update folder must be an ordinary directory.', 'UPDATE_PATH');
}

function createUpdateManager({updateDir, basePayloadPath, baseEnvelopePath, trust, platform = process.platform, arch = process.arch, baseRuntimeId = BASE_RUNTIME_ID, bootstrapApi = 1, dataSchemaVersion = 1}) {
  if (!updateDir || !basePayloadPath || !baseEnvelopePath) throw new TypeError('The updater requires updateDir, basePayloadPath and baseEnvelopePath.');
  const compatibility = {appId: APP_ID, platform, arch, baseRuntimeId, bootstrapApi, dataSchemaVersion};
  const trustedKeys = {keys: {...trust?.keys}, publisher: typeof trust?.publisher === 'string' ? cleanMessage(trust.publisher, 80) : 'ChurchKit'};
  basePayloadPath = path.resolve(basePayloadPath); baseEnvelopePath = path.resolve(baseEnvelopePath);
  const baseEnvelope = readJSON(baseEnvelopePath, MAX_ENVELOPE_BYTES);
  const baseManifest = verifySignedEnvelope(baseEnvelope, trustedKeys, compatibility);
  verifyRawPayload(readBoundedFile(basePayloadPath, MAX_PAYLOAD_BYTES), baseManifest);
  ensureDirectory(path.resolve(updateDir));
  updateDir = fs.realpathSync(path.resolve(updateDir));
  const releasesDir = path.join(updateDir, 'releases'), journalDir = path.join(updateDir, 'journal'), stagingDir = path.join(updateDir, 'staging');
  for (const directory of [releasesDir, journalDir, stagingDir]) ensureDirectory(directory);
  const baseRef = {kind: 'base', hash: baseManifest.rawSha256};
  const known = new Map([[baseRef.hash, {manifest: baseManifest, payloadPath: basePayloadPath, isBase: true}]]);
  let selection = null, staged = null, stageBusy = false, generation = 0;
  let state = {phase: 'healthy', active: baseRef, previous: null, pending: null, intent: null, attemptId: null, highestReleaseSequence: baseManifest.releaseSequence, notice: null};

  function validRef(ref) { return object(ref) && Object.keys(ref).length === 2 && ['base', 'release'].includes(ref.kind) && typeof ref.hash === 'string' && SHA256.test(ref.hash); }
  function sameRef(a, b) { return !!a && !!b && a.kind === b.kind && a.hash === b.hash; }
  function validState(value) {
    return object(value) && ['healthy', 'pending', 'attempting'].includes(value.phase) && validRef(value.active) && (value.previous === null || validRef(value.previous)) && (value.pending === null || validRef(value.pending)) && Number.isSafeInteger(value.highestReleaseSequence) && value.highestReleaseSequence >= 1 && (value.notice === null || typeof value.notice === 'string' && value.notice.length <= 600) &&
      (value.phase === 'healthy' ? value.pending === null && value.intent === null && value.attemptId === null : value.pending !== null && ['update', 'rollback'].includes(value.intent) && (value.phase === 'pending' ? value.attemptId === null : typeof value.attemptId === 'string' && /^[a-f0-9-]{36}$/.test(value.attemptId)));
  }

  function journalNames() { return fs.readdirSync(journalDir).filter(name => /^\d{12}\.json$/.test(name)).sort().reverse(); }
  const savedNames = journalNames();
  if (savedNames.length) {
    generation = Number(savedNames[0].slice(0, 12));
    let loaded = false, skipped = false;
    for (const name of savedNames.slice(0, 16)) {
      try {
        const record = readJSON(path.join(journalDir, name), 32768);
        const core = {schema: record.schema, baseRuntimeId: record.baseRuntimeId, generation: record.generation, state: record.state};
        if (record.schema !== 1 || record.baseRuntimeId !== baseRuntimeId || record.generation !== Number(name.slice(0, 12)) || !validState(record.state) || record.checksum !== sha256(JSON.stringify(core))) throw new Error('Invalid journal record.');
        state = clone(record.state); loaded = true; break;
      } catch { skipped = true; }
    }
    if (!loaded) state.notice = 'The saved update state could not be read. ChurchKit will use its bundled application.';
    else if (skipped) state.notice = 'An incomplete update state was ignored; the last saved state was recovered.';
  }
  state.highestReleaseSequence = Math.max(state.highestReleaseSequence, baseManifest.releaseSequence);

  function writeState(next) {
    if (!validState(next)) throw updateError('Refusing to save invalid update state.', 'UPDATE_STATE');
    if (generation >= 999999999999) throw updateError('The update journal is full.', 'UPDATE_STATE');
    const nextGeneration = generation + 1;
    const core = {schema: 1, baseRuntimeId, generation: nextGeneration, state: clone(next)};
    const target = path.join(journalDir, String(nextGeneration).padStart(12, '0') + '.json');
    if (fs.existsSync(target)) throw updateError('Another update changed the saved state. Restart ChurchKit and try again.', 'UPDATE_STATE');
    durableWrite(target, JSON.stringify({...core, checksum: sha256(JSON.stringify(core))}));
    generation = nextGeneration; state = clone(next);
    // Immutable generations avoid replacing a journal file that Windows has open.
    for (const name of journalNames().slice(8)) { try { fs.unlinkSync(path.join(journalDir, name)); } catch {} }
  }

  function releasePaths(hash) {
    if (!SHA256.test(hash)) throw updateError('Invalid release identifier.', 'UPDATE_PATH');
    const directory = path.join(releasesDir, hash);
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== directory) throw updateError('The saved release is outside its update directory.', 'UPDATE_PATH');
    return {directory, payloadPath: path.join(directory, 'app.asar'), envelopePath: path.join(directory, 'release.json')};
  }

  function verifyRef(ref) {
    if (!validRef(ref)) throw updateError('The selected application release is invalid.', 'UPDATE_STATE');
    if (ref.kind === 'base') {
      if (ref.hash !== baseRef.hash) throw updateError('The bundled application has changed.', 'UPDATE_STATE');
      return known.get(baseRef.hash);
    }
    const paths = releasePaths(ref.hash), envelope = readJSON(paths.envelopePath, MAX_ENVELOPE_BYTES);
    const manifest = verifySignedEnvelope(envelope, trustedKeys, compatibility);
    if (manifest.rawSha256 !== ref.hash) throw updateError('The saved release identifier does not match its signed payload.', 'UPDATE_HASH');
    verifyRawPayload(readBoundedFile(paths.payloadPath, MAX_PAYLOAD_BYTES), manifest);
    const result = {manifest, payloadPath: paths.payloadPath, isBase: false};
    known.set(ref.hash, result); return result;
  }

  function releaseInfo(ref) {
    if (!ref) return null;
    if (known.has(ref.hash)) return known.get(ref.hash);
    try { return verifyRef(ref); } catch { return null; }
  }

  function status() {
    const current = selection?.manifest || releaseInfo(state.active)?.manifest || baseManifest;
    const previous = releaseInfo(state.previous)?.manifest, pending = releaseInfo(state.pending)?.manifest;
    return {
      available: true, currentVersion: current.version, currentReleaseSequence: current.releaseSequence,
      baseVersion: baseManifest.version, previousVersion: previous?.version || null, pendingVersion: pending?.version || null,
      canRollback: state.phase === 'healthy' && !!previous && !sameRef(state.previous, state.active),
      staged: staged ? clone(staged.review) : null, notice: state.notice, trial: state.phase === 'attempting',
      baseRuntimeId, publisher: trustedKeys.publisher, highestReleaseSequence: state.highestReleaseSequence
    };
  }

  function recoverToGood(notice) {
    let ref = state.active, info;
    try { info = verifyRef(ref); } catch {}
    if (!info) {
      ref = state.previous;
      try { if (ref) info = verifyRef(ref); } catch {}
    }
    if (!info || info.manifest.releaseSequence < baseManifest.releaseSequence) { ref = baseRef; info = verifyRef(ref); }
    writeState({...state, phase: 'healthy', active: ref, previous: sameRef(ref, state.active) ? state.previous : null, pending: null, intent: null, attemptId: null, notice: cleanMessage(notice)});
    return {ref, info};
  }

  function selectForLaunch() {
    if (selection) return clone(selection);
    if (state.phase === 'attempting') recoverToGood('The previous update did not finish starting. ChurchKit restored the last working version.');
    let ref = state.active, info;
    try { info = verifyRef(ref); } catch { ({ref, info} = recoverToGood('The installed update could not be verified. ChurchKit restored a working application.')); }
    if (info.manifest.releaseSequence < baseManifest.releaseSequence) ({ref, info} = recoverToGood('ChurchKit selected the newer bundled application.'));
    let bootId = null;
    if (state.phase === 'pending') {
      try {
        const pending = verifyRef(state.pending);
        if (state.intent === 'update' && (pending.manifest.releaseSequence <= state.highestReleaseSequence || compareVersions(pending.manifest.version, info.manifest.version) <= 0)) throw updateError('The pending update is older than the last accepted release.', 'UPDATE_DOWNGRADE');
        if (state.intent === 'rollback' && !sameRef(state.pending, state.previous)) throw updateError('The requested rollback is not the previous working release.', 'UPDATE_STATE');
        bootId = crypto.randomUUID();
        writeState({...state, phase: 'attempting', attemptId: bootId, notice: null});
        ref = state.pending; info = pending;
      } catch (error) {
        ({ref, info} = recoverToGood('The pending update could not be started: ' + cleanMessage(error.message, 400)));
      }
    }
    selection = {payloadPath: info.payloadPath, version: info.manifest.version, releaseSequence: info.manifest.releaseSequence, manifest: clone(info.manifest), isBase: info.isBase, bootId};
    return clone(selection);
  }

  function requireNewer(manifest) {
    const current = selection?.manifest || releaseInfo(state.active)?.manifest || baseManifest;
    if (manifest.releaseSequence <= state.highestReleaseSequence || compareVersions(manifest.version, current.version) <= 0) throw updateError('This release is already installed or is older than the last accepted update. Use Restore previous version for a deliberate rollback.', 'UPDATE_DOWNGRADE');
    if (state.phase !== 'healthy') throw updateError('Finish the pending restart before importing another update.', 'UPDATE_BUSY');
  }

  function unreferenced(hash) { return ![state.active, state.previous, state.pending].some(ref => ref?.hash === hash) && selection?.manifest.rawSha256 !== hash; }
  function removeUnusedRelease(hash) {
    if (!unreferenced(hash)) return;
    try { fs.rmSync(releasePaths(hash).directory, {recursive: true, force: true}); known.delete(hash); } catch {}
  }

  async function stageFile(filePath) {
    if (stageBusy) throw updateError('Another update file is being checked.', 'UPDATE_BUSY');
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw updateError('Choose a local update file.', 'UPDATE_PATH');
    stageBusy = true;
    let temporary;
    try {
      const verified = verifyUpdateBundle(readBoundedFile(filePath, MAX_BUNDLE_BYTES), trustedKeys, compatibility);
      requireNewer(verified.manifest);
      const hash = verified.manifest.rawSha256, ref = {kind: 'release', hash}, destination = path.join(releasesDir, hash);
      let cached = false;
      if (fs.existsSync(destination)) {
        try { verifyRef(ref); cached = true; }
        catch (error) {
          // A verified fresh download can repair an unused damaged cache. Never
          // replace the active archive, a rollback target, or a filesystem link.
          if (!unreferenced(hash)) throw error;
          const damaged = releasePaths(hash);
          fs.rmSync(damaged.directory, {recursive: true, force: true}); known.delete(hash);
        }
      }
      if (!cached) {
        temporary = path.join(stagingDir, crypto.randomUUID()); fs.mkdirSync(temporary, {mode: 0o700});
        durableWrite(path.join(temporary, 'app.asar'), verified.asarBuffer);
        durableWrite(path.join(temporary, 'release.json'), JSON.stringify(verified.envelope));
        fs.renameSync(temporary, destination); temporary = null;
        verifyRef(ref);
      }
      const old = staged;
      const review = {
        id: crypto.randomUUID(), filename: cleanMessage(path.basename(filePath), 180), currentVersion: status().currentVersion,
        targetVersion: verified.manifest.version, version: verified.manifest.version, releaseSequence: verified.manifest.releaseSequence,
        packageBytes: verified.packageBytes, payloadBytes: verified.manifest.rawBytes, releaseNotes: verified.manifest.releaseNotes,
        publishedAt: verified.manifest.publishedAt, verifiedPublisher: trustedKeys.publisher, keyId: verified.manifest.keyId,
        installable: true, restartRequired: true
      };
      staged = {ref, review};
      if (old && old.ref.hash !== hash) removeUnusedRelease(old.ref.hash);
      return clone(review);
    } finally {
      stageBusy = false;
      if (temporary) { try { fs.rmSync(temporary, {recursive: true, force: true}); } catch {} }
    }
  }

  function discard(id) {
    if (!staged || staged.review.id !== id) throw updateError('The staged update is no longer available.', 'UPDATE_STAGE');
    const old = staged; staged = null; removeUnusedRelease(old.ref.hash); return status();
  }

  function activate(id) {
    if (!staged || staged.review.id !== id) throw updateError('The staged update is no longer available.', 'UPDATE_STAGE');
    const info = verifyRef(staged.ref); requireNewer(info.manifest);
    writeState({...state, phase: 'pending', pending: staged.ref, intent: 'update', attemptId: null, notice: null});
    staged = null; return status();
  }

  function rollback() {
    if (state.phase !== 'healthy' || !state.previous || sameRef(state.previous, state.active)) throw updateError('There is no previous working version to restore.', 'UPDATE_ROLLBACK');
    verifyRef(state.previous);
    writeState({...state, phase: 'pending', pending: state.previous, intent: 'rollback', attemptId: null, notice: null});
    return status();
  }

  function cancelPending() {
    if (state.phase === 'attempting') throw updateError('This update has already started. Finish startup or restore the previous version instead.', 'UPDATE_BUSY');
    if (state.phase === 'pending') writeState({...state, phase: 'healthy', pending: null, intent: null, attemptId: null, notice: 'The pending restart was cancelled. The current application is unchanged.'});
    return status();
  }

  function markHealthy(bootId = selection?.bootId) {
    if (state.phase !== 'attempting') return status();
    if (!selection || !bootId || bootId !== state.attemptId || bootId !== selection.bootId) throw updateError('The startup acknowledgment does not match this update.', 'UPDATE_BOOT');
    const next = verifyRef(state.pending), wasRollback = state.intent === 'rollback';
    writeState({...state, phase: 'healthy', previous: state.active, active: state.pending, pending: null, intent: null, attemptId: null,
      highestReleaseSequence: Math.max(state.highestReleaseSequence, next.manifest.releaseSequence),
      notice: wasRollback ? 'The previous working version was restored.' : null});
    return status();
  }

  function recordLoadFailure(error) {
    if (state.phase === 'attempting' && selection?.bootId === state.attemptId) {
      recoverToGood('The update could not start. ChurchKit restored the last working version. ' + cleanMessage(error?.message || error, 350));
      selection = null;
    }
    return status();
  }

  return {selectForLaunch, stageFile, discard, activate, rollback, cancelPending, markHealthy, recordLoadFailure, status};
}

module.exports = {
  APP_ID, BASE_RUNTIME_ID, MAGIC, MAX_MANIFEST_BYTES, MAX_PAYLOAD_BYTES, MAX_BUNDLE_BYTES,
  sha256, compareVersions, validateAsar, createSignedEnvelope, verifySignedEnvelope,
  createUpdateBundle, verifyUpdateBundle, createUpdateManager
};
