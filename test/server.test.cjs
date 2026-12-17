'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createChurchKitServer} = require('../server/index.cjs');
const Election = require('../server/election.cjs');
const Layouts = require('../public/screen-layouts.js');

function session(changes = {}) {
  return {...Election.emptySession(), sessionTitle: 'Board election', churchName: 'Test Church', membersPresent: 100,
    candidates: [{id: 1, name: 'Alice Example', role: 'Secretary', votes: 67}, {id: 2, name: 'Bob Example', role: 'Treasurer', votes: 22}],
    auditLog: [{time: '2026-12-11T00:00:00Z', action: 'Private scrutineer note'}], ...changes};
}

async function fixture(t, overrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churchkit-server-test-'));
  const calls = [];
  const fault = {request: null, showElection: null, status: null};
  const pp = {
    async status() { if (fault.status) throw fault.status; return {connected: true}; },
    async messages() { return []; },
    async request(body) { calls.push(['request', body]); if (fault.request) throw fault.request; return {status: 200, statusText: 'OK', body: 'true'}; },
    async showScripture(body) { calls.push(['scripture', body]); return {sent: true}; },
    async showElection(body) { calls.push(['election', body]); if (fault.showElection) throw fault.showElection; return {sent: true}; },
    async clear(kind) { calls.push(['clear', kind]); return {cleared: true}; }
  };
  Object.assign(pp, overrides.pp);
  const media = {list: () => [], status: async () => ({ready: false}), shutdown: async () => {}, ...overrides.media};
  let app, cookie;
  async function request(route, {method = 'GET', data, authorized = false, headers = {}} = {}) {
    const body = data === undefined ? null : typeof data === 'string' ? data : JSON.stringify(data);
    const actualHeaders = {...(body === null ? {} : {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body)}),
      ...(authorized ? {'Cookie': cookie, 'Origin': app.origin, 'X-ChurchKit-Client': '1'} : {}), ...headers};
    return new Promise((resolve, reject) => {
      const req = http.request(app.origin + route, {method, headers: actualHeaders}, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json; try { json = JSON.parse(text); } catch {}
          resolve({status: res.statusCode, headers: res.headers, text, json});
        });
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  async function start() {
    app = createChurchKitServer({dataDir, pp, media});
    await app.listen(0);
    const response = await request('/');
    const setCookie = response.headers['set-cookie']?.[0];
    assert.ok(setCookie?.includes('HttpOnly'), 'operator cookie must be HTTP-only');
    assert.ok(setCookie?.includes('SameSite=Strict'), 'operator cookie must be SameSite Strict');
    cookie = setCookie.split(';')[0];
  }
  async function stop() { if (app) { const previous = app; app = null; await previous.close(); } }
  t.after(async () => { await stop(); fs.rmSync(dataDir, {recursive: true, force: true}); });
  await start();
  return {request, calls, fault, dataDir, get app() { return app; }, get origin() { return app.origin; }, get cookie() { return cookie; },
    async restart() { await stop(); await start(); },
    save: (value, revision) => request('/api/election', {method: 'POST', data: {session: value, revision}, authorized: true}),
    publish: (revision, mode = 'results', destination = 'web') => request('/api/election/publish', {method: 'POST', data: {revision, mode, destination}, authorized: true})};
}

test('YouTube inspection and downloads require the current explicit authorisation before tools run', async t => {
  const calls=[];
  const f=await fixture(t,{media:{inspect:async body=>{calls.push(['inspect',body]);return {title:'Authorised clip'};},enqueue:async body=>{calls.push(['enqueue',body]);return {id:'authorised-job'};},
    enqueueBatch:async body=>{calls.push(['batch',body]);return {jobs:[{id:'authorised-job'}],duplicates:0};}}});
  for(const route of ['/api/media/inspect','/api/media/jobs','/api/media/batch']){
    for(const permission of [{},{authorized:true},{authorized:false,authorization:'youtube-permission-v1'},{authorized:true,authorization:'old-confirmation'}]){
      const response=await f.request(route,{method:'POST',authorized:true,data:{url:'https://www.youtube.com/watch?v=YE7VzlLtp-4',...permission}});
      assert.equal(response.status,400);
      assert.match(response.json.error,/YouTube authorisation/);
    }
  }
  assert.deepEqual(calls,[]);
  for(const [route,status] of [['/api/media/inspect',200],['/api/media/jobs',201]]){
    const response=await f.request(route,{method:'POST',authorized:true,data:{url:'https://www.youtube.com/watch?v=YE7VzlLtp-4',authorized:true,authorization:'youtube-permission-v1'}});
    assert.equal(response.status,status);
  }
  const batch={urls:['https://youtu.be/YE7VzlLtp-4'],authorized:true,authorization:'youtube-permission-v1',format:'mp3'};
  assert.equal((await f.request('/api/media/batch',{method:'POST',data:batch})).status,401);
  assert.equal((await f.request('/api/media/batch',{method:'POST',authorized:true,data:batch})).status,201);
  assert.deepEqual(calls.map(call=>call[0]),['inspect','enqueue','batch']);
  assert.deepEqual(calls.at(-1)[1],batch);
});

test('loopback Host and cookie/origin/client-header guards protect private state and writes', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/settings')).status, 401);
  assert.equal((await f.request('/api/election')).status, 401);
  assert.equal((await f.request('/api/bootstrap')).status, 401);
  assert.equal((await f.request('/api/output', {headers: {Host: 'evil.example'}})).status, 403);
  assert.equal((await f.request('/api/settings', {authorized: true, headers: {Host: 'localhost:' + new URL(f.origin).port}})).status, 403);
  assert.equal((await f.request('/api/settings', {authorized: true, headers: {Origin: 'https://evil.example'}})).status, 403);
  const data = {churchName: 'Unauthorised rename'};
  assert.equal((await f.request('/api/settings', {method: 'POST', data})).status, 401);
  assert.equal((await f.request('/api/settings', {method: 'POST', data, headers: {Cookie: f.cookie}})).status, 403);
  assert.equal((await f.request('/api/settings', {method: 'POST', data, headers: {Cookie: f.cookie, Origin: f.origin}})).status, 403);
  assert.equal((await f.request('/api/settings', {method: 'POST', data, headers: {Cookie: f.cookie, 'X-ChurchKit-Client': '1'}})).status, 403);
  assert.equal((await f.request('/api/settings', {method: 'POST', data, authorized: true, headers: {Origin: 'https://evil.example'}})).status, 403);
  assert.equal((await f.request('/api/settings', {method: 'POST', data, authorized: true, headers: {'Content-Type': 'text/plain'}})).status, 415);
  assert.equal((await f.request('/api/settings', {authorized: true})).json.churchName, '');
  assert.equal(f.calls.length, 0, 'denied requests never call ProPresenter');
});

