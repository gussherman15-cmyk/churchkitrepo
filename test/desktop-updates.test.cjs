'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {createDesktopUpdates, registerUpdateIPC, CHECK_INTERVAL, STARTUP_DELAY} = require('../desktop/updates.cjs');
const {BASE_RUNTIME_ID, createUpdateBundle, createUpdateManager} = require('../updater/core.cjs');

const keys = crypto.generateKeyPairSync('ed25519');
const trust = {publisher: 'ChurchKit test publisher', keys: {'desktop-test': keys.publicKey.export({type: 'spki', format: 'pem'})}};
const compatibility = {appId: 'app.churchkit.desktop', platform: 'win32', arch: 'x64', baseRuntimeId: BASE_RUNTIME_ID, bootstrapApi: 1, dataSchemaVersion: 1};

// A minimal valid application archive lets these controller tests exercise the
// real pinned-signature verifier, journal and activation state machine.
function release(version = '0.4.1', releaseSequence = 4001) {
  const files = {
    'package.json': JSON.stringify({name: 'churchkit', version, main: 'desktop/main.cjs'}),
    'desktop/main.cjs': 'module.exports = {};', 'desktop/preload.cjs': 'void 0;',
    'server/index.cjs': 'module.exports = {};', 'public/index.html': '<!doctype html><title>ChurchKit</title>'
  };
  const header = {files: {}}, body = []; let offset = 0;
  for (const [filename, content] of Object.entries(files)) {
    const parts = filename.split('/'); let node = header;
    for (const directory of parts.slice(0, -1)) node = node.files[directory] ||= {files: {}};
    const bytes = Buffer.from(content);
    node.files[parts.at(-1)] = {size: bytes.length, offset: String(offset)};
    body.push(bytes); offset += bytes.length;
  }
  const headerText = Buffer.from(JSON.stringify(header)), headerBytes = 8 + Math.ceil(headerText.length / 4) * 4;
  const prefix = Buffer.alloc(8 + headerBytes);
  prefix.writeUInt32LE(4, 0); prefix.writeUInt32LE(headerBytes, 4);
  prefix.writeUInt32LE(headerBytes - 4, 8); prefix.writeUInt32LE(headerText.length, 12); headerText.copy(prefix, 16);
  const raw = Buffer.concat([prefix, ...body]);
  const metadata = {version, releaseSequence, keyId: 'desktop-test', releaseNotes: 'Readable controls.\nKeeps saved sessions.', publishedAt: '2026-12-11T00:00:00.000Z'};
  return {...createUpdateBundle({asarBuffer: raw, metadata, privateKey: keys.privateKey}), raw};
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}

