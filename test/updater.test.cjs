'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const {
  BASE_RUNTIME_ID, MAGIC, MAX_MANIFEST_BYTES, MAX_PAYLOAD_BYTES,
  sha256, compareVersions, validateAsar, createSignedEnvelope, verifySignedEnvelope,
  createUpdateBundle, verifyUpdateBundle, createUpdateManager
} = require('../updater/core.cjs');

const keys = crypto.generateKeyPairSync('ed25519');
const otherKeys = crypto.generateKeyPairSync('ed25519');
const trust = {publisher: 'ChurchKit test publisher', keys: {'test-key': keys.publicKey.export({type: 'spki', format: 'pem'})}};
const compatibility = {appId: 'app.churchkit.desktop', platform: 'win32', arch: 'x64', baseRuntimeId: BASE_RUNTIME_ID, bootstrapApi: 1, dataSchemaVersion: 1};

function asar(version, changes = {}) {
  const files = {
    'package.json': JSON.stringify({name: 'churchkit', version, main: 'desktop/main.cjs', ...changes.package}),
    'desktop/main.cjs': 'module.exports = {};', 'desktop/preload.cjs': 'void 0;',
    'server/index.cjs': 'module.exports = {};', 'public/index.html': '<!doctype html><title>ChurchKit</title>',
    ...changes.files
  };
  const header = {files: {}}, body = [];
  let offset = 0;
  for (const [filename, text] of Object.entries(files)) {
    const parts = filename.split('/');
    let node = header;
    for (const directory of parts.slice(0, -1)) node = node.files[directory] ||= {files: {}};
    const data = Buffer.from(text);
    node.files[parts.at(-1)] = {size: data.length, offset: String(offset)};
    body.push(data); offset += data.length;
  }
  changes.header?.(header);
  const text = Buffer.from(JSON.stringify(header));
  const headerBytes = 8 + Math.ceil(text.length / 4) * 4;
  const prefix = Buffer.alloc(8 + headerBytes);
  prefix.writeUInt32LE(4, 0); prefix.writeUInt32LE(headerBytes, 4);
  prefix.writeUInt32LE(headerBytes - 4, 8); prefix.writeUInt32LE(text.length, 12); text.copy(prefix, 16);
  return Buffer.concat([prefix, ...body]);
}

function metadata(version = '0.4.1', releaseSequence = 4001, changes = {}) {
  return {version, releaseSequence, keyId: 'test-key', releaseNotes: 'Improves the application.\nKeeps saved sessions.', publishedAt: '2026-12-11T10:00:00.000Z', ...changes};
}

function release(version = '0.4.1', sequence = 4001, changes = {}) {
  const raw = asar(version);
  return {...createUpdateBundle({asarBuffer: raw, metadata: metadata(version, sequence, changes), privateKey: keys.privateKey}), raw};
}

function rebuild(bundle, changes = {}, compressed) {
  const originalLength = bundle.buffer.readUInt32BE(8);
  const payload = compressed || bundle.buffer.subarray(12 + originalLength + 64);
  const manifest = {...bundle.manifest, ...changes};
  const envelope = createSignedEnvelope(manifest, keys.privateKey);
  const manifestBytes = Buffer.from(envelope.manifest), prefix = Buffer.alloc(12);
  MAGIC.copy(prefix); prefix.writeUInt32BE(manifestBytes.length, 8);
  return Buffer.concat([prefix, manifestBytes, Buffer.from(envelope.signature, 'base64'), payload]);
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'churchkit-updater-'));
  const updateDir = path.join(root, 'Updates', BASE_RUNTIME_ID);
  const basePayloadPath = path.join(root, 'churchkit-base.asar'), baseEnvelopePath = path.join(root, 'churchkit-base.json');
  const base = release('0.4.0', 4000);
  fs.writeFileSync(basePayloadPath, base.raw); fs.writeFileSync(baseEnvelopePath, JSON.stringify(base.envelope));
  const options = {updateDir, basePayloadPath, baseEnvelopePath, trust, ...compatibility};
  const manager = createUpdateManager(options);
  function save(bundle, name = 'ChurchKit-' + bundle.manifest.version + '.churchkit-update') {
    const file = path.join(root, name); fs.writeFileSync(file, bundle.buffer); return file;
  }
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return {root, updateDir, basePayloadPath, baseEnvelopePath, options, base, manager, save, reopen: () => createUpdateManager(options)};
}