test('blank and counting output never disclose private candidates, counts or audit entries', async t => {
  const f = await fixture(t);
  assert.equal((await f.save(session(), 0)).status, 200);
  const blank = await f.request('/api/output');
  assert.equal(blank.status, 200);
  assert.equal(blank.json.mode, 'blank');
  assert.deepEqual(Object.keys(blank.json).sort(), ['id', 'mode', 'publishedAt']);
  assert.equal((await f.publish(1, 'counting')).status, 200);
  const counting = await f.request('/api/output');
  assert.equal(counting.json.mode, 'counting');
  assert.equal(counting.json.sessionTitle, 'Board election');
  for (const key of ['candidates', 'motionVotes', 'membersPresent', 'threshold', 'total', 'wholePapers', 'auditLog']) {
    assert.equal(counting.json[key], undefined, key + ' must remain private');
  }
  assert.ok(!counting.text.includes('Alice Example'));
  assert.ok(!counting.text.includes('Private scrutineer note'));
  assert.equal((await f.request('/api/election', {authorized: true})).json.session.candidates[0].votes, 67);
});

test('autosave uses optimistic revisions and refuses stale overwrites', async t => {
  const f = await fixture(t);
  const first = await f.save(session(), 0);
  assert.equal(first.status, 200);
  assert.equal(first.json.revision, 1);
  const stale = await f.save(session({sessionTitle: 'Stale window'}), 0);
  assert.equal(stale.status, 409);
  assert.equal(stale.json.conflict, true);
  assert.equal(stale.json.revision, 1);
  const current = await f.request('/api/election', {authorized: true});
  assert.equal(current.json.session.sessionTitle, 'Board election');
  assert.equal(current.json.revision, 1);
  assert.equal((await f.publish(0)).status, 409);
  assert.equal((await f.request('/api/output')).json.mode, 'blank');
});

test('negative or fractional tallies fail before saving and leave the previous session intact', async t => {
  const f = await fixture(t);
  assert.equal((await f.save(session(), 0)).status, 200);
  for (const patch of [
    {candidates: [{id: 1, name: 'Alice', votes: -1}]},
    {candidates: [{id: 1, name: 'Alice', votes: 1.5}]},
    {wholePapers: -1},
    {membersPresent: -1},
    {motionVotes: {For: 1, Against: -1, Abstain: 0}}
  ]) assert.equal((await f.save(session(patch), 1)).status, 400);
  const current = await f.request('/api/election', {authorized: true});
  assert.equal(current.json.revision, 1);
  assert.equal(current.json.session.candidates[0].votes, 67);
});