function fixture(t, changes = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'churchkit-desktop-updates-'));
  const base = release('0.4.0', 4000), basePayloadPath = path.join(root, 'base.asar'), baseEnvelopePath = path.join(root, 'base.json');
  fs.writeFileSync(basePayloadPath, base.raw); fs.writeFileSync(baseEnvelopePath, JSON.stringify(base.envelope));
  const options = {updateDir: path.join(root, 'Updates', BASE_RUNTIME_ID), basePayloadPath, baseEnvelopePath, trust, ...compatibility};
  const core = createUpdateManager(options), selection = core.selectForLaunch(), calls = [], events = [], controllers = [];
  const state = {picked: null, frozen: false, time: Date.UTC(2026, 11, 11), bundle: release(), advertisedVersion: '0.4.1', filename: null, checkError: null, downloadError: null};
  const settingsFile = path.join(root, 'update-settings.json'), downloadDir = path.join(root, 'downloads'), timers = [];
  if (changes.saved) fs.writeFileSync(settingsFile, JSON.stringify(changes.saved));
  const manager = {...core,
    activate(id) { calls.push('activate'); return core.activate(id); },
    rollback() { calls.push('rollback'); return core.rollback(); },
    cancelPending() { calls.push('cancelPending'); return core.cancelPending(); },
    markHealthy(id) { calls.push('healthy'); return core.markHealthy(id); }
  };
  const client = {
    async check(repository, currentVersion) {
      calls.push(['check', repository, currentVersion]);
      if (state.checkError) throw state.checkError;
      return {status: 'available', repository, version: state.advertisedVersion, releaseNotes: 'Public release notes', downloadBytes: state.bundle.buffer.length,
        lastChecked: new Date(state.time).toISOString(), asset: {filename: 'ChurchKit-' + state.advertisedVersion + '.churchkit-update', privateTransportField: true}};
    },
    async download(value) {
      calls.push(['download', value.version]);
      if (state.downloadError) throw state.downloadError;
      return {filename: state.filename || 'ChurchKit-' + state.advertisedVersion + '.churchkit-update', buffer: state.bundle.buffer};
    }
  };
  function create(extra = {}) {
    const controller = createDesktopUpdates({context: {manager, selection}, settingsFile, downloadDir,
      pickFile: async () => { calls.push('pick'); return state.picked; },
      prepare: async () => { calls.push('prepare'); },
      cancelPreparation: async () => { calls.push('cancelPreparation'); },
      assertIdle: () => { calls.push('idle'); },
      freeze: () => { calls.push('freeze'); state.frozen = true; },
      unfreeze: () => { calls.push('unfreeze'); state.frozen = false; },
      restart: async () => { calls.push('restart'); },
      onStatus: value => events.push(value), client, config: {repository: ''}, now: () => state.time,
      schedule: (fn, delay) => { const timer = {fn, delay, cancelled: false, unref() {}}; timers.push(timer); return timer; },
      unschedule: timer => { timer.cancelled = true; }, ...changes.controller, ...extra});
    controllers.push(controller); return controller;
  }
  const updates = create();
  function save(bundle = state.bundle) {
    const filename = path.join(root, 'ChurchKit-' + bundle.manifest.version + '.churchkit-update');
    fs.writeFileSync(filename, bundle.buffer); return filename;
  }
  t.after(() => { controllers.forEach(controller => controller.dispose()); fs.rmSync(root, {recursive: true, force: true}); });
  return {root, settingsFile, downloadDir, core, manager, options, selection, state, calls, events, client, updates, create, save,
    pendingTimers: () => timers.filter(timer => !timer.cancelled),
    async fireTimer() { const timer = timers.find(item => !item.cancelled); assert.ok(timer, 'an automatic check was scheduled'); timer.cancelled = true; state.time += timer.delay; await timer.fn(); },
    preferences: () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'))};
}

test('desktop status matches the Settings contract without checking or downloading during startup', async t => {
  const f = fixture(t), value = f.updates.status();
  assert.deepEqual(Object.keys(value).sort(), ['currentVersion', 'lastResult', 'online', 'prepared', 'rollback', 'settings', 'supported', 'unavailableReason']);
  assert.equal(value.supported, true); assert.equal(value.currentVersion, '0.4.0');
  assert.equal(value.prepared, null); assert.equal(value.rollback.available, false);
  assert.deepEqual(value.settings, {repository: '', autoCheck: true});
  assert.equal(value.online.status, 'not-configured'); assert.deepEqual(f.calls, []); assert.equal(f.pendingTimers().length, 0);
  await f.updates.reportReady(); await f.updates.reportReady();
  assert.deepEqual(f.calls, ['healthy']); assert.equal(f.pendingTimers().length, 0);
  const unsupported = f.create({context: null});
  assert.equal(unsupported.status().supported, false);
  assert.match(unsupported.status().unavailableReason, /one-time upgrade/);
  await assert.rejects(unsupported.chooseUpdate(), /one-time upgrade/);
  assert.ok(!f.calls.includes('pick'));
});