test('a signed gzip update round-trips and exposes only a validated ASAR', () => {
  const bundle = release();
  const result = verifyUpdateBundle(bundle.buffer, trust, compatibility);
  assert.deepEqual(result.asarBuffer, bundle.raw);
  assert.equal(result.manifest.version, '0.4.1');
  assert.equal(result.manifest.rawBytes, bundle.raw.length);
  assert.ok(result.manifest.compressedBytes < result.manifest.rawBytes);
  assert.equal(result.packageBytes, bundle.buffer.length);
  assert.equal(validateAsar(result.asarBuffer, '0.4.1').files, 5);
  assert.deepEqual(verifySignedEnvelope(bundle.envelope, trust, compatibility), bundle.manifest);
  assert.equal(compareVersions('0.10.0', '0.9.99'), 1);
});

test('changed manifest, changed signature, unknown keys, and another publisher are refused', () => {
  const bundle = release();
  const altered = {...bundle.envelope, manifest: bundle.envelope.manifest.replace('Improves', 'Replaces')};
  assert.throws(() => verifySignedEnvelope(altered, trust), {code: 'UPDATE_SIGNATURE'});
  const badSignature = Buffer.from(bundle.buffer); badSignature[12 + badSignature.readUInt32BE(8)] ^= 1;
  assert.throws(() => verifyUpdateBundle(badSignature, trust, compatibility), {code: 'UPDATE_SIGNATURE'});
  assert.throws(() => verifyUpdateBundle(release('0.4.1', 4001, {keyId: 'unknown-key'}).buffer, trust, compatibility), {code: 'UPDATE_SIGNATURE'});
  const wrongPublisher = createUpdateBundle({asarBuffer: bundle.raw, metadata: metadata(), privateKey: otherKeys.privateKey});
  assert.throws(() => verifyUpdateBundle(wrongPublisher.buffer, trust, compatibility), {code: 'UPDATE_SIGNATURE'});
});

test('corrupted compressed bytes and truncation or trailing bytes cannot be imported', () => {
  const bundle = release(), changed = Buffer.from(bundle.buffer);
  changed[changed.length - 1] ^= 1;
  assert.throws(() => verifyUpdateBundle(changed, trust, compatibility), {code: 'UPDATE_HASH'});
  for (const file of [bundle.buffer.subarray(0, 11), bundle.buffer.subarray(0, bundle.buffer.length - 1), Buffer.concat([bundle.buffer, Buffer.from('extra')])]) {
    assert.throws(() => verifyUpdateBundle(file, trust, compatibility), error => ['UPDATE_SIZE', 'UPDATE_HASH'].includes(error.code));
  }
  const hugeHeader = Buffer.from(bundle.buffer); hugeHeader.writeUInt32BE(MAX_MANIFEST_BYTES + 1, 8);
  assert.throws(() => verifyUpdateBundle(hugeHeader, trust, compatibility), {code: 'UPDATE_SIZE'});
});

test('signature and compressed hash verification precede bounded decompression', () => {
  const bundle = release(), garbage = Buffer.from('this is not gzip');
  const badCompression = rebuild(bundle, {compressedBytes: garbage.length, compressedSha256: sha256(garbage)}, garbage);
  assert.throws(() => verifyUpdateBundle(badCompression, trust, compatibility), {code: 'UPDATE_COMPRESSION'});
  badCompression[12 + badCompression.readUInt32BE(8)] ^= 1;
  assert.throws(() => verifyUpdateBundle(badCompression, trust, compatibility), {code: 'UPDATE_SIGNATURE'});
  assert.throws(() => verifyUpdateBundle(rebuild(bundle, {rawBytes: 1}), trust, compatibility), {code: 'UPDATE_COMPRESSION'});
  assert.throws(() => verifyUpdateBundle(rebuild(bundle, {rawSha256: '0'.repeat(64)}), trust, compatibility), {code: 'UPDATE_HASH'});
  assert.throws(() => createSignedEnvelope({...bundle.manifest, rawBytes: MAX_PAYLOAD_BYTES + 1}, keys.privateKey), {code: 'UPDATE_SIZE'});
});