test('attendance limit is a non-blocking operator check for published candidate and motion results', async t => {
  const f = await fixture(t);
  const over = session({candidates: [{id: 1, name: 'Alice', votes: 101}], wholePapers: 2});
  assert.equal((await f.save(over, 0)).status, 200);
  assert.equal((await f.publish(1)).status, 200);
  let publicOutput = (await f.request('/api/output')).json;
  assert.equal(publicOutput.mode, 'results');
  assert.equal(publicOutput.candidates[0].votes, 101);
  assert.ok(!JSON.stringify(publicOutput).includes('Operator only'));
  const motion = session({sessionType: 'motion', motionVotes: {For: 60, Against: 30, Abstain: 11}});
  assert.equal((await f.save(motion, 1)).status, 200);
  assert.equal((await f.publish(2)).status, 200);
  publicOutput = (await f.request('/api/output')).json;
  assert.equal(publicOutput.mode, 'results');
  assert.equal(publicOutput.candidates.reduce((total, candidate) => total + candidate.votes, 0), 101);
  const noMembers = session({membersPresent: 0});
  assert.equal((await f.save(noMembers, 2)).status, 200);
  assert.equal((await f.publish(3)).status, 400, 'attendance is still required to start publication');
  assert.equal((await f.request('/api/output')).json.mode, 'results', 'failed publication preserves the previous audience screen');
});

test('published results remain a fixed snapshot until explicitly republished', async t => {
  const f = await fixture(t);
  await f.save(session(), 0);
  assert.equal((await f.publish(1)).status, 200);
  const first = (await f.request('/api/output')).json;
  assert.equal(first.candidates[0].votes, 67);
  const changed = session(); changed.candidates[0].votes = 70;
  assert.equal((await f.save(changed, 1)).status, 200);
  const stillPublished = (await f.request('/api/output')).json;
  assert.equal(stillPublished.id, first.id);
  assert.equal(stillPublished.candidates[0].votes, 67);
  assert.equal((await f.publish(2)).status, 200);
  const republished = (await f.request('/api/output')).json;
  assert.notEqual(republished.id, first.id);
  assert.equal(republished.candidates[0].votes, 70);
  assert.equal(republished.auditLog, undefined);
});

test('restart restores saved settings and private session but starts public output blank', async t => {
  const f = await fixture(t);
  await f.save(session(), 0);
  const settings = {churchName: 'Saved Church', propresenter: {host: '192.168.1.20', port: 1205, scriptureMessageId: 'scripture', electionMessageId: 'elections'}};
  assert.equal((await f.request('/api/settings', {method: 'POST', data: settings, authorized: true})).status, 200);
  assert.equal((await f.publish(1)).status, 200);
  const oldCookie = f.cookie;
  await f.restart();
  assert.notEqual(f.cookie, oldCookie, 'operator cookie rotates on restart');
  const restored = (await f.request('/api/bootstrap', {authorized: true})).json;
  assert.equal(restored.settings.churchName, 'Saved Church');
  assert.equal(restored.settings.propresenter.host, '192.168.1.20');
  assert.equal(restored.settings.propresenter.port, 1205);
  assert.equal(restored.settings.propresenter.electionMessageId, 'elections');
  assert.equal(restored.election.revision, 1);
  assert.equal(restored.election.session.candidates[0].votes, 67);
  assert.equal(restored.output.mode, 'blank');
  assert.equal((await f.request('/api/output')).json.candidates, undefined);
  assert.equal((await f.request('/api/settings', {headers: {Cookie: oldCookie}})).status, 401);
  assert.equal(f.calls.length, 0, 'restart does not replay any ProPresenter command');
});

test('invalid settings are rejected without changing current or saved configuration', async t => {
  const f = await fixture(t);
  const initial = (await f.request('/api/settings', {authorized: true})).json;
  for (const propresenter of [{port: 0}, {port: 65536}, {port: 1.5}, {host: 'http://127.0.0.1'}, {host: 'user@127.0.0.1'}]) {
    assert.equal((await f.request('/api/settings', {method: 'POST', data: {propresenter}, authorized: true})).status, 400);
  }
  assert.deepEqual((await f.request('/api/settings', {authorized: true})).json, initial);
  await f.restart();
  assert.deepEqual((await f.request('/api/settings', {authorized: true})).json, initial);
});

test('ProPresenter errors preserve uncertainty and do not mark a new snapshot as published', async t => {
  const f = await fixture(t);
  await f.save(session(), 0);
  await f.publish(1, 'counting');
  const previous = (await f.request('/api/output')).json;
  f.fault.showElection = Object.assign(new Error('ProPresenter timed out after dispatch'), {possiblyApplied: true});
  const failed = await f.publish(1, 'results', 'propresenter');
  assert.ok(failed.status >= 400);
  assert.equal(failed.json.possiblyApplied, true);
  assert.match(failed.json.error, /timed out/);
  assert.equal(failed.json.output, undefined);
  assert.equal((await f.request('/api/output')).json.id, previous.id);
  f.fault.request = Object.assign(new Error('Message not found'), {statusCode: 404, possiblyApplied: false});
  const proxy = await f.request('/api/pp/request', {method: 'POST', data: {method: 'POST', path: '/v1/message/missing/trigger', body: []}, authorized: true});
  assert.equal(proxy.status, 404);
  assert.equal(proxy.json.possiblyApplied, false);
  assert.equal(proxy.json.sent, undefined);
  f.fault.status = new Error('Connection refused');
  const status = await f.request('/api/pp/status', {authorized: true});
  assert.ok(status.status >= 400);
  assert.equal(status.json.connected, undefined);
});

