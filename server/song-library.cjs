'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {readJSON, writeJSON} = require('./storage.cjs');
const {prepare, search} = require('./song-match.cjs');
const {randomUUID} = require('node:crypto');
const UUID = /^[0-9a-f]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const MAX_ITEMS = 12000;
const MAX_TEXT = 12000000;
const FRESH = 10 * 60 * 1000;
const invalid = message => Object.assign(new Error(message), {statusCode:409});

function createSongLibrary({dataDir, source, delay = 240}) {
  const file = path.join(dataDir, 'SongCue', 'library.json');
  let current, closed = false;

  function snapshot(c) {
    return {
      key:c.key, version:c.version, total:c.items.size, indexed:c.indexed,
      syncing:!!c.sync, scanning:!!c.job, paused:c.paused, error:c.error,
      lastSync:c.lastSync, failed:c.failed, revision:c.revision
    };
  }
  function live(c) { return !closed && current === c; }
  function get() {
    if (closed) throw invalid('Song search is closing.');
    const api = source();
    if (current?.key === api.key) return current;
    const c = current = {key:api.key, api, version:randomUUID(), items:new Map(), indexed:0,
      failed:0, paused:false, error:'', lastSync:0, checked:0, revision:0, size:0, dirty:false};
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 65000000) throw new Error('Too large');
      const saved = readJSON(file, null);
      if (saved?.key === c.key && Array.isArray(saved.songs)) {
        for (const s of saved.songs.slice(0, MAX_ITEMS)) {
          if (typeof s?.id !== 'string' || !UUID.test(s.id) || typeof s.title !== 'string' ||
              typeof s.library !== 'string' || c.items.has(s.id)) continue;
          const song = {id:s.id, title:s.title.slice(0,300), library:s.library.slice(0,300)};
          if (typeof s.lyrics === 'string' && c.size + s.lyrics.length <= MAX_TEXT) {
            song.lyrics = s.lyrics.slice(0,16000);
            c.indexed++; c.size += song.lyrics.length;
          }
          c.items.set(s.id, prepare(song));
        }
        c.lastSync = Number(saved.lastSync) || 0;
        c.paused = saved.paused === true;
      }
    } catch { c.error = 'The local song index could not be read. Refresh the library to rebuild it.'; }
    return c;
  }
  function save(c) {
    if (!live(c) || !c.dirty) return;
    try {
      const songs = Array.from(c.items.values(), ({id,title,library,lyrics}) => ({id,title,library,lyrics}));
      writeJSON(file, {key:c.key, lastSync:c.lastSync, paused:c.paused, songs});
      c.dirty = false;
    } catch { c.error = 'Could not save the local song index. Check the free space on this PC.'; }
  }
  function stop(c) {
    if (!c) return;
    c.job?.wake?.();
    c.job = null;
    save(c);
  }
  function invalidate() {
    stop(current);
    current = undefined;
  }
  function cache(c, item, lyrics) {
    if (!live(c) || c.items.get(item.id) !== item) return;
    const size = c.size - (item.lyrics?.length || 0) + lyrics.length;
    if (size > MAX_TEXT) throw invalid('The lyric index is full. You can still search by title.');
    if (item.lyrics === undefined) c.indexed++;
    c.size = size;
    Object.assign(item, prepare({...item, lyrics}));
    c.dirty = true;
    c.revision++;
  }

  // Keep title searches immediate. Fetch slide text one presentation at a
  // time with a gap, and stop on an offline host instead of retrying the list.
  function scan(c, refresh = false) {
    if (!live(c) || c.job || c.paused || !c.items.size) return;
    const job = c.job = {};
    c.failed = 0;
    void (async () => {
      try {
        for (const song of c.items.values()) {
          if (song.lyrics !== undefined && !refresh) continue;
          await new Promise(resolve => {
            const timer = setTimeout(resolve, delay);
            job.wake = () => { clearTimeout(timer); resolve(); };
          });
          if (!live(c) || c.job !== job) return;
          try {
            const lyrics = await c.api.presentation(song.id);
            if (!live(c) || c.job !== job) return;
            cache(c, song, lyrics);
          } catch (e) {
            if (!live(c) || c.job !== job) return;
            if (e.status === 404 || e.code === 'INVALID_RESPONSE') { c.failed++; continue; }
            c.error = e.message;
            break;
          }
          if (c.revision % 100 === 0) save(c);
        }
      } finally {
        if (c.job === job) { c.job = null; save(c); }
      }
    })().catch(() => { if (live(c)) c.error = 'Lyric indexing stopped. Refresh the library to retry.'; });
  }

  async function sync(refresh = false) {
    const c = get();
    if (c.sync) return c.sync;
    if (!refresh && Date.now() - c.checked < (c.error ? 30000 : FRESH)) return snapshot(c);
    stop(c);
    c.checked = Date.now();
    c.error = '';
    const task = async () => {
      try {
        const libs = await c.api.libraries();
        const items = new Map();
        let size = 0, indexed = 0;
        for (const library of libs) {
          if (!live(c)) throw invalid('PresenterLink changed. Refresh the song library.');
          const entries = await c.api.items(library);
          for (const entry of entries) {
            if (typeof entry?.uuid !== 'string' || !UUID.test(entry.uuid) || typeof entry.name !== 'string' || !entry.name.trim()) continue;
            const id = entry.uuid.toLowerCase();
            if (items.has(id)) continue;
            if (items.size >= MAX_ITEMS) throw invalid('This library exceeds the limit of 12,000 presentations.');
            const title = entry.name.trim().slice(0,300);
            const old = c.items.get(id);
            const lyrics = old?.title === title ? old?.lyrics : undefined;
            if (lyrics !== undefined) { size += lyrics.length; indexed++; }
            items.set(id, prepare({id, title, library:String(library.name || 'Library').slice(0,300), lyrics}));
          }
        }
        if (!live(c)) throw invalid('PresenterLink changed. Refresh the song library.');
        // Replace the previous index only after every library has responded.
        Object.assign(c, {items, size, indexed, lastSync:Date.now(), version:randomUUID(), dirty:true, failed:0});
        save(c);
        scan(c, refresh);
      } catch (e) {
        if (!live(c)) throw invalid('PresenterLink changed. Refresh the song library.');
        c.error = e.message;
      } finally { c.sync = null; }
      return snapshot(c);
    };
    c.sync = task();
    return c.sync;
  }
  function pause(value) {
    const c = get();
    if (typeof value !== 'boolean') throw new Error('Choose whether to pause lyric indexing.');
    c.paused = value;
    c.dirty = true;
    if (value) stop(c);
    else { c.error = ''; if (!c.sync) scan(c); }
    save(c);
    return snapshot(c);
  }
  function find({title, query = title ?? '', text = ''} = {}) {
    if (typeof query !== 'string' || query.length > 300 || typeof text !== 'string' || text.length > 12000) {
      throw new Error('Use a shorter title or lyric.');
    }
    const c = get();
    return {...snapshot(c), matches:search(c.items.values(), query, text)};
  }
  function selected({id, version}) {
    const c = get();
    const item = c.items.get(id);
    if (c.version !== version || !item) throw invalid('The library has changed. Search again to select a song.');
    return {c, item};
  }
  async function preview(input) {
    const {c, item} = selected(input);
    let lyrics;
    try { lyrics = await c.api.presentation(item.id); }
    catch (e) {
      if (item.lyrics === undefined || e.status === 404) throw e;
      selected(input);
      return {lyrics:item.lyrics, cached:true};
    }
    selected(input);
    try { cache(c, item, lyrics); } catch (e) { c.error = e.message; }
    return {lyrics, cached:false};
  }
  async function focus(input) {
    const {c, item} = selected(input);
    await c.api.focus(item.id);
    return {ok:true, title:item.title};
  }
  function clear() {
    invalidate();
    fs.rmSync(file, {force:true});
    return snapshot(get());
  }
  return {sync, pause, find, preview, focus, clear, invalidate, status:() => snapshot(get()),
    suspend() { if (current?.job) { current.resume = true; stop(current); } },
    resume() { if (current?.resume) { current.resume = false; scan(current); } },
    close() { invalidate(); closed = true; }};
}

module.exports = {createSongLibrary};
