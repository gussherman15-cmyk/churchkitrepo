'use strict';
(() => {
  const el = id => document.getElementById('song-' + id);
  const panel = document.getElementById('view-songs');
  const viewer = el('viewer'), image = el('image'), confirm = el('confirm');
  const network = el('network'), link = el('link'), qr = el('qr');
  const replace = el('replace'), replaceNetwork = el('replace-network');
  let networks = [], savedAddress = '', replacingUrl = '';
  const notify = (text, error = false) => window.ChurchKitBridge.notify(text, error);
  const request = (route = '', body) => window.ChurchKitBridge.request('/api/songs' + route, body);
  const date = new Intl.DateTimeFormat('en-AU', {day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit'});
  let rows = [], done = false, busy = false, version = 0, latest = null, toDelete = null;

  function error(text = '') {
    el('error').textContent = text;
    el('error').hidden = !text;
  }
  function dismiss() {
    latest = null;
    el('alert').hidden = true;
  }
  function showCount({pending, active}) {
    el('count').textContent = pending;
    el('count').hidden = !pending;
    el('card-state').textContent = pending ? pending + ' pending' : active ? 'Accepting songs' : 'Open song inbox';
    if (!pending) dismiss();
  }

  function update(state) {
    if (state.error) { notify(state.error, true); return; }
    showCount(state);
    if (state.received) {
      latest = state.received;
      el('alert-title').textContent = 'New song received' + (state.pending > 1 ? ' · ' + state.pending + ' pending' : '');
      const detail = latest.group + ' — ' + (latest.title || 'Photo submitted');
      el('alert-detail').textContent = detail;
      el('alert-detail').title = detail;
      el('alert').hidden = false;
    }
    if (panel.classList.contains('active')) void refresh();
    else if (state.received) window.SongSearch.arrived(state.received.id);
  }
  function review() {
    done = false;
    document.querySelector('.nav-item[data-view="songs"]').click();
  }
  el('review').onclick = review;
  el('dismiss').onclick = dismiss;
  window.churchkitDesktop?.onOpenSongs?.(review);

  function element(type, cls, value) {
    const item = document.createElement(type);
    if (cls) item.className = cls;
    if (value !== undefined) item.textContent = value;
    return item;
  }
  function button(label, style, onClick) {
    const item = element('button', style, label);
    item.onclick = onClick;
    return item;
  }
  function rowFor(row) {
    const article = element('article');
    const icon = element('span', 'song-row-icon' + (row.hasPhoto ? ' attached' : ''));
    icon.innerHTML = row.hasPhoto ? '<svg aria-hidden="true"><use href="#i-photo"/></svg>' : '<svg aria-hidden="true"><use href="#i-song"/></svg>';
    const info = element('div', 'song-info');
    const when = element('time', '', date.format(new Date(row.createdAt)));
    when.dateTime = row.createdAt;
    info.append(element('span', 'song-group', row.group), element('h3', '', row.title || 'Photo submitted'), when);
    const actions = element('div', 'song-actions');
    const hint = element('span', 'match-hint');
    hint.dataset.entry = row.id;
    info.append(hint);
    actions.append(button('Find song', 'button small', () => window.SongSearch.open(row, viewPhoto)));
    if (row.hasPhoto) actions.append(button('View photo', 'button small', () => viewPhoto(row)));
    actions.append(
      button(row.done ? 'Reopen' : 'Mark done', 'button small', () => change('/mark', {id: row.id, done: !row.done})),
      button('Delete', 'text-button song-remove', () => {
        toDelete = row.id;
        el('delete-name').textContent = row.group + ' — ' + (row.title || 'Photo submitted');
        confirm.showModal();
      })
    );
    article.append(icon, info, actions);
    return article;
  }

  function filter(showDone) {
    done = showDone;
    el('done').setAttribute('aria-pressed', String(done));
    el('pending').setAttribute('aria-pressed', String(!done));
    const visible = rows.filter(r => r.done === done);
    el('list').replaceChildren(...visible.map(rowFor));
    window.SongSearch.rows(rows);
    el('empty').hidden = !!visible.length;
    el('empty').querySelector('strong').textContent = done ? 'No completed songs' : rows.length ? 'All caught up' : 'No songs yet';
    el('empty').querySelector('p').textContent = done ? 'Mark a song done to move it here.' : 'New songs appear here as soon as they arrive.';
  }
  el('pending').onclick = () => filter(false);
  el('done').onclick = () => filter(true);
  el('cancel').onclick = () => confirm.close();
  el('delete').onclick = () => { confirm.close(); void change('/delete', {id: toDelete}); };

  function render(state) {
    showCount(state);
    rows = state.songs;
    if (latest && !rows.some(r => !r.done && r.id === latest.id)) dismiss();
    error(state.error);
    el('status').classList.toggle('connected', state.active);
    el('status').querySelector('span').textContent = state.active ? 'Accepting songs' :
      state.url && !state.online ? 'Link offline' : 'Form closed';
    savedAddress = state.address;
    networks = state.networks;
    el('live').hidden = !state.url;
    el('setup').hidden = !!state.url;
    el('start').hidden = state.active;
    el('stop').hidden = !state.active;
    el('note').textContent = (state.online && !state.active ? 'Scans show a closed message. ' : '') +
      'Reserve ' + savedAddress + ' on the church router to keep this code working.';
    if (link.value !== state.url) {
      link.value = state.url;
      if (viewer.open && viewer.classList.contains('qr')) viewer.close();
      if (state.url) qr.src = '/api/songs/qr.svg?v=' + Date.now();
      else qr.removeAttribute('src');
    }
    if (!state.url) {
      const previous = network.value;
      network.replaceChildren(...state.networks.map(n => new Option(n.name + ' · ' + n.address, n.address)));
      if (state.networks.some(n => n.address === previous)) network.value = previous;
      el('tip').textContent = network.value ? 'Open submissions once to save a permanent QR. Reserve this address on your router before printing.' :
        'No private network found. Connect this computer to the church Wi-Fi or Ethernet, then refresh.';
    }
    controls();
    el('pending').querySelector('span').textContent = state.pending;
    el('done').querySelector('span').textContent = rows.length - state.pending;
    filter(done);
  }

  async function refresh() {
    const id = ++version;
    try {
      const state = await request();
      if (id === version) render(state);
    } catch (e) { if (id === version) error(e.message); }
  }
  function controls() {
    el('start').disabled = busy || !(savedAddress || network.value);
    el('stop').disabled = el('regenerate').disabled = busy;
  }
  async function change(route, body) {
    if (busy) return;
    const id = ++version;
    busy = true;
    controls();
    try {
      const state = await request(route, body);
      if (id === version) render(state);
    } catch (e) { error(e.message); }
    finally { busy = false; controls(); }
  }
  el('refresh').onclick = refresh;
  el('start').onclick = () => change('/start', {
    address: savedAddress || network.value,
    previousLink: savedAddress ? '' : el('previous').value.trim()
  });
  el('stop').onclick = () => change('/stop', {});
  el('regenerate').onclick = async () => {
    await refresh();
    if (replace.open || !link.value) return;
    replacingUrl = link.value;
    replaceNetwork.replaceChildren(...networks.map(n => new Option(n.name + ' · ' + n.address, n.address)));
    if (networks.some(n => n.address === savedAddress)) replaceNetwork.value = savedAddress;
    if (!replaceNetwork.value) { error('Connect to the church network before replacing the code.'); return; }
    replace.showModal();
  };
  el('keep').onclick = () => replace.close();
  el('replace-confirm').onclick = () => {
    replace.close();
    void change('/regenerate', {address: replaceNetwork.value, expectedUrl: replacingUrl});
  };
  el('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(link.value);
      notify('Song link copied.');
    } catch { link.select(); notify('Press Ctrl+C to copy the selected song link.'); }
  };
  link.onclick = () => link.select();

  function viewPhoto(row) {
    viewer.classList.remove('qr');
    el('viewer-title').textContent = row.title || 'Song photo';
    el('caption').textContent = row.group;
    image.alt = 'Song photo from ' + row.group;
    image.src = '/api/songs/' + row.id + '/photo';
    el('save').href = image.src;
    el('save').download = 'SongCue-' + row.id + '.jpg';
    viewer.showModal();
  }
  el('enlarge').onclick = () => {
    viewer.classList.add('qr');
    el('viewer-title').textContent = 'Join the church Wi-Fi and scan to send a song';
    el('caption').textContent = link.value;
    image.alt = 'Scan to submit a song';
    image.src = qr.src;
    viewer.showModal();
  };
  el('viewer-close').onclick = () => viewer.close();
  el('zoom').onclick = () => {
    el('zoom').textContent = image.classList.toggle('zoomed') ? 'Fit photo' : 'Zoom in';
  };
  viewer.onclose = () => {
    image.classList.remove('zoomed');
    image.removeAttribute('src');
    el('zoom').textContent = 'Zoom in';
  };

  function savePNG(canvas, filename) {
    const download = element('a');
    download.href = canvas.toDataURL('image/png');
    download.download = filename;
    download.click();
  }
  el('save-qr').onclick = async () => {
    const url = link.value;
    try {
      await qr.decode();
      if (!url || url !== link.value) throw new Error('The link changed.');
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1480;
      canvas.getContext('2d').drawImage(qr, 0, 0, canvas.width, canvas.height);
      savePNG(canvas, 'SongCue-QR.png');
    } catch { notify('Could not save the QR code. Refresh SongCue and try again.', true); }
  };
  // Compose a standalone slide with just the invite. No inbox data, network
  // name or operator controls can accidentally end up on the projector.
  el('export').onclick = async () => {
    const url = link.value;
    try {
      await qr.decode();
      if (!url || url !== link.value) throw new Error('The form has changed.');
      const canvas = document.createElement('canvas');
      canvas.width = 1920;
      canvas.height = 1080;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#112a21';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      function line(text, x, y, size, weight, colour, width) {
        ctx.fillStyle = colour;
        ctx.font = weight + ' ' + size + 'px "Segoe UI", sans-serif';
        ctx.fillText(text, x, y, width);
      }
      const mark = document.querySelector('.brand img');
      if (mark.naturalWidth) ctx.drawImage(mark, 120, 148, 74, 74);
      line('ChurchKit', 218, 204, 54, 600, '#c5e4b1', 740);
      line('Send your song', 112, 420, 112, 700, '#ffffff', 890);
      line('Join the church Wi-Fi, then scan', 120, 553, 51, 400, '#e4f2e7', 880);
      line('the code. Enter your group and', 120, 625, 51, 400, '#e4f2e7', 880);
      line('add a song title or photo.', 120, 697, 51, 400, '#e4f2e7', 880);
      line(url, 120, 890, 46, 600, '#c5e4b1', 898);
      ctx.drawImage(qr, 1060, 170, 740, 740);
      savePNG(canvas, 'SongCue-Slide.png');
    } catch { notify('Could not save the QR slide. Refresh SongCue and try again.', true); }
  };
  window.ChurchKitSongs = {
    open() { if (latest) done = false; dismiss(); void refresh(); window.SongSearch.connect(); },
    update
  };
})();