test('ProPresenter publication uses approved result text and clear targets only the election Message', async t => {
  const f = await fixture(t);
  await f.save(session({thresholdPct:67}), 0);
  const result = await f.publish(1, 'results', 'propresenter');
  assert.equal(result.status, 200);
  const [kind, payload] = f.calls.at(-1);
  assert.equal(kind, 'election');
  assert.equal(payload.title, 'Board election');
  assert.match(payload.results, /Alice Example: 67/);
  assert.match(payload.results, /67 votes required/);
  assert.ok(!payload.results.includes('Private scrutineer note'));
  assert.equal((await f.publish(1, 'blank', 'propresenter')).status, 200);
  assert.deepEqual(f.calls.at(-1), ['clear', 'election']);
  assert.equal((await f.request('/api/output')).json.mode, 'blank');
});

test('election thresholds use inclusive percentage boundaries and round fractional votes up', () => {
  for (const [membersPresent, thresholdPct, expected] of [[100, 67, 67], [3, 67, 3], [3, 50, 2], [100, 50, 50], [99, 100, 99], [250, 64.4, 161], [375, 66.4, 249]]) {
    const current = Election.validateSession(session({membersPresent, thresholdPct, candidates: [{id: 1, name: 'Candidate', votes: 0}]}));
    const snapshot = Election.publicSnapshot(current);
    assert.equal(snapshot.threshold, expected, `${thresholdPct}% of ${membersPresent} members`);
  }
  const boundary = Election.publicSnapshot(Election.validateSession(session({thresholdPct:67})));

  assert.match(Election.resultsText(boundary), /Alice Example: 67.*threshold reached/);
  assert.doesNotMatch(Election.resultsText(boundary).split('\n').find(line => line.startsWith('Bob Example')), /threshold reached/);
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}

test('the update fence refuses all API mutations while reads stay available, then cancellation restores saving', async t => {
  const f = await fixture(t);
  await f.save(session(), 0); await f.publish(1, 'counting');
  const before = (await f.request('/api/bootstrap', {authorized: true})).json;
  assert.doesNotThrow(() => f.app.assertCanUpdate()); f.app.freezeForUpdate();
  for (const [route, data] of [
    ['/api/settings', {churchName: 'Should not save'}], ['/api/pp/config', {host: '192.168.0.20'}],
    ['/api/election', {revision: 1, session: session({sessionTitle: 'Should not save'})}],
    ['/api/election/publish', {revision: 1, mode: 'results', destination: 'propresenter'}],
    ['/api/pp/request', {method: 'POST', path: '/v1/message/example/trigger', body: []}],
    ['/api/pp/scripture', {reference: 'John 3:16', verse: 'Text'}], ['/api/pp/clear', {kind: 'election'}],
    ['/api/media/inspect', {url: 'https://www.youtube.com/watch?v=example'}],
    ['/api/media/jobs', {authorized: true, url: 'https://www.youtube.com/watch?v=example'}],
    ['/api/media/jobs/known-job/cancel', {}]
  ]) {
    const response = await f.request(route, {method: 'POST', data, authorized: true});
    assert.equal(response.status, 503, route + ' must not mutate during restart');
    assert.match(response.json.error, /restarting for an update/);
  }
  assert.equal(f.calls.length, 0, 'frozen requests never trigger ProPresenter');
  const during = (await f.request('/api/bootstrap', {authorized: true})).json;
  assert.deepEqual(during, before);
  assert.equal((await f.request('/api/election', {authorized: true})).status, 200);
  assert.equal((await f.request('/api/settings', {authorized: true})).status, 200);
  assert.equal((await f.request('/api/output')).json.mode, 'counting');
  f.app.cancelUpdate(); f.app.cancelUpdate();
  const saved = await f.save(session({sessionTitle: 'Saved after cancellation'}), 1);
  assert.equal(saved.status, 200); assert.equal(saved.json.revision, 2);
  assert.equal(saved.json.session.sessionTitle, 'Saved after cancellation');
});

test('queued and active media jobs prevent update freeze until they finish or are cancelled', async t => {
  const jobs = [], f = await fixture(t, {media: {list: () => jobs}});
  for (const status of ['queued', 'running', 'processing', 'downloading']) {
    jobs.splice(0, jobs.length, {id: 'active', status});
    assert.throws(() => f.app.assertCanUpdate(), /active MediaCue downloads/);
    assert.throws(() => f.app.freezeForUpdate(), /active MediaCue downloads/);
  }
  jobs.splice(0, jobs.length, ...['completed', 'cancelled', 'failed', 'interrupted'].map((status, index) => ({id: String(index), status})));
  assert.doesNotThrow(() => f.app.assertCanUpdate());
  f.app.freezeForUpdate(); f.app.cancelUpdate();
  assert.equal((await f.save(session(), 0)).status, 200, 'a refused freeze did not permanently lock saving');
});

test('a save whose request body is still arriving prevents restart until it is durably handled', async t => {
  const f = await fixture(t), payload = JSON.stringify({revision: 0, session: session()}), started = deferred();
  f.app.server.once('request', () => started.resolve());
  const response = deferred();
  const req = http.request(f.origin + '/api/election', {method: 'POST', headers: {
    Cookie: f.cookie, Origin: f.origin, 'X-ChurchKit-Client': '1', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload)
  }}, res => {
    const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('error', response.reject);
    res.on('end', () => response.resolve({status: res.statusCode, json: JSON.parse(Buffer.concat(chunks))}));
  });
  req.on('error', response.reject); t.after(() => req.destroy());
  req.write(payload.slice(0, 12)); await started.promise;
  assert.throws(() => f.app.assertCanUpdate(), /current save/);
  assert.throws(() => f.app.freezeForUpdate(), /current save/);
  req.end(payload.slice(12));
  const saved = await response.promise; assert.equal(saved.status, 200); assert.equal(saved.json.revision, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dataDir, 'election.json'), 'utf8')).session.candidates[0].votes, 67);
  assert.doesNotThrow(() => f.app.freezeForUpdate()); f.app.cancelUpdate();
});