test('the native chooser stages a signed file, preserves it on cancellation and refuses renderer-style paths', async t => {
  const f = fixture(t); f.state.picked = f.save();
  const chosen = await f.updates.chooseUpdate();
  assert.equal(chosen.prepared.version, '0.4.1'); assert.equal(chosen.prepared.installable, true);
  assert.equal(chosen.prepared.packageBytes, f.state.bundle.buffer.length);
  assert.equal(chosen.prepared.verifiedPublisher, trust.publisher);
  const id = chosen.prepared.id;
  f.state.picked = null;
  assert.deepEqual(await f.updates.chooseUpdate(), {cancelled: true}); assert.equal(f.updates.status().prepared.id, id);
  f.state.picked = 'relative.churchkit-update';
  await assert.rejects(f.updates.chooseUpdate(), /local ChurchKit update file/);
  const invalid = path.join(f.root, 'invalid.churchkit-update'); fs.writeFileSync(invalid, 'invalid package'); f.state.picked = invalid;
  await assert.rejects(f.updates.chooseUpdate()); assert.equal(f.updates.status().prepared.id, id);
  await assert.rejects(f.updates.discardUpdate('wrong-id'), {code: 'UPDATE_STAGE'});
  assert.equal((await f.updates.discardUpdate(id)).prepared, null);
  assert.equal(f.core.status().pendingVersion, null); assert.ok(!f.calls.includes('restart'));
});

test('a signed app can migrate the publisher release source without enabling automatic checks', async t => {
  const f=fixture(t,{saved:{repository:'Church-Tools/Old-Releases',autoCheck:false,lastCheckedAt:123},controller:{config:{repository:'church-tools/releases',previousRepositories:['church-tools/old-releases']}}});
  assert.deepEqual(f.updates.status().settings,{repository:'church-tools/releases',autoCheck:false});
  assert.equal(f.preferences().repository,'church-tools/releases');
  assert.equal(f.preferences().lastCheckedAt,0);
  await f.updates.reportReady();
  assert.equal(f.pendingTimers().length,0);
  await f.updates.checkForUpdates();
  assert.ok(f.calls.some(call=>Array.isArray(call)&&call[0]==='check'&&call[1]==='church-tools/releases'));
  assert.equal(f.updates.status().prepared,null);
});

test('release source migration preserves custom repositories and an explicitly disabled source', async t => {
  for(const repository of ['another-owner/custom-releases','']){
    const f=fixture(t,{saved:{repository,autoCheck:false,lastCheckedAt:123},controller:{config:{repository:'church-tools/releases',previousRepositories:['church-tools/old-releases']}}});
    assert.deepEqual(f.updates.status().settings,{repository,autoCheck:false});
    assert.equal(f.preferences().repository,repository);
    await f.updates.reportReady();
    assert.equal(f.pendingTimers().length,0);
  }
});

test('GitHub download passes through the real verifier and exposes a review without automatic installation', async t => {
  const f = fixture(t);
  await f.updates.configureUpdates({repository: 'https://github.com/church-tools/churchkit', autoCheck: true});
  const checked = await f.updates.checkForUpdates();
  assert.equal(checked.online.status, 'available'); assert.equal(checked.online.version, '0.4.1');
  assert.equal(checked.online.asset, undefined); assert.equal(checked.online.repository, undefined);
  assert.equal(f.preferences().lastCheckedAt, f.state.time);
  const downloaded = await f.updates.downloadUpdate();
  assert.equal(downloaded.prepared.version, '0.4.1'); assert.equal(downloaded.prepared.verifiedPublisher, trust.publisher);
  assert.equal(downloaded.prepared.releaseNotes, f.state.bundle.manifest.releaseNotes);
  assert.deepEqual(fs.readdirSync(f.downloadDir), [], 'temporary downloads are removed after verification');
  assert.equal(f.core.status().pendingVersion, null);
  for (const forbidden of ['prepare', 'freeze', 'activate', 'restart']) assert.ok(!f.calls.includes(forbidden));
});

