'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createProPresenterLink, localTarget } = require('../server/propresenter.cjs');

const version = { name: 'Sanctuary', platform: 'win', os_version: '11', host_description: 'ProPresenter', api_version: 'v1' };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const empty = () => new Response(null, { status: 204 });
const message = names => ({ id: { uuid: 'test-message', name: 'ChurchKit', index: 0 }, message: names.map(n => `{${n}}`).join('\n'), tokens: names.map(name => ({ name, text: { text: '' } })) });
const config = { host: '127.0.0.1', port: 1025, scriptureMessageId: 'ChurchKit Scripture', electionMessageId: 'ChurchKit Election' };

test('status probes the configured local target and verifies a real version response', async () => {
  const calls = [];
  const link = createProPresenterLink({ getConfig: () => config, fetchImpl: async (url, options) => { calls.push([url, options]); return json(version); } });
  const result = await link.status();
  assert.equal(result.connected, true);
  assert.equal(result.name, 'Sanctuary');
  assert.equal(result.port, 1025);
  assert.equal(calls[0][0], 'http://127.0.0.1:1025/version');
  assert.equal(calls[0][1].redirect, 'error');
  assert.equal(calls[0][1].method, 'GET');
  const wrong = createProPresenterLink({ getConfig: () => config, fetchImpl: async () => json({ ok: true }) });
  await assert.rejects(wrong.status(), { code: 'INVALID_RESPONSE' });
});

test('target validation accepts private addresses and rejects public or URL-shaped targets', () => {
  for (const host of ['localhost', '127.0.0.1', '10.3.4.5', '172.16.0.2', '172.31.255.3', '192.168.1.40', '::1', '[::1]', 'fd12::42']) assert.ok(localTarget({ host, port: 50001 }).baseURL);
  for (const host of ['example.com', 'my-computer.local', '8.8.8.8', '172.15.1.3', '172.32.1.3', '169.254.169.254', '0.0.0.0', 'https://127.0.0.1', 'user:pass@127.0.0.1', '127.0.0.1/path', '127.0.0.1:80', '::', '2001:4860:4860::8888', '::ffff:127.0.0.1', '127.1']) assert.throws(() => localTarget({ host }), { code: 'INVALID_HOST' });
  for (const port of [0, -1, 65536, 1.2, '1e3', '80/path', '80?x=y']) assert.throws(() => localTarget({ port }), { code: 'INVALID_PORT' });
  assert.equal(localTarget().baseURL, 'http://127.0.0.1:1025');
});

test('request exposes only approved read and message operations', async () => {
  let calls = 0;
  const link = createProPresenterLink({ getConfig: () => config, fetchImpl: async () => { calls++; return empty(); } });
  for (const [method, path] of [['DELETE','/v1/message/a'], ['GET','/v1/clear/layer/messages'], ['GET','https://public.example/version'], ['GET','/version?x=1'], ['GET','/v1/message/%2e%2e'], ['GET','/v1/message/a%2Fb'], ['GET','/v1/message/%252e%252e'], ['POST','/v1/messages'], ['POST','/version'], ['GET','/v1/message/a/trigger']]) await assert.rejects(link.request({ method, path }));
  assert.equal(calls, 0);
  await link.request({ method: 'GET', path: '/v1/status/audience_screens' });
  await link.request({ method: 'GET', path: '/v1/message/ChurchKit%20Election/clear' });
  assert.equal(calls, 2);
});

test('request preserves raw response text for the legacy VerseCue client', async () => {
  const link = createProPresenterLink({ getConfig: () => config, fetchImpl: async () => new Response(' true ', { status: 200, statusText: 'OK' }) });
  assert.deepEqual(await link.request({ path: '/v1/status/audience_screens' }), { status: 200, statusText: 'OK', body: ' true ' });
});

test('Message triggers use an array of nested text tokens, including string JSON from fetch', async () => {
  const seen = [];
  const link = createProPresenterLink({ getConfig: () => config, fetchImpl: async (_, options) => { seen.push(options); return empty(); } });
  const payload = [{ name: 'Reference', text: { text: 'John 3:16' } }, { name: 'Verse', text: { text: 'For God so loved…\nsecond line' } }];
  await link.request({ method: 'POST', path: '/v1/message/a/trigger', body: JSON.stringify(payload) });
  assert.deepEqual(JSON.parse(seen[0].body), payload);
  assert.equal(seen[0].headers['Content-Type'], 'application/json');
  for (const body of [{ tokens: payload }, [{ name: 'A', text: 'x' }], [{ name: 'A', text: { text: 4 } }], [{ text: { text: 'x' } }], [{ name: 'A', text: { text: 'x' } }, { name: 'A', text: { text: 'y' } }]]) await assert.rejects(link.request({ method: 'POST', path: '/v1/message/a/trigger', body }));
  assert.equal(seen.length, 1);
});

