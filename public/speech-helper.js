'use strict';
(function (global) {
  const MAX_TEXT = 16000;
  const languages = typeof module === 'object' && module.exports ? require('./speech-languages.js') : global.ChurchKitSpeechLanguages;
  function browserVersion(navigator) {
    const ua = String(navigator.userAgent || '');
    const match = ua.match(/\bChrome\/(\d+)\./);
    const brands = navigator.userAgentData?.brands;
    if (!match || /Electron\/|Edg\/|OPR\/|Chromium\/|Vivaldi\//.test(ua) || navigator.vendor !== 'Google Inc.' || (Array.isArray(brands) && !brands.some(b => b.brand === 'Google Chrome'))) return 0;
    return Number(match[1]);
  }
  function validateCommand(value) {
    if (!value || typeof value !== 'object') throw new Error('Invalid speech command.');
    if (value.type === 'shutdown') return {type: 'shutdown'};
    if (!['start', 'stop'].includes(value.type) || typeof value.sessionId !== 'string' || !/^[A-Za-z0-9._:-]{1,160}$/.test(value.sessionId)) throw new Error('Invalid speech session.');
    if (value.type === 'start') {
      const language = languages.normalizeLocale(value.language);
      if (!language || value.localOnly !== false) throw new Error('Choose online speech and a valid language locale, such as en-US or fr-FR.');
      return {...value, language};
    }
    return value;
  }
  function createSSEParser(onCommand) {
    let buffer = '', event = '', data = [], size = 0;
    return chunk => {
      buffer += chunk;
      if (buffer.length > 65536) throw new Error('The speech command stream is too large.');
      let index;
      while ((index = buffer.indexOf('\n')) !== -1) {
        let line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (!line) {
          if (event === 'command' && data.length) onCommand(validateCommand(JSON.parse(data.join('\n'))));
          event = ''; data = []; size = 0;
        } else if (line[0] !== ':') {
          const colon = line.indexOf(':');
          const key = colon < 0 ? line : line.slice(0, colon);
          let value = colon < 0 ? '' : line.slice(colon + 1);
          if (value.startsWith(' ')) value = value.slice(1);
          if (key === 'event') event = value;
          if (key === 'data') { size += value.length; if (size > 16384) throw new Error('The speech command is too large.'); data.push(value); }
        }
      }
    };
  }
  const cleanText = value => String(value || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, MAX_TEXT).trim();
  class ChromeSpeechHelper {
    constructor(options = {}) {
      this.window = options.window || global;
      this.document = options.document || this.window.document;
      this.navigator = options.navigator || this.window.navigator;
      this.fetch = options.fetch || this.window.fetch.bind(this.window);
      this.Recognition = options.Recognition || this.window.SpeechRecognition || this.window.webkitSpeechRecognition;
      this.timers = options.timers || this.window;
      this.now = options.now || Date.now;
      this.stopWait = options.stopWait ?? 1000;
      this.eventTimeout = options.eventTimeout ?? 2000;
      this.watchdogMs = options.watchdogMs ?? 6500;
      this.token = options.token || '';
      this.permission = 'prompt'; this.current = null; this.connected = false; this.disposed = false;
      this.retired = new Set(); this.delivery = Promise.resolve(); this.commandQueue = Promise.resolve();
      this.pendingEvents = 0; this.connectionController = null; this.deviceId = ''; this.permissionStatus = null;
      try { this.deviceId = this.window.localStorage?.getItem('churchkit.chrome.microphone') || ''; } catch (_) {}
      if (this.deviceId.length > 1024) this.deviceId = '';
      this.element('start-microphone')?.addEventListener('click', () => { void this.startFromButton(); });
      this.element('stop-microphone')?.addEventListener('click', () => { if (this.current) void this.finish(this.current, {message: 'Stopped in the Chrome window.'}); });
      this.element('microphone')?.addEventListener('change', event => {
        if (this.current?.stream || this.current?.starting) return;
        this.deviceId = event.target.value;
        try { this.window.localStorage?.setItem('churchkit.chrome.microphone', this.deviceId); } catch (_) {}
      });
      this.window.addEventListener?.('beforeunload', () => { this.disposed = true; this.release(this.current); this.connectionController?.abort(); });
    }
    element(id) { return this.document?.getElementById(id) || null; }
    view(title, detail, state = '') {
      const heading = this.element('status-title'), description = this.element('status-detail'), dot = this.element('recording-dot');
      if (heading) heading.textContent = title;
      if (description) description.textContent = detail;
      if (dot) dot.className = 'recording-dot' + (state ? ' ' + state : '');
      this.updateControls();
    }
    updateControls() {
      const s = this.current, start = this.element('start-microphone'), stop = this.element('stop-microphone'), select = this.element('microphone');
      if (start) start.disabled = !this.connected || !s || !s.desired || s.starting || !!s.stream;
      if (stop) stop.disabled = !s || !s.desired;
      if (select) select.disabled = !!s?.starting || !!s?.stream;
    }
    retire(id) { this.retired.add(id); if (this.retired.size > 128) this.retired.delete(this.retired.values().next().value); }
    async readPermission() {
      try {
        const status = await this.navigator.permissions.query({name: 'microphone'});
        this.permissionStatus = status; this.permission = ['granted', 'denied'].includes(status.state) ? status.state : 'prompt';
        status.onchange = () => {
          this.permission = status.state;
          if (status.state === 'denied' && this.current?.desired) void this.fail(this.current, 'not-allowed', 'Chrome microphone permission was removed. Allow access in Chrome before starting again.');
        };
      } catch (_) { this.permission = 'prompt'; }
      return this.permission;
    }
    async refreshDevices() {
      try {
        const devices = (await this.navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
        const select = this.element('microphone'); if (!select) return;
        const selected = this.deviceId;
        select.replaceChildren();
        const add = (value, label) => { const option = this.document.createElement('option'); option.value = value; option.textContent = label; select.appendChild(option); };
        add('', 'System default microphone');
        devices.filter(d => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications').forEach((d, i) => add(d.deviceId, d.label || 'Microphone ' + (i + 1)));
        if (selected && !devices.some(d => d.deviceId === selected)) add(selected, 'Previously selected microphone (unavailable)');
        select.value = selected;
      } catch (_) {}
    }
    async post(path, payload, retry = false) {
      let lastError;
      for (let attempt = 0; attempt < (retry ? 2 : 1); attempt++) {
        const controller = new AbortController();
        const timeout = this.timers.setTimeout(() => controller.abort(), this.eventTimeout);
        try {
          const response = await this.fetch(path, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + this.token}, body: JSON.stringify(payload), signal: controller.signal, cache: 'no-store', credentials: 'omit', redirect: 'error'});
          if (!response.ok) throw Object.assign(new Error('ChurchKit rejected the speech connection (' + response.status + ').'), {httpStatus: response.status});
          return typeof response.json === 'function' ? await response.json() : {ok: true};
        } catch (error) { lastError = error; if (error.httpStatus) break; }
        finally { this.timers.clearTimeout(timeout); }
      }
      throw lastError;
    }
    event(session, details) {
      if (session.transportFailed) return Promise.resolve(false);
      if (details.type === 'interim' && this.pendingEvents >= 20) return Promise.resolve(false);
      if (this.pendingEvents >= 64) { this.transportFailure(session, new Error('The transcript connection is too slow.')); return Promise.resolve(false); }
      const payload = {sessionId: session.id, sequence: ++session.sequence, ...details};
      this.pendingEvents++;
      this.delivery = this.delivery.then(async () => {
        if (session.transportFailed) return false;
        try {
          const acknowledgement = await this.post('/api/chrome-speech/helper/event', payload, true);
          if (acknowledgement?.ended && session.desired) void this.finish(session, {immediate: true, silent: true, message: 'This recording ended in ChurchKit. Start a new recording when ready.'});
          return true;
        }
        catch (error) { this.transportFailure(session, error); return false; }
      }).finally(() => { this.pendingEvents--; });
      return this.delivery;
    }
    transportFailure(session, error) {
      if (session.transportFailed) return;
      session.transportFailed = true;
      void this.finish(session, {immediate: true, silent: true, message: error.message});
      this.connected = false;
      this.connectionController?.abort();
      this.view('Speech connection lost', 'The microphone is off. Return to ChurchKit and start a new recording.', 'error');
    }
    status(session, state, title, message) {
      this.view(title, message, state === 'listening' ? 'listening' : '');
      return this.event(session, {type: 'status', state, message});
    }
    async connect() {
      if (!this.token) {
        const location = this.window.location;
        this.token = String(location?.hash || '').slice(1);
        try { this.window.history.replaceState(null, '', location.pathname + location.search); } catch (_) {}
      }
      if (!/^[A-Za-z0-9_-]{32,128}$/.test(this.token)) { this.view('Open speech from ChurchKit', 'This window needs a new ChurchKit connection. Open Chrome speech from the app.', 'error'); return; }
      const version = browserVersion(this.navigator);
      const supported = version >= 135 && !!this.Recognition && !!this.navigator.mediaDevices?.getUserMedia && this.window.isSecureContext !== false;
      await this.readPermission();
      const message = supported ? '' : 'Google Chrome 135 or later with microphone access is required. Open this window from ChurchKit using installed Google Chrome.';
      try { await this.post('/api/chrome-speech/helper/ready', {supported, version, permission: this.permission, message}); }
      catch (_) { this.view('ChurchKit is unavailable', 'Reopen Chrome speech from ChurchKit to reconnect.', 'error'); return; }
      if (!supported) { this.view('Update Google Chrome', message, 'error'); return; }
      void this.refreshDevices();
      let failures = 0;
      while (!this.disposed) {
        try { await this.readCommands(); if (!this.disposed) throw new Error('ChurchKit closed the speech connection.'); }
        catch (error) {
          if (this.disposed) break;
          await this.connectionLost(error);
          if (++failures >= 2) {
            this.disposed = true;
            this.view('ChurchKit connection ended', 'The microphone is off. Open Chrome speech in ChurchKit to reconnect.', 'error');
            const recovery = this.element('recovery'); if (recovery) recovery.hidden = false;
            this.window.close?.(); break;
          }
          await new Promise(resolve => this.timers.setTimeout(resolve, 600));
        }
      }
    }
    async readCommands() {
      await this.post('/api/chrome-speech/helper/ready', {supported: true, version: browserVersion(this.navigator), permission: this.permission});
      const controller = new AbortController(); this.connectionController = controller;
      let watchdog;
      const resetWatchdog = () => { this.timers.clearTimeout(watchdog); watchdog = this.timers.setTimeout(() => controller.abort(), this.watchdogMs); };
      resetWatchdog();
      try {
        const response = await this.fetch('/api/chrome-speech/helper/commands', {headers: {Authorization: 'Bearer ' + this.token}, signal: controller.signal, cache: 'no-store', credentials: 'omit', redirect: 'error'});
        if (!response.ok || !response.body) throw new Error('Cannot connect to ChurchKit (' + response.status + ').');
        this.connected = true;
        const label = this.element('connection'); if (label) label.textContent = 'Connected to ChurchKit';
        if (!this.current?.desired) this.view('Ready for ChurchKit', 'Choose Chrome speech in VerseCue, then start recording. This window will request microphone access if needed.');
        const reader = response.body.getReader(), decoder = new TextDecoder();
        const parse = createSSEParser(command => {
          this.commandQueue = this.commandQueue.then(() => this.handleCommand(command)).catch(error => { this.view('Cannot start speech', error.message, 'error'); });
        });
        while (!this.disposed) {
          const {value, done} = await reader.read(); if (done) break;
          resetWatchdog(); parse(decoder.decode(value, {stream: true}));
        }
      } finally { this.timers.clearTimeout(watchdog); this.connected = false; this.updateControls(); }
    }
    async handleCommand(input) {
      const command = validateCommand(input);
      if (command.type === 'shutdown') {
        this.disposed = true;
        if (this.current) await this.finish(this.current, {immediate: true, silent: true, message: 'ChurchKit closed.'});
        this.connectionController?.abort(); this.window.close?.(); return;
      }
      if (command.type === 'stop') {
        this.retire(command.sessionId);
        if (this.current?.id === command.sessionId) await this.finish(this.current, {message: 'Recording stopped in ChurchKit.'});
        return;
      }
      if (this.disposed || !this.connected || this.retired.has(command.sessionId) || this.current?.id === command.sessionId) return;
      if (this.current) await this.finish(this.current, {message: 'Switching speech session.'});
      const session = {id: command.sessionId, language: command.language, sequence: 0, desired: true, starting: false, stream: null, recognition: null, cycle: 0, lastInterim: '', restartTimer: null, networkErrors: 0, rapidEnds: 0, stopping: false, transportFailed: false};
      this.current = session;
      if (this.permission === 'denied') { await this.fail(session, 'not-allowed', 'Microphone access is blocked in Chrome. Allow it in Chrome’s site permissions, then start again.'); return; }
      if (this.permission === 'granted') { session.capturePromise = this.startCapture(session); }
      else this.status(session, 'waiting-permission', 'Allow your microphone', 'Click Start microphone below, then choose Allow in Chrome’s microphone prompt.');
    }
    async startFromButton() {
      const session = this.current;
      if (!session || !session.desired || !this.connected || session.starting || session.stream) return;
      session.capturePromise = this.startCapture(session); return session.capturePromise;
    }
    async startCapture(session) {
      if (!session.desired || session.starting || session.stream || this.current !== session || !this.connected) return;
      session.starting = true;
      this.status(session, 'starting', 'Starting microphone', 'If Chrome asks, allow microphone access. Listening starts only after Chrome confirms it.');
      try {
        const stream = await this.navigator.mediaDevices.getUserMedia({audio: this.deviceId ? {deviceId: {exact: this.deviceId}} : true, video: false});
        if (!session.desired || this.current !== session || !this.connected || this.disposed) { stream.getTracks().forEach(track => track.stop()); return; }
        const track = stream.getAudioTracks()[0];
        if (!track || track.readyState !== 'live') { stream.getTracks().forEach(item => item.stop()); throw new Error('The microphone did not provide a live audio track.'); }
        session.stream = stream; session.starting = false; this.permission = 'granted';
        track.addEventListener?.('ended', () => { if (session.desired) void this.fail(session, 'audio-capture', 'The microphone disconnected or Chrome stopped its audio track.'); });
        void this.refreshDevices(); this.beginCycle(session);
      } catch (error) {
        if (session.desired) await this.fail(session, error.name === 'NotAllowedError' ? 'not-allowed' : 'audio-capture', error.name === 'NotAllowedError' ? 'Chrome did not allow microphone access. Allow the microphone in Chrome, then start recording again in ChurchKit.' : 'Cannot use the selected microphone. Check that it is connected and available, then choose it again.');
      } finally { session.starting = false; this.updateControls(); }
    }
    beginCycle(session) {
      if (!session.desired || !this.connected || this.current !== session) return;
      const track = session.stream?.getAudioTracks()[0];
      if (!track || track.readyState !== 'live') { void this.fail(session, 'audio-capture', 'The microphone is no longer available.'); return; }
      const recognition = new this.Recognition(), cycle = ++session.cycle, finals = new Set();
      session.recognition = recognition; session.cycleStarted = this.now(); session.lastInterim = ''; session.nextDelay = 250;
      recognition.lang = session.language; recognition.continuous = true; recognition.interimResults = true; recognition.maxAlternatives = 1;
      if ('processLocally' in recognition) recognition.processLocally = false;
      const valid = () => session.cycle === cycle && this.current === session && !session.ended;
      recognition.onstart = () => {
        if (!valid() || !session.desired) return;
        this.status(session, 'listening', 'Listening in ' + languages.labelFor(session.language), 'Your words are going to VerseCue. You can minimize this window while it listens.');
      };
      recognition.onresult = event => {
        if (!valid() || session.resultsClosed || !event.results) return;
        let interim = '';
        for (let index = 0; index < Math.min(event.results.length, 1000); index++) {
          const result = event.results[index], text = cleanText(result?.[0]?.transcript);
          if (result?.isFinal) {
            if (!finals.has(index)) {
              finals.add(index);
              if (text) { session.networkErrors = 0; this.event(session, {type: 'final', text, interimFallback: false}); const preview = this.element('transcript'); if (preview) preview.textContent = text; }
            }
          } else if (text) interim += (interim ? ' ' : '') + text;
        }
        interim = cleanText(interim);
        if (interim !== session.lastInterim) { session.lastInterim = interim; if (interim) { this.event(session, {type: 'interim', text: interim}); const preview = this.element('transcript'); if (preview) preview.textContent = interim; } }
      };
      recognition.onerror = event => {
        if (!valid() || !session.desired) return;
        const code = String(event.error || 'speech-error');
        if (code === 'no-speech') return;
        if (code === 'network' && ++session.networkErrors <= 2) {
          session.nextDelay = 500 * Math.pow(2, session.networkErrors - 1);
          this.event(session, {type: 'error', code, fatal: false, message: 'Chrome lost its speech connection. Trying again…'}); return;
        }
        if (code === 'aborted') return;
        const messages = {'not-allowed': 'Chrome microphone access was denied. Allow access, then start again.', 'service-not-allowed': 'Chrome’s speech service is unavailable for this browser or its settings. Check Google Chrome and your network.', 'network': 'Chrome cannot reach its speech service. Check the internet connection, then start again.', 'audio-capture': 'Chrome could not capture the microphone.', 'language-not-supported': 'Chrome’s online speech service cannot use ' + languages.labelFor(session.language) + ' (' + session.language + ') here. Choose another language or dialect in ChurchKit.'};
        void this.fail(session, code, messages[code] || 'Chrome stopped speech recognition (' + code + '). Start recording again in ChurchKit.');
      };
      recognition.onend = () => {
        if (session.recognition === recognition) session.recognition = null;
        session.resolveRecognitionEnd?.(); session.resolveRecognitionEnd = null;
        if (!valid() || !session.desired) return;
        if (this.now() - session.cycleStarted < 1500) session.rapidEnds++; else session.rapidEnds = 0;
        if (session.rapidEnds > 4) { void this.fail(session, 'service-unavailable', 'Chrome repeatedly ended recognition before it could listen. Check the microphone and internet connection, then start again.'); return; }
        if (session.lastInterim) { this.event(session, {type: 'gap', text: session.lastInterim, message: 'Chrome ended before confirming the last phrase.'}); session.lastInterim = ''; }
        this.status(session, 'restarting', 'Reconnecting speech', 'The microphone is connected. Waiting for Chrome to restart recognition…');
        session.restartTimer = this.timers.setTimeout(() => this.beginCycle(session), session.nextDelay);
      };
      try { recognition.start(track); }
      catch (error) { void this.fail(session, 'speech-start', 'Chrome could not start recognition: ' + cleanText(error.message).slice(0, 500)); }
    }
    release(session) {
      if (!session) return;
      session.resultsClosed = true;
      this.timers.clearTimeout(session.restartTimer); session.restartTimer = null;
      try { session.recognition?.abort(); } catch (_) {}
      session.stream?.getTracks().forEach(track => { try { track.stop(); } catch (_) {} });
      session.stream = null;
    }
    async fail(session, code, message) {
      if (!session.desired) return;
      session.desired = false; session.stopping = true; this.retire(session.id);
      this.release(session); // Never wait for network acknowledgement before releasing the microphone.
      this.view('Speech stopped', message, 'error');
      await this.event(session, {type: 'error', code: cleanText(code).slice(0, 100), message: cleanText(message).slice(0, 1500), fatal: true});
      await this.finish(session, {immediate: true, message, error: true});
    }
    finish(session, options = {}) {
      if (session.finishPromise) return session.finishPromise;
      session.desired = false; session.stopping = true; this.retire(session.id);
      this.timers.clearTimeout(session.restartTimer);
      if (options.immediate) this.release(session);
      session.finishPromise = (async () => {
        if (!options.immediate && session.recognition) {
          this.status(session, 'stopping', 'Finishing the last phrase', 'The microphone will stop as soon as Chrome returns its last words.');
          await new Promise(resolve => {
            let timer;
            const done = () => { this.timers.clearTimeout(timer); resolve(); };
            session.resolveRecognitionEnd = done;
            timer = this.timers.setTimeout(done, this.stopWait);
            try { session.recognition.stop(); } catch (_) { done(); }
          });
        }
        this.release(session);
        if (!options.silent && !session.transportFailed) {
          if (!options.immediate && session.lastInterim) { await this.event(session, {type: 'final', text: session.lastInterim, interimFallback: true}); session.lastInterim = ''; }
          await this.event(session, {type: 'end'});
        }
        session.ended = true;
        if (this.current === session) { this.current = null; if (!options.error) this.view('Microphone off', options.message || 'Start a new recording in ChurchKit when you are ready.'); }
        this.updateControls();
      })();
      return session.finishPromise;
    }
    async connectionLost(error) {
      this.connected = false;
      const label = this.element('connection'); if (label) label.textContent = 'Disconnected';
      const session = this.current;
      if (session) {
        session.desired = false; this.retire(session.id); this.release(session);
        this.event(session, {type: 'error', code: 'helper-disconnected', message: 'Chrome lost its connection to ChurchKit. The microphone has been stopped.', fatal: true});
        await this.finish(session, {immediate: true, message: 'The microphone is off. Start a new recording in ChurchKit.'});
      }
      this.view('Reconnecting to ChurchKit', 'The microphone is off. Any interrupted recording must be started again.', 'error');
    }
  }
  const exported = {ChromeSpeechHelper, browserVersion, validateCommand, createSSEParser};
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  else { const helper = new ChromeSpeechHelper(); void helper.connect().catch(() => helper.view('ChurchKit is unavailable', 'Close this window and open Chrome speech again from ChurchKit.', 'error')); }
})(typeof window !== 'undefined' ? window : globalThis);