test('a wrong filename, signed release mismatch, or corrupted download cannot be activated', async t => {
  const f = fixture(t); await f.updates.configureUpdates({repository: 'church-tools/churchkit', autoCheck: false});
  await f.updates.checkForUpdates();
  f.state.filename = '../outside.churchkit-update';
  await assert.rejects(f.updates.downloadUpdate(), /filename does not match/);
  assert.equal(fs.existsSync(f.downloadDir), false);
  f.state.filename = null; f.state.bundle = release('0.4.2', 4002);
  await assert.rejects(f.updates.downloadUpdate(), /signed update version does not match/);
  assert.equal(f.updates.status().prepared, null); assert.equal(f.core.status().pendingVersion, null);
  f.state.bundle = release(); f.state.bundle.buffer[f.state.bundle.buffer.length - 1] ^= 1;
  await assert.rejects(f.updates.downloadUpdate(), {code: 'UPDATE_HASH'});
  assert.equal(f.updates.status().online.status, 'error'); assert.equal(f.updates.status().prepared, null);
  assert.deepEqual(fs.readdirSync(f.downloadDir), []); assert.ok(!f.calls.includes('activate'));
});

test('automatic checks begin after boot health, respect persisted six-hour timing, and never download', async t => {
  const f = fixture(t);
  await f.updates.configureUpdates({repository: 'church-tools/churchkit', autoCheck: true});
  assert.equal(f.pendingTimers().length, 0, 'configuration before boot readiness does not start network work');
  await f.updates.reportReady();
  assert.equal(f.pendingTimers().length, 1); assert.equal(f.pendingTimers()[0].delay, STARTUP_DELAY);
  await f.fireTimer();
  assert.equal(f.calls.filter(call => Array.isArray(call) && call[0] === 'check').length, 1);
  assert.equal(f.pendingTimers().length, 1); assert.equal(f.pendingTimers()[0].delay, CHECK_INTERVAL);
  assert.equal(f.preferences().lastCheckedAt, f.state.time);
  f.updates.dispose(); f.state.time += 60 * 60 * 1000;
  const reopened = f.create(); assert.equal(f.pendingTimers().length, 0);
  await reopened.reportReady();
  assert.equal(f.pendingTimers()[0].delay, 5 * 60 * 60 * 1000, 'another app launch keeps the six-hour preference throttle');
  assert.ok(!f.calls.some(call => Array.isArray(call) && call[0] === 'download'));
  assert.ok(!f.calls.includes('activate')); assert.ok(!f.calls.includes('restart'));
  await reopened.configureUpdates({repository: 'church-tools/churchkit', autoCheck: false});
  assert.equal(f.pendingTimers().length, 0);
  await reopened.checkForUpdates();
  assert.equal(f.calls.filter(call => Array.isArray(call) && call[0] === 'check').length, 2, 'an explicit check remains available');
});

test('failed automatic checks are throttled and changing repository resets only the check source', async t => {
  const f = fixture(t); await f.updates.configureUpdates({repository: 'church-tools/churchkit', autoCheck: true});
  f.state.checkError = new Error('GitHub is offline'); await f.updates.reportReady(); await f.fireTimer();
  assert.equal(f.updates.status().online.status, 'error'); assert.match(f.updates.status().online.error, /offline/);
  assert.equal(f.pendingTimers()[0].delay, CHECK_INTERVAL);
  f.state.checkError = null;
  await f.updates.configureUpdates({repository: 'another-owner/churchkit', autoCheck: true});
  assert.equal(f.updates.status().online.status, 'idle'); assert.equal(f.preferences().lastCheckedAt, 0);
  assert.equal(f.pendingTimers()[0].delay, STARTUP_DELAY);
  await assert.rejects(f.updates.downloadUpdate(), /Check for an available update/);
  await f.updates.configureUpdates({repository: '', autoCheck: true});
  assert.deepEqual(f.updates.status().settings, {repository: '', autoCheck: false}); assert.equal(f.pendingTimers().length, 0);
});