test('runtime, bootstrap and saved-data compatibility are enforced before installation', () => {
  for (const changes of [{baseRuntimeId: 'churchkit-win-x64-e46-b2'}, {bootstrapApi: 2}, {dataSchemaVersion: 2}]) {
    assert.throws(() => verifyUpdateBundle(release('0.4.1', 4001, changes).buffer, trust, compatibility), {code: 'UPDATE_COMPATIBILITY'});
  }
  assert.throws(() => verifyUpdateBundle(release().buffer, trust, {...compatibility, platform: 'linux'}), {code: 'UPDATE_COMPATIBILITY'});
  assert.throws(() => createSignedEnvelope({...release().manifest, appId: 'another.product'}, keys.privateKey), {code: 'UPDATE_MANIFEST'});
});

test('ASAR validation rejects external files, links, unsafe paths and entry-point mismatches', () => {
  const invalid = [
    asar('0.4.1', {header: header => { header.files.desktop.unpacked = true; }}),
    asar('0.4.1', {header: header => { header.files.desktop.files['main.cjs'] = {link: '../outside.cjs'}; }}),
    asar('0.4.1', {header: header => { header.files['../escape'] = {size: 0, offset: '0'}; }}),
    asar('0.4.1', {header: header => { header.files.desktop.files['MAIN.CJS'] = {size: 0, offset: '0'}; }}),
    asar('0.4.1', {header: header => { header.files.desktop.files['main.cjs'].offset = '9999999999'; }}),
    asar('0.4.1', {package: {main: 'another.cjs'}}),
    asar('0.4.1', {package: {version: '0.4.2'}})
  ];
  for (const raw of invalid) assert.throws(() => validateAsar(raw, '0.4.1'), {code: 'UPDATE_ASAR'});
  const bundle = release(), compressed = zlib.gzipSync(invalid[0]);
  const signedUnsafe = rebuild(bundle, {rawBytes: invalid[0].length, rawSha256: sha256(invalid[0]), compressedBytes: compressed.length, compressedSha256: sha256(compressed)}, compressed);
  assert.throws(() => verifyUpdateBundle(signedUnsafe, trust, compatibility), {code: 'UPDATE_ASAR'});
});

test('the bundled baseline is verified before a manager can select any application', t => {
  const f = fixture(t);
  assert.equal(f.manager.selectForLaunch().version, '0.4.0');
  assert.equal(f.manager.selectForLaunch().isBase, true);
  const bytes = fs.readFileSync(f.basePayloadPath); bytes[bytes.length - 1] ^= 1; fs.writeFileSync(f.basePayloadPath, bytes);
  assert.throws(() => f.reopen(), {code: 'UPDATE_HASH'});
});

test('import, activation, trial, health acknowledgment and reboot form distinct states', async t => {
  const f = fixture(t); f.manager.selectForLaunch();
  const bundle = release(), review = await f.manager.stageFile(f.save(bundle));
  assert.equal(review.targetVersion, '0.4.1'); assert.equal(review.verifiedPublisher, trust.publisher);
  assert.equal(review.packageBytes, bundle.buffer.length); assert.equal(review.payloadBytes, bundle.raw.length);
  assert.equal(f.manager.status().currentVersion, '0.4.0'); assert.equal(f.manager.status().pendingVersion, null);
  const id = review.id; review.targetVersion = '99.0.0'; review.id = 'tampered';
  assert.equal(f.manager.status().staged.targetVersion, '0.4.1');
  assert.throws(() => f.manager.activate('tampered'), {code: 'UPDATE_STAGE'});
  const pending = f.manager.activate(id);
  assert.equal(pending.currentVersion, '0.4.0'); assert.equal(pending.pendingVersion, '0.4.1'); assert.equal(pending.trial, false);
  const next = f.reopen(), selected = next.selectForLaunch();
  assert.equal(selected.version, '0.4.1'); assert.equal(selected.isBase, false); assert.ok(selected.bootId);
  assert.equal(next.status().trial, true); assert.equal(next.status().highestReleaseSequence, 4000);
  assert.throws(() => next.markHealthy('wrong-boot-id'), {code: 'UPDATE_BOOT'});
  const healthy = next.markHealthy(selected.bootId);
  assert.equal(healthy.trial, false); assert.equal(healthy.currentVersion, '0.4.1');
  assert.equal(healthy.previousVersion, '0.4.0'); assert.equal(healthy.canRollback, true); assert.equal(healthy.highestReleaseSequence, 4001);
  const again = f.reopen(); assert.equal(again.selectForLaunch().version, '0.4.1'); assert.equal(again.selectForLaunch().bootId, null);
});

