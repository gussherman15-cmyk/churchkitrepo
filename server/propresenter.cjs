'use strict';

// Contract checked against https://openapi.propresenter.com/swagger.json.
// ProPresenter's HTTP API is enabled in Settings > Network. The actual port
// must match that screen; ChurchKit's initial preference is 1025.
const { isIP } = require('node:net');

const MAX_RESPONSE = 2 * 1024 * 1024;
const MAX_TOKEN_TEXT = 64000;
const READ_PATHS = new Set(['/version', '/v1/messages', '/v1/status/audience_screens']);

class ProPresenterError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'ProPresenterError';
    this.code = code;
    this.possiblyApplied = false;
    Object.assign(this, details);
  }
}

function localTarget(config = {}) {
  let host = config.host == null ? '127.0.0.1' : String(config.host).trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  const kind = isIP(host);
  let allowed = host.toLowerCase() === 'localhost';
  if (kind === 4) {
    const octets = host.split('.').map(Number);
    allowed = octets[0] === 127 || octets[0] === 10 ||
      (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168);
  } else if (kind === 6) {
    const normalized = new URL(`http://[${host}]/`).hostname.slice(1, -1);
    allowed = normalized === '::1' || /^(fc|fd)[0-9a-f]{2}:/i.test(normalized);
    host = normalized;
  }
  if (!allowed) {
    throw new ProPresenterError('Enter localhost or a private local-network IP address for ProPresenter (for example 127.0.0.1 or 192.168.1.20).', 'INVALID_HOST');
  }
  const rawPort = config.port == null || config.port === '' ? '1025' : String(config.port);
  if (!/^\d{1,5}$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535) {
    throw new ProPresenterError('ProPresenter port must be a whole number from 1 to 65535.', 'INVALID_PORT');
  }
  const port = Number(rawPort);
  const authority = kind === 6 ? `[${host}]` : host.toLowerCase();
  const baseURL = `http://${authority}:${port}`;
  return { host, port, baseURL };
}

function messageId(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\x00-\x1f\x7f/\\?#]/.test(value)) {
    throw new ProPresenterError('Choose a ProPresenter Message in PresenterLink first.', 'INVALID_MESSAGE_ID');
  }
  return value.trim();
}

function tokenName(value, fallback) {
  const name = value == null || value === '' ? fallback : value;
  if (typeof name !== 'string' || !name.trim() || name.length > 128 || /[\x00-\x1f\x7f{}]/.test(name)) {
    throw new ProPresenterError('Message token names must be plain text without braces or line breaks.', 'INVALID_TOKEN_NAME');
  }
  return name.trim();
}

function tokenText(value, label) {
  if (typeof value !== 'string' || value.length > MAX_TOKEN_TEXT || value.includes('\u0000')) {
    throw new ProPresenterError(`${label} must be text of at most ${MAX_TOKEN_TEXT.toLocaleString('en-US')} characters.`, 'INVALID_TOKEN_TEXT');
  }
  return value;
}

function validateTriggerBody(value) {
  if (value === undefined) return undefined;
  let parsed = value;
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value); } catch {
      throw new ProPresenterError('The Message trigger body must be valid JSON.', 'INVALID_BODY');
    }
  }
  if (!Array.isArray(parsed) || parsed.length > 32) {
    throw new ProPresenterError('The Message trigger body must be an array of text tokens.', 'INVALID_BODY');
  }
  const seen = new Set();
  return parsed.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ProPresenterError('Each Message token must have a name and a text value.', 'INVALID_BODY');
    }
    const name = tokenName(item.name);
    if (seen.has(name)) throw new ProPresenterError(`Duplicate Message token: ${name}.`, 'INVALID_BODY');
    seen.add(name);
    if (!item.text || typeof item.text !== 'object' || Array.isArray(item.text)) {
      throw new ProPresenterError(`Message token ${name} must contain a text object.`, 'INVALID_BODY');
    }
    return { name, text: { text: tokenText(item.text.text, `Token ${name}`) } };
  });
}