test('install waits for durable saving, then freezes writes, activates and requests a restart in that order', async t => {
  const gate = deferred(), started = deferred();
  const f = fixture(t); f.state.picked = f.save(); const chosen = await f.updates.chooseUpdate(); f.calls.length = 0;
  f.updates.dispose();
  const controller = f.create({prepare: async () => { f.calls.push('prepare'); started.resolve(); await gate.promise; f.calls.push('saved'); }});
  const installing = controller.installUpdate(chosen.prepared.id); await started.promise;
  assert.deepEqual(f.calls, ['idle', 'prepare']); assert.equal(f.state.frozen, false); assert.equal(f.core.status().pendingVersion, null);
  gate.resolve(); assert.deepEqual(await installing, {restarting: true});
  assert.deepEqual(f.calls, ['idle', 'prepare', 'saved', 'idle', 'freeze', 'activate', 'restart']);
  assert.equal(f.state.frozen, true); assert.equal(f.core.status().pendingVersion, '0.4.1');
  assert.equal(f.preferences().pendingAction.action, 'installed'); assert.equal(f.preferences().pendingAction.version, '0.4.1');
  assert.equal(f.preferences().pendingAction.previousVersion, '0.4.0');
});

test('new boot health confirms the real update and rollback produces an accurate recovery result', async t => {
  const f = fixture(t); f.state.picked = f.save(); const selected = await f.updates.chooseUpdate();
  await f.updates.installUpdate(selected.prepared.id); f.updates.dispose();
  const next = createUpdateManager(f.options), nextSelection = next.selectForLaunch();
  assert.equal(next.status().trial, true);
  const updated = f.create({context: {manager: next, selection: nextSelection}});
  assert.equal(updated.status().rollback.available, false, 'rollback is unavailable while a trial is not healthy');
  const healthy = await updated.reportReady();
  assert.equal(next.status().trial, false); assert.equal(healthy.currentVersion, '0.4.1');
  assert.equal(healthy.lastResult.action, 'installed'); assert.equal(healthy.lastResult.version, '0.4.1');
  assert.equal(healthy.rollback.available, true); assert.equal(healthy.rollback.version, '0.4.0');
  assert.equal(f.preferences().pendingAction, null);
  await updated.rollbackUpdate(); updated.dispose(); assert.equal(next.status().pendingVersion, '0.4.0');
  const previous = createUpdateManager(f.options), previousSelection = previous.selectForLaunch();
  const restored = f.create({context: {manager: previous, selection: previousSelection}});
  const result = await restored.reportReady();
  assert.equal(result.currentVersion, '0.4.0');
  assert.equal(f.preferences().lastResult.action, 'rolledBack');
  assert.equal(f.preferences().lastResult.message, 'Restored ChurchKit 0.4.0.');
  assert.match(result.lastResult.message, /previous working version was restored/);
});

test('active work or a save failure prevents activation, including work that begins while saving', async t => {
  for (const reason of ['active-before-save', 'save-failure', 'active-after-save']) await t.test(reason, async t => {
    const f = fixture(t); f.state.picked = f.save(); const chosen = await f.updates.chooseUpdate(); f.calls.length = 0; f.updates.dispose();
    let assertions = 0;
    const controller = f.create({
      assertIdle: () => { f.calls.push('idle'); assertions++; if (reason === 'active-before-save' || reason === 'active-after-save' && assertions === 2) throw new Error('Active media download'); },
      prepare: async () => { f.calls.push('prepare'); if (reason === 'save-failure') throw new Error('Election could not be saved'); }
    });
    await assert.rejects(controller.installUpdate(chosen.prepared.id), reason === 'save-failure' ? /could not be saved/ : /Active media/);
    assert.equal(f.core.status().pendingVersion, null); assert.equal(f.state.frozen, false);
    assert.ok(!f.calls.includes('activate')); assert.ok(!f.calls.includes('restart')); assert.ok(!f.calls.includes('freeze'));
    assert.equal(f.calls.includes('prepare'), reason !== 'active-before-save');
    assert.equal(f.calls.includes('cancelPreparation'), reason === 'active-after-save');
  });
});

