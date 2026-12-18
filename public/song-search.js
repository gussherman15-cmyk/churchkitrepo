'use strict';
(() => {
  const el = id => document.getElementById('find-' + id);
  const dialog = el('dialog'), input = el('input'), resultBox = el('results');
  const request = (...args) => window.ChurchKitBridge.request(...args);
  const library = (route = '', data) => request('/api/song-library' + route, data);
  const notify = (message, error = false) => window.ChurchKitBridge.notify(message, error);
  const descriptions = new Map(), problems = new Map(), queued = new Set(), jobs = [];
  let songs = [], state, selection, photoText = '', automatic = false;
  let reading = false, generation = 0, searchId = 0, readId = 0, indexRun = 0;
  let pendingSync, pollTimer, filterTimer, matching = false, changed = false;
  let focusedPreview = false, preparing = false;
  const active = () => document.getElementById('view-songs').classList.contains('active');
  function make(type, text, cls) {
    const n = document.createElement(type);
    n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }
  try { if (localStorage.getItem('song-photo-language') === 'ron') el('language').value = 'ron'; } catch {}
  el('language').onchange = () => { try { localStorage.setItem('song-photo-language', el('language').value); } catch {} };

  function hint(row) {
    if (queued.has(row.id)) return 'Reading photo…';
    if (problems.has(row.id)) return 'Photo needs review';
    const match = descriptions.get(row.id)?.match;
    if (match) return 'Possible match · ' + match.title + ' · ' + match.library;
    if (row.reading) return row.reading.sample ? 'Photo text · ' + row.reading.sample.split('\n')[0] : 'No text found · Try another language';
    return '';
  }
  function hints() {
    const items = new Map(songs.map(row => [row.id, row]));
    for (const node of document.querySelectorAll('#song-list .match-hint')) {
      const row = items.get(node.dataset.entry);
      node.textContent = row ? hint(row) : '';
      node.hidden = !node.textContent;
    }
  }
  // Yield between lookups to keep incoming alerts and operator input responsive.
  async function suggest() {
    changed = true;
    if (matching) return;
    matching = true;
    try {
      while (changed) {
        changed = false;
        if (!state?.total) break;
        const run = generation, version = state.version;
        for (const row of songs) {
          if (run !== generation || changed || version !== state?.version) break;
          if (row.done || queued.has(row.id) || !(row.title || row.reading?.sample)) continue;
          const stamp = version + ':' + (state.scanning ? 'busy' : state.indexed) + ':' + (row.reading?.sample || '');
          if (descriptions.get(row.id)?.stamp === stamp) continue;
          try {
            const result = await library('/search', {id:row.id});
            if (result.version !== state?.version || run !== generation) break;
            descriptions.set(row.id, {stamp, match:result.matches[0]});
            hints();
          } catch { /* A submission may have been removed while matching. */ }
        }
      }
    } finally { matching = false; }
  }
  function status(next) {
    const old = state;
    state = next;
    const detail = next.total + (next.total === 1 ? ' title' : ' titles') + ' · ' +
      next.indexed + ' with slide text indexed';
    el('state').textContent = next.error ? next.error + (next.total ? ' Saved index · ' + detail : ' Check PresenterLink and refresh.') :
      next.syncing ? 'Loading ProPresenter libraries…' :
      !next.lastSync ? 'Choose Refresh library to load songs.' :
      !next.total ? 'No presentations found in ProPresenter.' :
      detail + (next.paused ? ' · Paused' : next.scanning ? ' · Indexing lyrics…' : '') +
      (next.failed ? ' · ' + next.failed + ' unavailable' : '');
    el('state').classList.toggle('find-warning', !!next.error);
    el('pause').disabled = !next.total || !!next.syncing;
    el('pause').textContent = next.paused ? 'Resume indexing' : 'Pause indexing';
    el('clear').disabled = !next.total || !!next.syncing;
    if (old?.version !== next.version) { descriptions.clear(); hints(); }
    if (old?.version !== next.version || (old.scanning && !next.scanning)) void suggest();
    if (dialog.open && (!focusedPreview || old?.version !== next.version) &&
        (old?.version !== next.version || old?.indexed !== next.indexed || old?.error !== next.error)) void lookup();
    clearTimeout(pollTimer);
    if ((next.scanning || next.syncing) && active()) pollTimer = setTimeout(poll, 1800);
  }
  async function poll() {
    const run = generation;
    try {
      const current = await library();
      if (run === generation) status(current);
    } catch (e) { el('state').textContent = e.message; }
  }
  function connect(refresh = false) {
    if (pendingSync) return pendingSync;
    const run = generation;
    el('refresh').disabled = true;
    el('state').textContent = 'Loading ProPresenter libraries…';
    pendingSync = library('/sync', {refresh}).then(next => {
      if (run === generation) status(next);
    }).catch(e => {
      if (run === generation) { el('state').textContent = e.message; if (dialog.open) el('info').textContent = e.message; }
    }).finally(() => {
      if (run === generation) { pendingSync = null; el('refresh').disabled = false; }
    });
    return pendingSync;
  }
  el('refresh').onclick = () => connect(true);
  el('pause').onclick = async () => {
    el('pause').disabled = true;
    try { status(await library('/pause', {paused:!state.paused})); }
    catch (e) { el('pause').disabled = false; notify(e.message,true); }
  };
  el('clear').onclick = () => el('clear-dialog').showModal();
  el('keep').onclick = () => el('clear-dialog').close();
  el('confirm').onclick = async () => {
    el('clear-dialog').close();
    try { generation++; pendingSync = null; status(await library('/clear', {})); }
    catch (e) { notify(e.message,true); }
  };

  function recognise(id, language) {
    return new Promise((resolve, reject) => {
      const worker = new Worker('/song-reader.mjs', {type:'module'});
      const timer = setTimeout(() => finish({error:'Photo reading timed out. Try a clearer photo.'}), 45000);
      function finish({error, text}) {
        clearTimeout(timer);
        worker.terminate();
        if (error) reject(new Error(error));
        else resolve(text);
      }
      worker.onmessage = event => finish(event.data);
      worker.onerror = () => finish({error:'Photo reader unavailable. Try again or type the song title.'});
      worker.postMessage({id, language});
    });
  }
  function readingState() {
    if (!selection?.hasPhoto || !dialog.open) return;
    const busy = queued.has(selection.id);
    el('progress').textContent = busy ? 'Reading on this PC…' : problems.get(selection.id) ||
      (photoText ? 'Check the wording before using it.' : 'No text found. Try another language or type a title.');
    el('read').disabled = busy;
    el('copy').disabled = !photoText || busy;
    el('text').hidden = !photoText;
    el('text').textContent = photoText;
  }
  async function showText() {
    const run = ++readId;
    if (!selection?.hasPhoto) return;
    try {
      const extracted = await request('/api/songs/' + selection.id + '/lyrics');
      if (!dialog.open || run !== readId) return;
      photoText = extracted.text;
      el('retry-language').value = extracted.language || el('language').value;
      readingState();
    } catch (e) { if (run === readId) el('progress').textContent = e.message; }
  }
  async function readQueue() {
    if (reading) return;
    reading = true;
    try {
      while (jobs.length) {
        const {id, language} = jobs.shift();
        try {
          const text = await recognise(id, language);
          await request('/api/songs/recognition', {id, language, text});
          const row = songs.find(r => r.id === id);
          if (row) row.reading = {language, sample:text.slice(0,150)};
          descriptions.delete(id);
        } catch (e) { problems.set(id, e.message); }
        finally { queued.delete(id); }
        hints();
        if (dialog.open && selection?.id === id) {
          await showText();
          if (automatic && !focusedPreview) void lookup();
        }
        void suggest();
      }
    } finally { reading = false; }
  }
  function queue(row, language) {
    if (!row?.hasPhoto || queued.has(row.id)) return;
    problems.delete(row.id);
    queued.add(row.id);
    jobs.push({id:row.id, language});
    readingState();
    void readQueue();
  }
  el('read').onclick = () => { queue(selection, el('retry-language').value); hints(); };
  el('copy').onclick = async () => {
    try { await navigator.clipboard.writeText(photoText); el('progress').textContent = 'Copied photo text.'; }
    catch { window.getSelection().selectAllChildren(el('text')); el('progress').textContent = 'Press Ctrl+C to copy the text.'; }
  };

  function card(item, version) {
    const box = make('article','','find-result');
    const text = make('div','');
    text.append(make('strong',item.title), make('span',item.library + ' · ' + item.reason));
    if (item.excerpt) text.append(make('p', item.excerpt, 'find-excerpt'));
    const preview = make('button','Preview','button small');
    const prepare = make('button','Prepare in ProPresenter','button small primary');
    const controls = make('div','','find-buttons');
    controls.append(preview,prepare);
    const lyrics = make('pre','');
    lyrics.hidden = true;
    const details = {id:item.id, version};
    preview.onclick = async () => {
      focusedPreview = true;
      if (!lyrics.hidden) { lyrics.hidden = true; preview.textContent = 'Preview'; return; }
      preview.disabled = true;
      try {
        const result = await library('/preview',details);
        lyrics.textContent = (result.cached ? 'Saved preview · ProPresenter unavailable\n\n' : '') +
          (result.lyrics || 'This presentation has no enabled text slides.');
      } catch (e) { lyrics.textContent = e.message + ' Refresh the library and try again.'; }
      finally { lyrics.hidden = false; preview.disabled = false; preview.textContent = 'Hide preview'; }
    };
    prepare.onclick = async () => {
      if (preparing) return;
      const run = searchId;
      preparing = true;
      prepare.disabled = true;
      focusedPreview = true;
      el('action').textContent = 'Selecting ' + item.title + '…';
      try {
        const result = await library('/prepare', details);
        if (run === searchId) el('action').textContent = 'Selected in ProPresenter · ' + result.title;
        else notify('Selected in ProPresenter · ' + result.title);
      } catch (e) {
        const message = e.message + (e.possiblyApplied ? ' Check ProPresenter before retrying.' : '');
        if (run === searchId) el('action').textContent = message;
        else notify(message, true);
      } finally { preparing = false; prepare.disabled = false; }
    };
    box.append(text,controls,lyrics);
    return box;
  }
  async function lookup() {
    if (!dialog.open) return;
    const run = ++searchId;
    focusedPreview = false;
    const query = input.value.trim();
    el('action').textContent = '';
    el('reset').hidden = !selection || automatic;
    resultBox.replaceChildren();
    if (!automatic && !query) {
      el('info').textContent = 'Search across your ProPresenter libraries.';
      return;
    }
    el('info').textContent = 'Searching…';
    try {
      const result = await library('/search',automatic ? {id:selection.id} : {query});
      if (run !== searchId || !dialog.open) return;
      const n = result.matches.length;
      let message = n ? (n === 20 ? 'Top 20 results' : n + (n === 1 ? ' result' : ' results')) :
        automatic && queued.has(selection.id) ? 'Reading photo…' :
        result.syncing ? 'Loading the library…' :
        !result.total ? 'No titles loaded. Check PresenterLink and refresh the library.' :
        result.scanning ? 'No match yet. Indexing lyrics…' : 'No match. Try a title or a different lyric.';
      if (result.error) message = result.total ? message + ' · Using saved index' : result.error;
      el('info').textContent = message;
      resultBox.append(...result.matches.map(item => card(item, result.version)));
    } catch (e) { if (run === searchId) el('info').textContent = e.message; }
  }
  function open(row, enlarge) {
    selection = row;
    automatic = !!row;
    photoText = '';
    focusedPreview = false;
    el('title').textContent = row ? 'Find song' : 'Search songs';
    el('context').textContent = row ? row.group + ' · ' + (row.title || 'Photo submission') : 'ProPresenter library';
    el('source').hidden = !row?.hasPhoto;
    el('image').removeAttribute('src');
    if (row?.hasPhoto) {
      el('image').src = '/api/songs/' + row.id + '/photo';
      el('enlarge').onclick = () => enlarge(row);
    }
    input.value = row?.title || '';
    dialog.showModal();
    input.focus();
    input.select();
    readingState();
    void showText();
    void lookup();
    void connect();
  }
  el('open').onclick = () => open(null);
  el('close').onclick = () => dialog.close();
  dialog.onclose = () => {
    readId++; searchId++;
    clearTimeout(filterTimer);
    selection = null;
    photoText = '';
    el('image').removeAttribute('src');
    el('text').textContent = '';
    resultBox.replaceChildren();
  };
  input.oninput = () => {
    automatic = false;
    searchId++;
    resultBox.replaceChildren();
    clearTimeout(filterTimer);
    filterTimer = setTimeout(lookup, 180);
  };
  el('reset').onclick = () => {
    clearTimeout(filterTimer);
    automatic = true;
    input.value = selection.title;
    void lookup();
  };

  function rows(list) {
    songs = list;
    const ids = new Set(list.map(r => r.id));
    if (selection && !ids.has(selection.id) && dialog.open) dialog.close();
    for (const map of [descriptions,problems]) for (const id of map.keys()) if (!ids.has(id)) map.delete(id);
    for (const row of list) {
      if (!row.done && row.hasPhoto && !row.reading && !problems.has(row.id)) queue(row,el('language').value);
    }
    hints();
    void suggest();
  }
  async function arrived(id) {
    try {
      const data = await request('/api/songs');
      if (active()) return;
      const row = data.songs.find(item => item.id === id);
      if (!row) return;
      songs = data.songs;
      if (!row.reading) queue(row,el('language').value);
      await connect();
      void suggest();
    } catch { /* Opening the inbox will retry any unprocessed photos. */ }
  }
  function settingsChanged() {
    generation++;
    pendingSync = null;
    clearTimeout(pollTimer);
    descriptions.clear();
    state = null;
    hints();
    if (dialog.open) dialog.close();
    if (active()) void connect();
  }
  window.SongSearch = {connect, rows, open, arrived, settingsChanged};
})();