test('pending publication and media inspection prevent restart and both success and error release the guard', async t => {
  const publication = deferred(), publicationStarted = deferred(), inspection = deferred(), inspectionStarted = deferred();
  const f = await fixture(t, {
    pp: {showElection: async () => { publicationStarted.resolve(); return publication.promise; }},
    media: {inspect: async () => { inspectionStarted.resolve(); return inspection.promise; }}
  });
  t.after(() => { publication.resolve({sent: true}); inspection.resolve({title: 'Cancelled test'}); });
  await f.save(session(), 0);
  const publishing = f.publish(1, 'results', 'propresenter'); await publicationStarted.promise;
  assert.throws(() => f.app.assertCanUpdate(), /ProPresenter operation/);
  assert.throws(() => f.app.freezeForUpdate(), /ProPresenter operation/);
  publication.resolve({sent: true}); assert.equal((await publishing).status, 200);
  assert.doesNotThrow(() => f.app.assertCanUpdate());
  const inspecting = f.request('/api/media/inspect', {method: 'POST', data: {url: 'https://www.youtube.com/watch?v=example', authorized: true, authorization: 'youtube-permission-v1'}, authorized: true});
  await inspectionStarted.promise; assert.throws(() => f.app.freezeForUpdate(), /media check/);
  inspection.reject(new Error('Video inspection failed')); const failed = await inspecting;
  assert.equal(failed.status, 400); assert.match(failed.json.error, /Video inspection failed/);
  assert.doesNotThrow(() => f.app.freezeForUpdate()); f.app.cancelUpdate();
  assert.equal((await f.save(session({sessionTitle: 'Still usable'}), 1)).status, 200);
});

test('show counting streams saved changes, hide removes candidate data, and restart stays private', async t => {
  const f = await fixture(t);
  const changeVisibility = (show, revision) => f.request('/api/election/counting', {method:'POST', authorized:true, data:{show,revision}});
  await f.save(session(), 0);
  assert.equal((await changeVisibility(true, 0)).status, 409);
  const shown = await changeVisibility(true, 1);
  assert.equal(shown.status, 200); assert.equal(shown.json.counting.visible, true);
  assert.equal(shown.json.output.live, true); assert.ok(shown.json.output.layout);
  const changed=session(); changed.candidates[0].votes++;
  const saved=await f.save(changed,1);
  assert.equal(saved.json.counting.visible,true);
  assert.equal(saved.json.output.candidates[0].votes,68);
  assert.equal(saved.json.output.layout,undefined,'unchanged embedded images are not resent with every tally');
  assert.equal((await f.request('/api/output')).json.candidates[0].votes,68);
  const hidden=await changeVisibility(false,0);
  assert.equal(hidden.status,200,'hiding is possible even with a stale local revision');
  assert.equal(hidden.json.counting.visible,false); assert.equal(hidden.json.output.mode,'counting');
  assert.equal(hidden.json.output.candidates,undefined);
  changed.candidates[0].votes++;
  const privateSave=await f.save(changed,2);
  assert.equal(privateSave.json.output.mode,'counting');
  assert.equal(privateSave.json.output.candidates,undefined);
  assert.equal((await f.request('/api/output')).text.includes('Alice Example'),false);
  await changeVisibility(true,3); await f.restart();
  const boot=(await f.request('/api/bootstrap',{authorized:true})).json;
  assert.equal(boot.counting.visible,false); assert.equal(boot.output.mode,'blank');
  assert.equal(boot.election.session.candidates[0].votes,69);
  assert.equal(boot.layouts,undefined,'large design libraries are deferred until the editor opens');
  assert.equal(f.calls.length,0,'live web display does not repeatedly trigger ProPresenter Messages');
});