test('activation and restart failures release the save fence, and failed restart cancels the pending journal', async t => {
  const f = fixture(t); f.state.picked = f.save(); const chosen = await f.updates.chooseUpdate(); f.calls.length = 0;
  await assert.rejects(f.updates.installUpdate('wrong-id'), {code: 'UPDATE_STAGE'});
  assert.equal(f.state.frozen, false); assert.equal(f.core.status().pendingVersion, null);
  assert.ok(f.calls.includes('unfreeze')); assert.ok(f.calls.includes('cancelPreparation')); assert.ok(!f.calls.includes('restart'));
  f.updates.dispose(); f.calls.length = 0;
  const failing = f.create({restart: async () => { f.calls.push('restart'); throw new Error('Windows restart request failed'); }});
  await assert.rejects(failing.installUpdate(chosen.prepared.id), /restart request failed/);
  assert.deepEqual(f.calls, ['idle', 'prepare', 'idle', 'freeze', 'activate', 'restart', 'cancelPending', 'unfreeze', 'cancelPreparation']);
  assert.equal(f.core.status().pendingVersion, null); assert.equal(f.state.frozen, false); assert.equal(f.preferences().pendingAction, null);
  assert.equal(createUpdateManager(f.options).selectForLaunch().version, '0.4.0');
});

test('failure to persist the pending update prevents activation and restores normal interaction', async t => {
  const f = fixture(t); f.state.picked = f.save(); const chosen = await f.updates.chooseUpdate(); f.calls.length = 0;
  fs.mkdirSync(f.settingsFile);
  await assert.rejects(f.updates.installUpdate(chosen.prepared.id));
  assert.equal(f.core.status().pendingVersion, null); assert.equal(f.state.frozen, false);
  assert.ok(!f.calls.includes('activate')); assert.ok(!f.calls.includes('restart'));
  assert.ok(f.calls.includes('unfreeze')); assert.ok(f.calls.includes('cancelPreparation'));
});

test('an outstanding native picker excludes other mutations while status remains readable', async t => {
  const gate = deferred(), f = fixture(t); f.updates.dispose();
  const controller = f.create({pickFile: () => gate.promise});
  const choosing = controller.chooseUpdate();
  assert.equal(controller.status().supported, true);
  for (const operation of [() => controller.checkForUpdates(), () => controller.downloadUpdate(), () => controller.installUpdate('opaque'), () => controller.configureUpdates({repository: '', autoCheck: false})]) {
    await assert.rejects(operation(), /Another update operation/);
  }
  gate.resolve(null); assert.deepEqual(await choosing, {cancelled: true});
  await controller.configureUpdates({repository: '', autoCheck: false});
});

test('every update IPC action validates the main sender before invoking its controller method', async () => {
  const registered = new Map(), actions = [], validations = [];
  const names = {status: 'status', choose: 'chooseUpdate', install: 'installUpdate', discard: 'discardUpdate', rollback: 'rollbackUpdate', configure: 'configureUpdates', check: 'checkForUpdates', download: 'downloadUpdate', ready: 'reportReady'};
  const updates = Object.fromEntries(Object.values(names).map(name => [name, (...args) => { actions.push([name, args]); return name; }]));
  registerUpdateIPC({ipcMain: {handle: (channel, handler) => registered.set(channel, handler)}, updates,
    validateSender: event => { validations.push(event); if (!event.allowed) throw new Error('Invalid application window'); }});
  assert.equal(registered.size, 9);
  for (const [name, method] of Object.entries(names)) {
    const handler = registered.get('churchkit:update-' + name), before = actions.length;
    assert.throws(() => handler({allowed: false}, 'renderer-supplied-path'), /Invalid application window/);
    assert.equal(actions.length, before, name + ' must not run for a rejected sender');
    const arg = name === 'configure' ? {repository: 'owner/repository', autoCheck: true} : 'opaque-id';
    assert.equal(await handler({allowed: true}, arg), method);
    assert.deepEqual(actions.at(-1), [method, ['configure', 'install', 'discard'].includes(name) ? [arg] : []]);
  }
  assert.equal(validations.length, 18);
});
