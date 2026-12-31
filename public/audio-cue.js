'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const start = $('audio-start'), stop = $('audio-stop'), network = $('audio-network');
  const status = $('audio-status'), link = $('audio-link'), copy = $('audio-copy');
  const list = $('audio-inputs'), meter = $('audio-level'), enable = $('audio-enable');
  const help = $('audio-help'), warning = $('audio-warning');
  const rows = new Map();
  let current = null, stopping = false, probing = false, external = false;
  let initialSelection = true, revision = 0;
  const api = (route, body) => window.ChurchKitBridge.request('/api/audio/' + route, body);

  function warn(message = '') {
    warning.textContent = message;
    warning.hidden = !message;
  }

  function selected() {
    return [...rows.values()].filter(row => row.check.checked);
  }

  function controls() {
    const count = selected().length;
    const live = !!current?.live;
    const locked = stopping || probing || external || (!!current && !live);
    $('audio-count').textContent = count + ' selected';
    network.disabled = locked || live;
    start.hidden = !!current;
    stop.hidden = !current;
    stop.disabled = !!current?.startingNetwork;
    stop.textContent = live ? 'Stop broadcast' : 'Cancel';
    start.disabled = locked || !count || !network.value;
    enable.disabled = locked || live;
    $('audio-refresh').disabled = locked;
    copy.disabled = !link.value;
    status.dataset.live = String(live || external);
    for (const row of rows.values()) {
      const checked = row.check.checked;
      row.check.disabled = locked || !!current?.adding || (live && checked && count === 1);
      row.slider.disabled = row.mute.disabled = locked || !checked;
      if (!live || !checked) row.meter.value = 0;
    }
  }

  function volume(row) {
    return row.muted ? 0 : row.slider.valueAsNumber / 100;
  }

  async function connect(session, row) {
    try {
      await session.mixer.add(row.id, () => {
        // Windows may take time to open an input. Apply the latest controls
        // before connecting it and never include a stale selection.
        if (rows.get(row.id) !== row || !row.check.checked) throw Error('Microphone disconnected.');
        return volume(row);
      });
    } catch (error) {
      throw Error(row.name + ' — ' + error.message);
    }
  }

  async function changeInput(row) {
    warn();
    const session = current;
    if (session?.live) {
      if (row.check.checked) {
        session.adding = true;
        controls();
        try {
          await connect(session, row);
        } catch (error) {
          if (session !== current) return;
          row.check.checked = false;
          warn(error.message);
        } finally {
          session.adding = false;
        }
      } else {
        session.mixer.remove(row.id);
      }
    }
    controls();
  }

  function makeRow(id, checked) {
    const root = $('audio-channel').content.firstElementChild.cloneNode(true);
    const row = {
      id, root, check: root.querySelector('[type=checkbox]'), slider: root.querySelector('[type=range]'),
      meter: root.querySelector('meter'), mute: root.querySelector('button'), muted: false
    };
    row.check.checked = checked;
    row.check.onchange = () => void changeInput(row);
    row.slider.oninput = () => {
      root.querySelector('.audio-percent').textContent = row.slider.value + '%';
      current?.mixer.setVolume(id, volume(row));
    };
    row.mute.onclick = () => {
      row.muted = !row.muted;
      row.mute.setAttribute('aria-pressed', String(row.muted));
      row.mute.textContent = row.muted ? 'Unmute' : 'Mute';
      current?.mixer.setVolume(id, volume(row));
    };
    return row;
  }

  function disconnected(id) {
    const row = rows.get(id);
    if (!row) return;
    row.check.checked = false;
    warn(row.name + ' disconnected.');
    if (current?.live && !current.mixer.inputs.size) void end('All microphones disconnected. Broadcast stopped.');
    else controls();
  }

  const exactInput = d => d.deviceId && !['default', 'communications'].includes(d.deviceId);

  async function devices(probeTrack) {
    const ticket = ++revision;
    const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
    if (ticket !== revision) return;
    // Chromium lists the system and communications defaults a second time.
    // Open only exact device IDs so a default change cannot silently reroute a live mic.
    const inputs = all.filter(exactInput);
    // An explicit access check can return a usable track before the list
    // exposes individual IDs. Never substitute a moving Windows default.
    if (!inputs.length && probeTrack?.readyState === 'live') {
      const settings = probeTrack.getSettings();
      if (exactInput(settings)) inputs.push({deviceId: settings.deviceId, label: probeTrack.label});
    }
    const group = all.find(d => d.deviceId === 'default')?.groupId;
    const preferred = inputs.find(d => group && d.groupId === group) || inputs[0];
    for (const [id, row] of rows) {
      if (inputs.some(d => d.deviceId === id)) continue;
      if (row.check.checked) {
        current?.mixer.remove(id);
        disconnected(id);
      }
      row.root.remove();
      rows.delete(id);
    }
    inputs.forEach((device, index) => {
      const id = device.deviceId;
      const row = rows.get(id) || makeRow(id, initialSelection && device === preferred);
      row.name = device.label || 'Microphone ' + (index + 1);
      row.root.querySelector('strong').textContent = row.name;
      row.slider.setAttribute('aria-label', row.name + ' volume');
      row.meter.setAttribute('aria-label', row.name + ' input level');
      row.mute.setAttribute('aria-label', 'Mute ' + row.name);
      if (!rows.has(id)) list.append(row.root);
      rows.set(id, row);
    });
    if (inputs.length) initialSelection = false;
    enable.hidden = inputs.length > 0;
    help.textContent = inputs.length
      ? 'Select one or more inputs. Each meter shows the signal before volume and mute.'
      : probeTrack
        ? 'The microphone opened, but individual inputs are still hidden. Refresh devices or reconnect the microphone and try again.'
        : 'Connect your microphones and allow access to list them. This check does not broadcast.';
    controls();
  }

  enable.onclick = async () => {
    if (current || probing) return;
    probing = true;
    controls();
    warn();
    let probe;
    try {
      probe = await navigator.mediaDevices.getUserMedia({audio: true, video: false});
      await devices(probe.getAudioTracks()[0]);
    } catch (error) {
      warn('Check microphone access in Windows and try again. ' + error.message);
    } finally {
      probe?.getTracks().forEach(track => track.stop());
      probing = false;
      controls();
    }
  };

  function showLive(s) {
    link.value = s.url;
    status.textContent = 'Live · ' + s.listeners + (s.listeners === 1 ? ' listener' : ' listeners') +
      (s.frames && !s.peak ? ' · Silent' : '');
  }

  async function refresh() {
    const session = current;
    if (stopping || (session && !session.live)) return;
    const s = await api('status');
    if (current !== session || stopping) return;
    if (session) {
      if (!s.active || s.url !== link.value) {
        session.live = false;
        return end(s.error || 'Broadcast ended.');
      }
      showLive(s);
      return;
    }
    const old = network.value;
    network.replaceChildren(...s.networks.map(n => new Option(n.name + ' · ' + n.address, n.address)));
    if (s.addresses.includes(old)) network.value = old;
    external = s.active;
    if (external) {
      link.value = s.url;
      status.textContent = 'Broadcast running in another window.';
    } else {
      link.value = '';
      status.textContent = s.error || (s.addresses.length ? 'Broadcast off' : 'No private Wi-Fi or Ethernet network found.');
    }
    controls();
  }

  async function end(message = 'Broadcast off') {
    const session = current;
    if (!session) return;
    current = null;
    stopping = true;
    session.mixer.close();
    link.value = '';
    meter.value = 0;
    status.textContent = message;
    controls();
    try {
      if (session.live) await api('stop', {});
    } catch (error) {
      warn('Microphones closed. Could not confirm network shutdown. ' + error.message);
    } finally {
      stopping = false;
      controls();
    }
  }

  function publish(session, {buffer, peak}) {
    if (current !== session || !session.live) return;
    meter.value = peak;
    if ($('view-audio').classList.contains('active')) {
      for (const row of rows.values()) {
        if (row.check.checked) row.meter.value = session.mixer.level(row.id);
      }
    }
    // Never queue up stale audio if the local server falls behind.
    if (session.sending) return;
    session.sending = true;
    const data = btoa(String.fromCharCode(...new Uint8Array(buffer)));
    api('frame', {data}).catch(error => {
      if (current === session) void end(error.message);
    }).finally(() => { session.sending = false; });
  }

  start.onclick = async () => {
    const chosen = selected();
    if (current || stopping || external || probing || !chosen.length || !network.value) return;
    warn();
    let session;
    try {
      const mixer = new AudioCueMixer(disconnected);
      session = current = {mixer, live: false};
      controls();
      status.textContent = 'Opening microphones…';
      await mixer.prepare();
      for (const row of chosen) {
        if (session !== current) return;
        await connect(session, row);
      }
      if (session !== current) return;
      // All selected inputs must be ready before opening a listener link.
      const ready = () => chosen.every(row => rows.get(row.id) === row && mixer.inputs.has(row.id));
      if (!ready()) throw Error('A microphone disconnected. Check your selection and try again.');
      session.startingNetwork = true;
      controls();
      const s = await api('start', {address: network.value});
      if (session !== current) return;
      session.startingNetwork = false;
      session.live = true;
      if (!ready()) throw Error('A microphone disconnected. Check your selection and try again.');
      showLive(s);
      controls();
      mixer.start(frame => publish(session, frame), message => {
        if (session === current) void end(message);
      });
    } catch (error) {
      if (session && current !== session) return;
      if (current) await end('Broadcast off');
      else status.textContent = 'Broadcast off';
      warn(error.message);
    }
  };

  stop.onclick = () => void end();
  copy.onclick = async () => {
    if (!link.value) return;
    try { await navigator.clipboard.writeText(link.value); }
    catch { link.select(); document.execCommand('copy'); }
  };

  const report = error => warn(error.message);
  function prepare() {
    void refresh().catch(report);
    if (!probing) void devices().catch(report);
  }
  $('audio-refresh').onclick = prepare;
  document.querySelector('[data-view="audio"]').addEventListener('click', prepare);
  if (location.hash === '#audio') prepare();
  navigator.mediaDevices?.addEventListener('devicechange', () => {
    if (!probing && (current || $('view-audio').classList.contains('active'))) void devices().catch(report);
  });
  setInterval(() => {
    if (current?.live || external) void refresh().catch(report);
  }, 2000);
  window.addEventListener('pagehide', () => {
    const session = current;
    current = null;
    session?.mixer.close();
    if (session?.live) void fetch('/api/audio/stop', {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-ChurchKit-Client': '1'},
      body: '{}', keepalive: true
    }).catch(() => {});
  });
})();