test('reaching and exceeding attendance never hides an active live audience screen', async t => {
  const f=await fixture(t);
  assert.equal((await f.save(session(),0)).status,200);
  const shown=await f.request('/api/election/counting',{method:'POST',authorized:true,data:{revision:1,show:true}});
  assert.equal(shown.status,200);
  assert.equal(shown.json.counting.visible,true);
  let revision=1;
  for (const votes of [100, 101, 120, 99]) {
    const changed=session({candidates:[{id:1,name:'Alice Example',role:'Secretary',votes},{id:2,name:'Bob Example',role:'Treasurer',votes:22}]});
    const saved=await f.save(changed,revision++);
    assert.equal(saved.status,200);
    assert.equal(saved.json.counting.visible,true,'live setting must not flip off at or beyond attendance');
    assert.equal(saved.json.counting.error,null);
    const audience=(await f.request('/api/output')).json;
    assert.equal(audience.mode,'results','audience must never be replaced by the counting screen');
    assert.equal(audience.live,true);
    assert.equal(audience.candidates[0].votes,votes,'audience still receives the latest vote');
    assert.equal(audience.warning,undefined,'operator warning must not reach the audience');
    assert.equal(audience.auditLog,undefined);
  }
  const motion=session({sessionType:'motion',motionVotes:{For:75,Against:25,Abstain:1}});
  const updated=await f.save(motion,revision);
  assert.equal(updated.status,200);
  assert.equal(updated.json.counting.visible,true);
  assert.equal((await f.request('/api/output')).json.mode,'results');
  assert.equal((await f.request('/api/output')).json.candidates.reduce((a,c)=>a+c.votes,0),101);
});

test('saved designs update the audience, private drafts survive restart without becoming visible', async t => {
  const f=await fixture(t);await f.save(session(),0);await f.publish(1);
  const before=(await f.request('/api/output')).json;
  const layouts=Layouts.defaultLayouts();layouts.results.background='#112233';
  const draft=await f.request('/api/layouts/draft',{method:'POST',authorized:true,data:{baseRevision:0,draftRevision:0,layouts}});
  assert.equal(draft.status,200);assert.equal((await f.request('/api/output')).json.id,before.id);
  let designs=(await f.request('/api/layouts',{authorized:true})).json;
  assert.equal(designs.revision,0);assert.equal(designs.draft.layouts.results.background,'#112233');
  assert.notEqual(designs.layouts.results.background,'#112233');
  await f.restart();designs=(await f.request('/api/layouts',{authorized:true})).json;
  assert.equal(designs.draft.layouts.results.background,'#112233');assert.equal((await f.request('/api/output')).json.mode,'blank');
  await f.publish(1);
  const applied=await f.request('/api/layouts',{method:'POST',authorized:true,data:{revision:0,draftRevision:designs.draftRevision,layouts}});
  assert.equal(applied.status,200);assert.equal(applied.json.revision,1);assert.equal(applied.json.draft,null);
  assert.equal(applied.json.output.layout.background,'#112233');assert.equal(applied.json.output.layoutRevision,1);
  assert.equal((await f.request('/api/output')).json.candidates[0].votes,67);
  const stale=await f.request('/api/layouts',{method:'POST',authorized:true,data:{revision:0,draftRevision:0,layouts:Layouts.defaultLayouts()}});
  assert.equal(stale.status,409);assert.equal(stale.json.conflict,true);
  assert.equal((await f.request('/api/layouts/draft',{method:'POST',authorized:true,data:{baseRevision:0,draftRevision:0,layouts}})).status,409);
  assert.equal((await f.request('/api/layouts',{authorized:true})).json.draft,null);
  await f.restart();assert.equal((await f.request('/api/layouts',{authorized:true})).json.layouts.results.background,'#112233');
});

test('layout validation, draft clearing, origin checks and the update fence protect design writes', async t => {
  const f=await fixture(t),layouts=Layouts.defaultLayouts();
  assert.equal((await f.request('/api/layouts')).status,401);
  const bad=structuredClone(layouts);bad.results.elements[0].x=-1;
  assert.equal((await f.request('/api/layouts',{method:'POST',authorized:true,data:{revision:0,draftRevision:0,layouts:bad}})).status,400);
  assert.equal((await f.request('/api/layouts/draft',{method:'POST',data:{baseRevision:0,draftRevision:0,layouts}})).status,401);
  assert.equal((await f.request('/api/layouts/draft',{method:'POST',authorized:true,data:{baseRevision:0,draftRevision:0,layouts}})).status,200);
  assert.equal((await f.request('/api/layouts/draft',{method:'POST',authorized:true,data:{baseRevision:0,draftRevision:1,layouts:null}})).status,200);
  assert.equal((await f.request('/api/layouts',{authorized:true})).json.draft,null);
  f.app.freezeForUpdate();
  for(const [route,data]of[
    ['/api/layouts',{revision:0,layouts}],['/api/layouts/draft',{baseRevision:0,layouts}],
    ['/api/election/counting',{revision:0,show:false}],['/api/output/scripture',{reference:'Psalm 23:1',text:'The LORD is my shepherd.'}],['/api/output/clear',{kind:'all'}]
  ])assert.equal((await f.request(route,{method:'POST',authorized:true,data})).status,503,route);
  assert.equal((await f.request('/api/output')).json.mode,'blank');
});

