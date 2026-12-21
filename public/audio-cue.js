'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const input = $('audio-input'), network = $('audio-network'), status = $('audio-status');
  const link = $('audio-link'), start = $('audio-start'), stop = $('audio-stop'), meter = $('audio-level');
  const engine = $('audio-engine'), refresh = $('audio-refresh'), info = $('native-input-info');
  let preview = false, users = 0, live = null, busy = false, listing = null, version = 0;
  const native = () => preview && engine.value === 'rust';

  async function api(route, data, signal) {
    const response = await fetch('/api/audio/' + route, data === undefined ? {cache:'no-store'} : {
      method:'POST', headers:{'Content-Type':'application/json','X-ChurchKit-Client':'1'},
      body: JSON.stringify(data), signal
    });
    const value = await response.json();
    if (!response.ok) throw Error(value.error || 'AudioCue request failed.');
    return value;
  }

  function controls() {
    input.disabled = engine.disabled = !!(users || busy || live);
    refresh.disabled = !!(busy || live);
    network.disabled = !!(busy || live);
    start.disabled = !!(busy || live);
    stop.disabled = busy || !live;
    if (preview) info.textContent = native()
      ? 'AudioCue and offline VerseCue share this Windows input. Start and stop each independently.'
      : 'Browser capture uses a separate microphone stream for each tool.';
  }

  async function devices() {
    if (users || live) return;
    if (listing) return listing;
    const current = ++version;
    const previous = input.value;
    const useRust = native();
    const task = (async () => {
      if (useRust) {
        const list = await window.ChurchKitBridge.request('/api/native/inputs');
        if (current !== version) return;
        input.replaceChildren(...list.map(item => new Option(item.name, item.id)));
        if (previous && !list.some(item => item.id === previous)) {
          input.prepend(new Option('Input disconnected · select another', ''));
          input.value = '';
        } else input.value = previous || list.find(item => item.preferred)?.id || list[0]?.id || '';
        if (!list.length) throw Error('No Windows audio input. Connect a device or choose Browser.');
      } else {
        const list = await navigator.mediaDevices.enumerateDevices();
        if (current !== version) return;
        input.replaceChildren(new Option('Default microphone',''), ...list
          .filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default')
          .map((d, i) => new Option(d.label || 'Audio input ' + (i+1), d.deviceId)));
        if ([...input.options].some(o => o.value === previous)) input.value = previous;
      }
    })();
    listing = task;
    try { await task; } finally { if (listing === task) listing = null; }
  }

  // Lock only the device choice. Holding this never opens a microphone.
  async function acquire() {
    if (!native()) return null;
    if (listing) await listing;
    if (!input.options.length) await devices();
    if (!native()) return null;
    if (!input.value) throw Error('Choose the Windows input in AudioCue, then try again.');
    users++;
    controls();
    let released = false;
    const deviceId = input.value;
    // Use the operator window's fetch. The VerseCue frame adapts its own HTTP
    // calls for the ProPresenter connection.
    return {deviceId, openStream(signal) {
      return fetch('/api/native/verse', {
        method:'POST', signal, headers:{'Content-Type':'application/json','X-ChurchKit-Client':'1'},
        body:JSON.stringify({deviceId})
      });
    }, release() {
      if (!released) { released = true; users--; controls(); }
    }};
  }

  function enablePreview() {
    preview = true;
    $('native-input-options').hidden = false;
    controls();
    return {acquire};
  }

  async function update() {
    const expected = live;
    const s = await api('status');
    if (expected !== live || busy) return;
    if (!live) {
      const previous = network.value;
      network.replaceChildren(...s.networks.map(n => new Option(n.name + ' · ' + n.address, n.address)));
      if (s.addresses.includes(previous)) network.value = previous;
      status.textContent = s.error || (!s.addresses.length ? 'No private Wi-Fi or Ethernet address found.' : 'Broadcast off');
      return;
    }
    if (!s.active) return finish(live, s.error || 'Broadcast ended.');
    link.value = s.url;
    meter.value = s.peak;
    const lost = (s.dropped || 0) + live.dropped;
    status.textContent = (s.nativeActive ? 'Windows · ' : '') + (s.frames
      ? 'Live · ' + s.listeners + ' listener(s) · ' + (s.peak ? 'Audio detected' : 'Input silent')
      : 'Waiting for audio…') + (lost ? ' · ' + lost + ' dropped frames' : '');
  }

  async function prepare() {
    try { await update(); await devices(); }
    catch (error) { status.textContent = error.message; }
  }

  // The browser fallback also keeps a bounded queue instead of discarding
  // every callback that arrives during the previous HTTP request.
  async function drain(s) {
    if (s.sending) return;
    s.sending = true;
    try {
      while (live === s && s.queue.length) {
        await api('frame', {data:s.queue.shift()}, s.abort.signal);
      }
    } catch (error) {
      if (live === s) void finish(s, error.message);
    } finally { s.sending = false; }
  }

  async function browserInput(s) {
    s.stream = await navigator.mediaDevices.getUserMedia({audio:{
      ...(input.value ? {deviceId:{exact:input.value}} : {}),
      echoCancellation:false, noiseSuppression:false, autoGainControl:false
    }, video:false});
    s.ctx = new AudioContext();
    await s.ctx.resume();
    if (s.ctx.state !== 'running') throw Error('Microphone processing could not start.');
    const source = s.ctx.createMediaStreamSource(s.stream);
    const muted = s.ctx.createGain();
    muted.gain.value = 0;
    s.node = s.ctx.createScriptProcessor(4096, 1, 1);
    let phase = 0;
    s.node.onaudioprocess = event => {
      if (live !== s) return;
      const samples = event.inputBuffer.getChannelData(0), ratio = s.ctx.sampleRate / 16000, bytes = [];
      for (; phase < samples.length; phase += ratio) {
        const v = Math.max(-1, Math.min(1, samples[Math.floor(phase)])) * 32767 | 0;
        bytes.push(v & 255, (v >> 8) & 255);
      }
      phase -= samples.length;
      if (!bytes.length) return;
      if (s.queue.length >= 5) { s.queue.shift(); s.dropped++; }
      s.queue.push(btoa(String.fromCharCode(...bytes)));
      void drain(s);
    };
    source.connect(s.node); s.node.connect(muted); muted.connect(s.ctx.destination);
    s.stream.getAudioTracks()[0].addEventListener('ended', () => {
      if (s === live) void finish(s, 'Audio input disconnected.');
    });
  }

  async function finish(s, message = 'Broadcast off') {
    if (!s || s.ending) return;
    s.ending = true;
    busy = true;
    live = null;
    controls();
    s.abort.abort();
    s.queue.length = 0;
    s.stream?.getTracks().forEach(t => t.stop());
    try {
      if (s.started) await api('stop', {});
    } catch (error) { message = 'Could not confirm the broadcast stopped. ' + error.message; }
    finally {
      if (s.ctx && s.ctx.state !== 'closed') await s.ctx.close().catch(() => {});
      s.choice?.release();
      busy = false;
      controls();
      link.value = '';
      meter.value = 0;
      status.textContent = message;
    }
  }

  start.onclick = async () => {
    if (busy || live) return;
    busy = true;
    controls();
    const s = {abort:new AbortController(), queue:[], dropped:0};
    try {
      if (!network.value) throw Error('Select a private Wi-Fi or Ethernet network first.');
      status.textContent = 'Opening audio input…';
      s.choice = await acquire();
      if (!s.choice) await browserInput(s);
      const result = await api('start', {address:network.value, deviceId:s.choice?.deviceId});
      s.started = true;
      live = s;
      link.value = result.url;
      status.textContent = 'Broadcast started';
      busy = false;
      controls();
      void update().catch(error => { status.textContent = error.message; });
    } catch (error) { await finish(s, error.message); }
  };
  stop.onclick = () => void finish(live);
  engine.onchange = () => {
    version++;
    listing = null;
    input.replaceChildren();
    controls();
    void prepare();
  };
  $('audio-copy').onclick = async () => {
    if (!link.value) return;
    try { await navigator.clipboard.writeText(link.value); }
    catch { link.select(); document.execCommand('copy'); }
  };
  refresh.onclick = () => void prepare();
  setInterval(() => {
    if (live && !busy) void update().catch(error => { status.textContent = error.message; });
  }, 2000);
  window.addEventListener('pagehide', () => {
    if (!live) return;
    live.stream?.getTracks().forEach(t => t.stop());
    void fetch('/api/audio/stop', {method:'POST',headers:{'Content-Type':'application/json','X-ChurchKit-Client':'1'},body:'{}',keepalive:true}).catch(() => {});
  });
  window.ChurchKitAudio = {prepare, enablePreview};
})();