test('an unacknowledged trial is rolled back on the next start and can be deliberately retried', async t => {
  const f = fixture(t), file = f.save(release()); f.manager.selectForLaunch();
  f.manager.activate((await f.manager.stageFile(file)).id);
  const crashed = f.reopen(); assert.equal(crashed.selectForLaunch().version, '0.4.1');
  const recovered = f.reopen(); assert.equal(recovered.selectForLaunch().version, '0.4.0');
  assert.match(recovered.status().notice, /did not finish starting/);
  assert.equal(recovered.status().highestReleaseSequence, 4000);
  assert.equal((await recovered.stageFile(file)).targetVersion, '0.4.1');
});

test('a caught trial load failure records recovery without executing or restarting a payload', async t => {
  const f = fixture(t); f.manager.selectForLaunch();
  f.manager.activate((await f.manager.stageFile(f.save(release()))).id);
  const trial = f.reopen(); trial.selectForLaunch();
  trial.recordLoadFailure(new Error('Application bootstrap failed'));
  assert.equal(trial.status().pendingVersion, null); assert.equal(trial.status().currentVersion, '0.4.0');
  assert.match(trial.status().notice, /Application bootstrap failed/);
  assert.equal(trial.selectForLaunch().isBase, true);
});

test('explicit rollback preserves the healthy high-water mark and all user files', async t => {
  const f = fixture(t); f.manager.selectForLaunch();
  const dataPath = path.join(f.root, 'election.json'); const election = '{"candidates":[{"name":"Saved candidate","votes":67}]}'; fs.writeFileSync(dataPath, election);
  const file = f.save(release()); f.manager.activate((await f.manager.stageFile(file)).id);
  const updated = f.reopen(); const candidate = updated.selectForLaunch(); updated.markHealthy(candidate.bootId);
  assert.equal(updated.rollback().pendingVersion, '0.4.0');
  const restored = f.reopen(); const restoredSelection = restored.selectForLaunch(); assert.equal(restoredSelection.version, '0.4.0');
  restored.markHealthy(restoredSelection.bootId);
  assert.equal(restored.status().highestReleaseSequence, 4001);
  await assert.rejects(restored.stageFile(file), {code: 'UPDATE_DOWNGRADE'});
  assert.equal(fs.readFileSync(dataPath, 'utf8'), election);
});

test('cancelPending clears unattempted updates and rollbacks without changing the working releases or high-water mark', async t => {
  const f = fixture(t); f.manager.selectForLaunch(); const file = f.save(release());
  f.manager.activate((await f.manager.stageFile(file)).id);
  const cancelled = f.manager.cancelPending();
  assert.equal(cancelled.currentVersion, '0.4.0'); assert.equal(cancelled.previousVersion, null);
  assert.equal(cancelled.pendingVersion, null); assert.equal(cancelled.highestReleaseSequence, 4000);
  assert.deepEqual(f.manager.cancelPending(), cancelled, 'cancellation is safe to retry');
  const restarted = f.reopen(); assert.equal(restarted.selectForLaunch().version, '0.4.0');
  restarted.activate((await restarted.stageFile(file)).id);
  const trial = f.reopen(); const selected = trial.selectForLaunch();
  assert.throws(() => trial.cancelPending(), {code: 'UPDATE_BUSY'}, 'an attempted release cannot be silently unmarked');
  trial.markHealthy(selected.bootId); trial.rollback();
  const restored = trial.cancelPending();
  assert.equal(restored.currentVersion, '0.4.1'); assert.equal(restored.previousVersion, '0.4.0');
  assert.equal(restored.pendingVersion, null); assert.equal(restored.highestReleaseSequence, 4001);
  assert.equal(f.reopen().selectForLaunch().version, '0.4.1');
});

test('ordinary imports cannot repeat or downgrade the installed version or sequence', async t => {
  const f = fixture(t); f.manager.selectForLaunch();
  for (const bundle of [release('0.4.0', 4000), release('0.3.9', 5000), release('0.4.2', 3999)]) {
    await assert.rejects(f.manager.stageFile(f.save(bundle)), {code: 'UPDATE_DOWNGRADE'});
  }
  assert.equal(f.manager.status().staged, null); assert.equal(f.manager.status().pendingVersion, null);
});