function validatedRoute(method, path) {
  const verb = typeof method === 'string' ? method.toUpperCase() : 'GET';
  if (typeof path !== 'string' || path.length > 1200 || /[?#\\\x00-\x20\x7f]/.test(path)) {
    throw new ProPresenterError('That ProPresenter API route is not permitted.', 'INVALID_ROUTE');
  }
  if (verb === 'GET' && READ_PATHS.has(path)) return { method: verb, path, mutating: false };
  const match = /^\/v1\/message\/([^/]+)(?:\/(clear|trigger))?$/.exec(path);
  if (!match) throw new ProPresenterError('That ProPresenter API route is not permitted.', 'INVALID_ROUTE');
  let decoded;
  try { decoded = decodeURIComponent(match[1]); } catch {
    throw new ProPresenterError('The Message identifier is not correctly encoded.', 'INVALID_ROUTE');
  }
  const id = messageId(decoded);
  // Canonical encoding also prevents encoded separators and double decoding.
  if (id === '.' || id === '..' || /%[0-9a-f]{2}/i.test(id)) {
    throw new ProPresenterError('That Message identifier is not permitted.', 'INVALID_ROUTE');
  }
  const action = match[2];
  if (!((verb === 'GET' && (!action || action === 'clear')) || (verb === 'POST' && action === 'trigger'))) {
    throw new ProPresenterError('That ProPresenter API method is not permitted.', 'INVALID_ROUTE');
  }
  return { method: verb, path: `/v1/message/${encodeURIComponent(id)}${action ? `/${action}` : ''}`, mutating: Boolean(action) };
}

function jsonResponse(response, purpose) {
  try {
    return JSON.parse(response.body);
  } catch {
    throw new ProPresenterError(`ProPresenter returned an invalid JSON response while ${purpose}. Check the host and API port.`, 'INVALID_RESPONSE', { status: response.status });
  }
}

function normalizeMessage(value) {
  let object = value;
  if (object && typeof object === 'object' && !Array.isArray(object) && object.message && typeof object.message === 'object') object = object.message;
  if (object && typeof object === 'object' && !Array.isArray(object) && object.data && typeof object.data === 'object') object = object.data;
  if (!object || typeof object !== 'object' || Array.isArray(object)) {
    throw new ProPresenterError('ProPresenter returned an invalid Message.', 'INVALID_RESPONSE');
  }
  const id = typeof object.id === 'object' && object.id ? object.id : { uuid: object.uuid || '', name: object.name || '', index: object.index };
  return { ...object, id, tokens: Array.isArray(object.tokens) ? object.tokens : [] };
}

// These requests are constructed by SongCue, never by the general-purpose
// Message bridge. In particular, the focus operation has no trigger variant.
const SONG_UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function presentationId(value) {
  if (typeof value !== 'string' || !SONG_UUID.test(value)) {
    throw new ProPresenterError('Choose a valid ProPresenter presentation.', 'INVALID_PRESENTATION');
  }
  return value.toLowerCase();
}

function createProPresenterLink({ getConfig, fetchImpl = globalThis.fetch } = {}) {
  if (typeof getConfig !== 'function' || typeof fetchImpl !== 'function') {
    throw new TypeError('createProPresenterLink requires getConfig and a fetch implementation.');
  }

  async function perform(config, input = {}) {
    const route = validatedRoute(input.method, input.path);
    return send(config, route, input);
  }

  async function send(config, route, input = {}) {
    const target = localTarget(config);
    let body;
    if (route.method === 'POST') body = validateTriggerBody(input.body);
    else if (input.body !== undefined) throw new ProPresenterError('GET requests cannot contain a body.', 'INVALID_BODY');
    const requestedTimeout = Number(config.timeoutMs);
    const timeoutMs = Number.isFinite(requestedTimeout) ? Math.max(250, Math.min(30000, requestedTimeout)) : 5000;
    const controller = new AbortController();
    let timedOut = false;
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error('Request timed out'));
      }, timeoutMs);
    });
    const work = async () => {
      const response = await fetchImpl(`${target.baseURL}${route.path}`, {
        method: route.method,
        headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
        redirect: 'error'
      });
      const contentLength = Number(response.headers?.get?.('content-length') || 0);
      if (contentLength > MAX_RESPONSE) throw new ProPresenterError('ProPresenter returned an unexpectedly large response.', 'INVALID_RESPONSE');
      const text = await response.text();
      if (text.length > MAX_RESPONSE) throw new ProPresenterError('ProPresenter returned an unexpectedly large response.', 'INVALID_RESPONSE');
      const result = { status: response.status, statusText: response.statusText || '', body: text };
      if (response.status < 200 || response.status >= 300) {
        throw new ProPresenterError(`ProPresenter returned HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}.`, 'HTTP_ERROR', {
          status: response.status,
          response: result,
          possiblyApplied: route.mutating && response.status >= 500
        });
      }
      return result;
    };
    try {
      return await Promise.race([work(), timeout]);
    } catch (error) {
      if (error instanceof ProPresenterError) {
        if (route.mutating && error.code === 'INVALID_RESPONSE') error.possiblyApplied = true;
        throw error;
      }
      const timeoutError = timedOut || error?.name === 'AbortError' || error?.name === 'TimeoutError';
      throw new ProPresenterError(
        timeoutError ? `ProPresenter did not respond within ${timeoutMs / 1000} seconds.` : `Cannot reach ProPresenter at ${target.host}:${target.port}. Check that ProPresenter is running and Network is enabled.`,
        timeoutError ? 'TIMEOUT' : 'CONNECTION_FAILED',
        { possiblyApplied: route.mutating }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async function request(input) {
    const config = await getConfig();
    return perform(config || {}, input);
  }

  async function status() {
    const config = await getConfig() || {};
    const target = localTarget(config);
    const info = jsonResponse(await perform(config, { method: 'GET', path: '/version' }), 'checking the connection');
    if (!info || typeof info !== 'object' || Array.isArray(info) || typeof info.api_version !== 'string' || typeof info.host_description !== 'string') {
      throw new ProPresenterError('The selected host did not return ProPresenter version information. Check the API port in ProPresenter Settings > Network.', 'INVALID_RESPONSE');
    }
    return {
      connected: true,
      host: target.host,
      port: target.port,
      name: typeof info.name === 'string' ? info.name : 'ProPresenter',
      platform: info.platform || 'unknown',
      osVersion: info.os_version || '',
      version: info.host_description,
      apiVersion: info.api_version,
      checkedAt: new Date().toISOString()
    };
  }

  async function messages() {
    const data = jsonResponse(await request({ method: 'GET', path: '/v1/messages' }), 'listing Messages');
    const list = Array.isArray(data) ? data : (data?.messages || data?.items || data?.data);
    if (!Array.isArray(list)) throw new ProPresenterError('ProPresenter did not return a list of Messages.', 'INVALID_RESPONSE');
    return list.map(normalizeMessage);
  }

  // Capture one validated destination for an entire sync. A change of
  // PresenterLink settings must never mix items from two different computers.
  function songSource(config) {
    const {host, port, baseURL} = localTarget(config);
    const read = async (path, action) => jsonResponse(await send({host, port}, {
      method: 'GET', path, mutating: false
    }), action);
    function list(value) {
      if (!Array.isArray(value)) throw new ProPresenterError('ProPresenter returned an invalid library.', 'INVALID_RESPONSE');
      return value.map(item => item?.id || item);
    }
    return {
      key: baseURL,
      async libraries() {
        const data = await read('/v1/libraries', 'listing libraries');
        return list(data?.libraries || data);
      },
      async items(library) {
        // Names are the stable identifier in the current API. For names that
        // cannot be safely represented as a single segment, use the list index.
        let key = library?.name;
        if (typeof key !== 'string' || !key.trim() || key.length > 300 ||
            /[\/\\%?#\x00-\x1f\x7f]/.test(key) || key === '.' || key === '..') {
          if (!Number.isSafeInteger(library?.index) || library.index < 0) {
            throw new ProPresenterError('ProPresenter returned an invalid library identifier.', 'INVALID_RESPONSE');
          }
          key = String(library.index);
        }
        const data = await read('/v1/library/' + encodeURIComponent(key), 'listing songs');
        if (data?.updateType && data.updateType !== 'all') {
          throw new ProPresenterError('ProPresenter returned an incomplete library.', 'INVALID_RESPONSE');
        }
        return list(data?.items || data);
      },
      async presentation(value) {
        const id = presentationId(value);
        const result = await read('/v1/presentation/' + id, 'reading slide text');
        const data = result?.presentation || result;
        if (!Array.isArray(data?.groups) || (data.id?.uuid && presentationId(data.id.uuid) !== id)) {
          throw new ProPresenterError('ProPresenter returned an unexpected presentation.', 'INVALID_RESPONSE');
        }
        // Only operator-visible lyrics are indexed. Exclude notes, file paths
        // and disabled slides, and bound the size of a single preview.
        let lyrics = '';
        for (const group of data.groups) {
          if (!Array.isArray(group?.slides)) continue;
          for (const slide of group.slides) {
            if (slide?.enabled === false || typeof slide?.text !== 'string') continue;
            const line = slide.text.trim();
            if (line) lyrics += (lyrics ? '\n\n' : '') + line;
            if (lyrics.length >= 16000) return lyrics.slice(0, 16000);
          }
        }
        return lyrics;
      },
      async focus(value) {
        const id = presentationId(value);
        await send({host, port}, {method: 'GET', path: '/v1/presentation/' + id + '/focus', mutating: true});
      }
    };
  }

  async function show(kind, values) {
    const config = await getConfig() || {};
    const scripture = kind === 'scripture';
    const id = messageId(scripture ? config.scriptureMessageId : config.electionMessageId);
    const names = scripture
      ? [tokenName(config.referenceToken, 'Reference'), tokenName(config.verseToken, 'Verse')]
      : [tokenName(config.titleToken, 'Title'), tokenName(config.resultsToken, 'Results')];
    if (names[0] === names[1]) throw new ProPresenterError('Choose two different token names for this Message.', 'INVALID_TOKEN_NAME');
    const payload = names.map((name, i) => ({ name, text: { text: tokenText(values[i], name) } }));
    const selected = normalizeMessage(jsonResponse(await perform(config, { method: 'GET', path: `/v1/message/${encodeURIComponent(id)}` }), 'checking Message tokens'));
    for (const name of names) {
      const token = selected.tokens.find(item => item && item.name === name);
      if (!token || !token.text || typeof token.text !== 'object') {
        throw new ProPresenterError(`The selected ProPresenter Message needs a text token named "${name}". Edit the Message in ProPresenter or correct its token mapping in PresenterLink.`, 'TOKEN_NOT_FOUND');
      }
    }
    const response = await perform(config, { method: 'POST', path: `/v1/message/${encodeURIComponent(id)}/trigger`, body: payload });
    return { ok: true, kind, messageId: id, status: response.status };
  }

  async function clear(kind) {
    if (kind !== 'scripture' && kind !== 'election') throw new ProPresenterError('Choose scripture or election output to clear.', 'INVALID_KIND');
    const config = await getConfig() || {};
    const id = messageId(kind === 'scripture' ? config.scriptureMessageId : config.electionMessageId);
    const response = await perform(config, { method: 'GET', path: `/v1/message/${encodeURIComponent(id)}/clear` });
    return { ok: true, kind, messageId: id, status: response.status };
  }

  return {
    request,
    songSource,
    status,
    messages,
    showScripture: ({ reference, text } = {}) => show('scripture', [reference, text]),
    showElection: ({ title, results } = {}) => show('election', [title, results]),
    clear
  };
}

module.exports = { createProPresenterLink, ProPresenterError, localTarget };