test('scripture uses its saved layout and switching screens stops live counts without affecting tallies', async t => {
  const f=await fixture(t);await f.save(session(),0);
  await f.request('/api/election/counting',{method:'POST',authorized:true,data:{revision:1,show:true}});
  assert.equal((await f.request('/api/output/scripture',{method:'POST',authorized:true,data:{reference:'',text:'text'}})).status,400);
  assert.equal((await f.request('/api/output')).json.mode,'results');
  const shown=await f.request('/api/output/scripture',{method:'POST',authorized:true,data:{reference:'Psalm 23:1',text:'The LORD is my shepherd.'}});
  assert.equal(shown.status,200);assert.equal(shown.json.counting.visible,false);assert.equal(shown.json.output.mode,'scripture');
  assert.equal(shown.json.output.reference,'Psalm 23:1');assert.equal(shown.json.output.text,'The LORD is my shepherd.');
  assert.equal(shown.json.output.candidates,undefined);assert.deepEqual(shown.json.output.layout,Layouts.defaultLayouts().scripture);
  await f.save(session({wholePapers:2}),1);assert.equal((await f.request('/api/output')).json.id,shown.json.output.id);
  await f.request('/api/output/clear',{method:'POST',authorized:true,data:{kind:'election'}});
  assert.equal((await f.request('/api/output')).json.mode,'scripture','clearing another module must not hide scripture');
  await f.request('/api/output/clear',{method:'POST',authorized:true,data:{kind:'scripture'}});
  assert.equal((await f.request('/api/output')).json.mode,'blank');assert.equal(f.calls.length,0);
});

test('public event stream sends only display data and reuses the layout until its revision changes', async t => {
  const f=await fixture(t);await f.save(session(),0);
  const seen=[],waiting=[];let buffer='';
  const stream=http.get(f.origin+'/api/output/events',res=>{
    res.on('data',chunk=>{
      buffer+=chunk.toString('utf8');let boundary;
      while((boundary=buffer.indexOf('\n\n'))>=0){
        const event=buffer.slice(0,boundary);buffer=buffer.slice(boundary+2);
        const data=event.split('\n').find(line=>line.startsWith('data: '));
        if(data){seen.push(JSON.parse(data.slice(6)));for(const done of waiting.splice(0))done();}
      }
    });
  });
  t.after(()=>stream.destroy());
  async function until(predicate){
    const deadline=Date.now()+2500;
    while(!predicate()){
      assert.ok(Date.now()<deadline,'event stream should provide the accepted change');
      await new Promise(resolve=>{let timer;const done=()=>{clearTimeout(timer);resolve();};waiting.push(done);timer=setTimeout(done,50);});
    }
  }
  await until(()=>seen.length===1);assert.equal(seen[0].mode,'blank');assert.equal(seen[0].candidates,undefined);
  await f.request('/api/election/counting',{method:'POST',authorized:true,data:{revision:1,show:true}});
  await until(()=>seen.length===2);assert.ok(seen[1].layout);assert.equal(seen[1].candidates[0].votes,67);
  const changed=session();changed.candidates[0].votes=68;await f.save(changed,1);
  await until(()=>seen.length===3);assert.equal(seen[2].layout,undefined);assert.equal(seen[2].candidates[0].votes,68);
  assert.equal(seen[2].auditLog,undefined);assert.equal(JSON.stringify(seen).includes('Private scrutineer note'),false);
  const layouts=Layouts.defaultLayouts();layouts.results.background='#445566';
  await f.request('/api/layouts',{method:'POST',authorized:true,data:{revision:0,draftRevision:0,layouts}});
  await until(()=>seen.length===4);assert.equal(seen[3].layout.background,'#445566');
  await f.request('/api/election/counting',{method:'POST',authorized:true,data:{revision:2,show:false}});
  await until(()=>seen.length===5);assert.equal(seen[4].mode,'counting');assert.equal(seen[4].candidates,undefined);
  const same=await f.request('/api/output?since='+encodeURIComponent(seen[4].id));assert.equal(same.status,304);assert.equal(same.text,'');
  stream.destroy();
});