test('discard removes an unused staged payload; invalid imports preserve an existing review', async t => {
  const f = fixture(t); f.manager.selectForLaunch();
  const bundle = release(), review = await f.manager.stageFile(f.save(bundle));
  const target = path.join(f.updateDir, 'releases', bundle.manifest.rawSha256);
  assert.equal(fs.existsSync(target), true);
  const bad = path.join(f.root, 'bad.churchkit-update'); fs.writeFileSync(bad, 'not an update');
  await assert.rejects(f.manager.stageFile(bad));
  assert.equal(f.manager.status().staged.id, review.id);
  f.manager.discard(review.id); assert.equal(f.manager.status().staged, null); assert.equal(fs.existsSync(target), false);
  assert.throws(() => f.manager.activate(review.id), {code: 'UPDATE_STAGE'});
});

test('activation rechecks the staged payload instead of trusting a previous review', async t => {
  const f = fixture(t); f.manager.selectForLaunch();
  const bundle = release(), review = await f.manager.stageFile(f.save(bundle));
  const payload = path.join(f.updateDir, 'releases', bundle.manifest.rawSha256, 'app.asar');
  fs.appendFileSync(payload, 'tampered');
  assert.throws(() => f.manager.activate(review.id), {code: 'UPDATE_HASH'});
  assert.equal(f.manager.status().pendingVersion, null);
});

test('reimporting a verified package repairs an unused damaged cache without touching the running archive', async t => {
  const f = fixture(t); const running = f.manager.selectForLaunch();
  const bundle = release(), file = f.save(bundle); await f.manager.stageFile(file);
  const payload = path.join(f.updateDir, 'releases', bundle.manifest.rawSha256, 'app.asar');
  fs.appendFileSync(payload, 'damaged cache');
  const review = await f.manager.stageFile(file);
  assert.deepEqual(fs.readFileSync(payload), bundle.raw);
  assert.deepEqual(fs.readFileSync(running.payloadPath), f.base.raw);
  assert.equal(f.manager.activate(review.id).pendingVersion, '0.4.1');
});

test('a modified or missing active release falls back to a verified previous application', async t => {
  const f = fixture(t); f.manager.selectForLaunch();
  const bundle = release(); f.manager.activate((await f.manager.stageFile(f.save(bundle))).id);
  const updated = f.reopen(); const selected = updated.selectForLaunch(); updated.markHealthy(selected.bootId);
  fs.unlinkSync(selected.payloadPath);
  const recovered = f.reopen(); assert.equal(recovered.selectForLaunch().isBase, true);
  assert.equal(recovered.status().highestReleaseSequence, 4001);
  assert.match(recovered.status().notice, /could not be verified/);
});

test('truncated latest journal recovers from an earlier generation and incomplete files never launch', async t => {
  const f = fixture(t); f.manager.selectForLaunch();
  f.manager.activate((await f.manager.stageFile(f.save(release()))).id);
  const trial = f.reopen(); const selected = trial.selectForLaunch(); trial.markHealthy(selected.bootId);
  const directory = path.join(f.updateDir, 'journal'), names = fs.readdirSync(directory).sort();
  fs.writeFileSync(path.join(directory, names.at(-1)), '{"schema":');
  fs.writeFileSync(path.join(directory, '999999999999.json.incomplete.tmp'), 'ignored');
  const recovered = f.reopen(); assert.equal(recovered.selectForLaunch().version, '0.4.0');
  assert.match(recovered.status().notice, /previous update did not finish/);
  const all = fs.readdirSync(directory).filter(name => /^\d{12}\.json$/.test(name));
  for (const name of all) fs.writeFileSync(path.join(directory, name), 'corrupt');
  const baseline = f.reopen(); assert.equal(baseline.selectForLaunch().isBase, true);
  assert.match(baseline.status().notice, /saved update state could not be read/);
});

test('signed releases cannot escape the update store through a filesystem link', {skip: process.platform === 'win32'}, async t => {
  const f = fixture(t); f.manager.selectForLaunch();
  const bundle = release(), review = await f.manager.stageFile(f.save(bundle));
  const stored = path.join(f.updateDir, 'releases', bundle.manifest.rawSha256), outside = path.join(f.root, 'outside-release');
  fs.renameSync(stored, outside); fs.symlinkSync(outside, stored, 'dir');
  assert.throws(() => f.manager.activate(review.id), {code: 'UPDATE_PATH'});
  assert.equal(f.manager.status().pendingVersion, null);
});