test('listing tolerates both the official array and a messages wrapper', async () => {
  for (const data of [[message(['Title'])], { messages: [message(['Title'])] }]) {
    const link = createProPresenterLink({ getConfig: () => config, fetchImpl: async () => json(data) });
    const rows = await link.messages();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id.name, 'ChurchKit');
    assert.equal(rows[0].tokens[0].name, 'Title');
  }
});

test('scripture output checks mapped text tokens before sending', async () => {
  const seen = [];
  const link = createProPresenterLink({ getConfig: () => ({ ...config, referenceToken: 'Bible Reference', verseToken: 'Body' }), fetchImpl: async (url, options) => { seen.push([url, options]); return options.method === 'POST' ? empty() : json(message(['Bible Reference', 'Body'])); } });
  const result = await link.showScripture({ reference: 'Psalm 23:1', text: 'The LORD is my shepherd.' });
  assert.equal(result.ok, true);
  assert.equal(seen.length, 2);
  assert.equal(seen[0][0], 'http://127.0.0.1:1025/v1/message/ChurchKit%20Scripture');
  assert.deepEqual(JSON.parse(seen[1][1].body), [{ name: 'Bible Reference', text: { text: 'Psalm 23:1' } }, { name: 'Body', text: { text: 'The LORD is my shepherd.' } }]);
});

test('election output checks its own Message and uses the Results token', async () => {
  const seen = [];
  const link = createProPresenterLink({ getConfig: () => config, fetchImpl: async (url, options) => { seen.push([url, options]); return options.method === 'POST' ? empty() : json({ message: message(['Title', 'Results']) }); } });
  const result = await link.showElection({ title: 'AGM election', results: 'Candidate A — 27 votes\nCandidate B — 19 votes' });
  assert.equal(result.kind, 'election');
  assert.equal(seen[1][0], 'http://127.0.0.1:1025/v1/message/ChurchKit%20Election/trigger');
  assert.equal(JSON.parse(seen[1][1].body)[1].text.text, 'Candidate A — 27 votes\nCandidate B — 19 votes');
});

test('missing mappings and missing or non-text tokens never trigger output', async () => {
  let posts = 0;
  const fetchImpl = async (_, options) => { if (options.method === 'POST') posts++; return json(message(['Different'])); };
  const link = createProPresenterLink({ getConfig: () => config, fetchImpl });
  await assert.rejects(link.showElection({ title: 'Title', results: 'Results' }), { code: 'TOKEN_NOT_FOUND' });
  const noMapping = createProPresenterLink({ getConfig: () => ({}), fetchImpl });
  await assert.rejects(noMapping.showElection({ title: 'Title', results: 'Results' }), { code: 'INVALID_MESSAGE_ID' });
  assert.equal(posts, 0);
});

test('clear targets only the chosen ChurchKit Message', async () => {
  const seen = [];
  const link = createProPresenterLink({ getConfig: () => config, fetchImpl: async url => { seen.push(url); return empty(); } });
  assert.equal((await link.clear('election')).ok, true);
  assert.equal(seen[0], 'http://127.0.0.1:1025/v1/message/ChurchKit%20Election/clear');
  await assert.rejects(link.clear('all'), { code: 'INVALID_KIND' });
  assert.equal(seen.length, 1);
});

test('non-success upstream responses are surfaced with the original response', async () => {
  const link = createProPresenterLink({ getConfig: () => config, fetchImpl: async () => new Response('not found', { status: 404, statusText: 'Not Found' }) });
  await assert.rejects(link.request({ path: '/v1/message/a/clear' }), error => error.code === 'HTTP_ERROR' && error.status === 404 && error.response.body === 'not found' && error.possiblyApplied === false);
  const failed = createProPresenterLink({ getConfig: () => config, fetchImpl: async () => new Response('server error', { status: 500 }) });
  await assert.rejects(failed.request({ path: '/v1/message/a/clear' }), error => error.code === 'HTTP_ERROR' && error.possiblyApplied === true);
});

test('offline and timeout outcomes are never reported as successful; uncertain writes are marked', async () => {
  const offline = createProPresenterLink({ getConfig: () => config, fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(offline.status(), error => error.code === 'CONNECTION_FAILED' && error.possiblyApplied === false);
  await assert.rejects(offline.clear('scripture'), error => error.code === 'CONNECTION_FAILED' && error.possiblyApplied === true);
  const timeout = createProPresenterLink({ getConfig: () => ({ ...config, timeoutMs: 250 }), fetchImpl: async () => new Promise(() => {}) });
  await assert.rejects(timeout.clear('election'), error => error.code === 'TIMEOUT' && error.possiblyApplied === true);
});

test('configuration is revalidated for every request', async () => {
  let settings = { ...config };
  let calls = 0;
  const link = createProPresenterLink({ getConfig: () => settings, fetchImpl: async () => { calls++; return json(version); } });
  await link.status();
  settings = { host: 'public.example', port: 1025 };
  await assert.rejects(link.status(), { code: 'INVALID_HOST' });
  assert.equal(calls, 1);
});