test('two editor windows cannot overwrite, delete or publish over a newer private draft', async t => {
  const f=await fixture(t),layouts=Layouts.defaultLayouts();
  const a=(await f.request('/api/layouts',{authorized:true})).json;
  const b=(await f.request('/api/layouts',{authorized:true})).json;
  assert.equal(a.draftRevision,0);assert.equal(b.draftRevision,0);
  layouts.results.background='#123456';
  const posted=await f.request('/api/layouts/draft',{method:'POST',authorized:true,data:{baseRevision:b.revision,draftRevision:b.draftRevision,layouts}});
  assert.equal(posted.status,200);assert.equal(posted.json.draftRevision,1);
  for(const data of [{baseRevision:0,draftRevision:a.draftRevision,layouts:null},{baseRevision:0,draftRevision:a.draftRevision,layouts:Layouts.defaultLayouts()}]){
    const stale=await f.request('/api/layouts/draft',{method:'POST',authorized:true,data});
    assert.equal(stale.status,409);assert.equal(stale.json.draftConflict,true);
  }
  const staleSave=await f.request('/api/layouts',{method:'POST',authorized:true,data:{revision:0,draftRevision:a.draftRevision,layouts:Layouts.defaultLayouts()}});
  assert.equal(staleSave.status,409);
  let current=(await f.request('/api/layouts',{authorized:true})).json;
  assert.equal(current.draft.layouts.results.background,'#123456');assert.equal(current.revision,0);
  const cleared=await f.request('/api/layouts/draft',{method:'POST',authorized:true,data:{baseRevision:0,draftRevision:1,layouts:null}});
  assert.equal(cleared.status,200);assert.equal(cleared.json.draftRevision,2);
  await f.restart();current=(await f.request('/api/layouts',{authorized:true})).json;
  assert.equal(current.draft,null);assert.equal(current.draftRevision,2,'deletion identity survives restart');
  const staleRecreate=await f.request('/api/layouts/draft',{method:'POST',authorized:true,data:{baseRevision:0,draftRevision:1,layouts}});
  assert.equal(staleRecreate.status,409);
  const fresh=await f.request('/api/layouts',{method:'POST',authorized:true,data:{revision:0,draftRevision:2,layouts}});
  assert.equal(fresh.status,200);assert.equal(fresh.json.revision,1);assert.equal(fresh.json.draftRevision,0);
});

test('elections publish without a passing threshold while preserving legacy rules', () => {
 const base=Election.validateSession(session({thresholdPct:null}));
 const snapshot=Election.publicSnapshot(base);
 assert.equal(snapshot.thresholdPct,null);
 assert.equal(snapshot.threshold,null);
 assert.doesNotMatch(Election.resultsText(snapshot),/threshold reached/);
 assert.match(Election.resultsText(snapshot),/No passing threshold/);
 const legacy=Election.publicSnapshot(Election.validateSession(session({thresholdPct:67})));
 assert.equal(legacy.threshold,67);
 assert.match(Election.resultsText(legacy),/threshold reached/);
});


test('scripture replaces the previous verse using the saved layout and clears only the configured legacy Message once', async t => {
  const f=await fixture(t);
  const layouts=Layouts.defaultLayouts();layouts.scripture.background='#123456';
  assert.equal((await f.request('/api/layouts',{method:'POST',authorized:true,data:{revision:0,draftRevision:0,layouts}})).status,200);
  await f.request('/api/settings',{method:'POST',authorized:true,data:{propresenter:{scriptureMessageId:'old-scripture',electionMessageId:'election'}}});
  const show=(reference,text)=>f.request('/api/output/scripture',{method:'POST',authorized:true,data:{reference,text}});
  const first=await show('Psalm 91:1','First verse');assert.equal(first.status,200);
  const second=await show('John 3:16','Second verse');assert.equal(second.status,200);
  const audience=(await f.request('/api/output')).json;
  assert.equal(audience.reference,'John 3:16');assert.equal(audience.text,'Second verse');
  assert.equal(audience.layout.background,'#123456');assert.notEqual(audience.id,first.json.output.id);
  assert.deepEqual(f.calls,[['clear','scripture']]);
});
test('unavailable legacy ProPresenter does not prevent themed scripture or retry on every verse', async t => {
  let attempts=0;
  const f=await fixture(t,{pp:{async clear(kind){assert.equal(kind,'scripture');attempts++;throw new Error('offline');}}});
  await f.request('/api/settings',{method:'POST',authorized:true,data:{propresenter:{scriptureMessageId:'old-scripture'}}});
  const show=reference=>f.request('/api/output/scripture',{method:'POST',authorized:true,data:{reference,text:'Verse'}});
  const first=await show('Psalm 91:1');assert.equal(first.status,200);assert.match(first.json.legacyWarning,/Clear the old scripture Message/);
  const second=await show('John 3:16');assert.equal(second.status,200);assert.equal(second.json.legacyWarning,undefined);
  assert.equal(attempts,1);assert.equal((await f.request('/api/output')).json.reference,'John 3:16');
});
