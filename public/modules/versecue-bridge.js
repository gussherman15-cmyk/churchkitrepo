/* ChurchKit adapter. The supplied VerseCue engine remains the source of truth. */
(() => {
  'use strict';
  let installed = false;
  let shared = null;
  let settingsFailure = '';
  let refreshing = null;
  let statusKey = '';
  let audienceBusy = false;
  let audienceError = '';
  let speechInstalled = false;
  let speechStatus = null;
  let speechStatusRequest = null;
  let speechUIBusy = false;
  let speechUIError = '';
  const remoteSpeech = new Set();

  function shell() {
    try {
      if (window.parent !== window && window.parent.location.origin === location.origin) {
        return window.parent.ChurchKitBridge || null;
      }
    } catch {}
    return null;
  }

  function tell(message) {
    if (window.parent !== window) window.parent.postMessage(message, location.origin);
  }

  function open(view) {
    document.querySelector('#propresenter-dialog')?.close();
    document.querySelector('#settings-dialog')?.close();
    tell({type: 'churchkit:navigate', view});
  }

  function usesChromeHelper() { return /Electron\//i.test(navigator.userAgent) && !!shell(); }
  function chromeSpeechSupported() {
    return usesChromeHelper() ? speechInstalled && speechStatus?.available === true : !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  }
  function chromeSpeechMessage() {
    if (!usesChromeHelper()) return '';
    return speechUIError || speechStatus?.error || (speechStatus?.available ? 'Google Chrome is ready. Press Record; allow microphone access in the Chrome window on first use.' : 'Google Chrome is not available. Install Chrome 135 or later, or choose Chrome in the speech settings.');
  }
  function speechChanged() {
    const state = window.VerseCue?.state;
    if (usesChromeHelper() && state?.speechProvider === 'chrome') {
      state.nativeEngineReady = chromeSpeechSupported();
      state.speechModelState = state.nativeEngineReady ? 'ready' : 'unsupported';
      state.availableSpeechLanguages = [...new Set(window.ChurchKitSpeechLanguages.locales.map(locale => locale.language))];
      window.dispatchEvent(new CustomEvent('versecue:engine'));
    }
    renderChromeTools();
  }
  async function prepareChromeSpeech() {
    if (!usesChromeHelper()) return chromeSpeechSupported();
    if (speechStatusRequest) return speechStatusRequest;
    speechStatusRequest = (async () => {
      try {
        const result = await shell().request('/api/chrome-speech/status');
        if (!result || typeof result.available !== 'boolean') throw new Error('Chrome speech returned an unreadable status.');
        speechStatus = result; speechUIError = '';
      } catch (error) {
        speechStatus = {available: false, connected: false, recording: false, phase: 'error', error: error.message};
        speechUIError = error.message;
      }
      speechChanged(); return chromeSpeechSupported();
    })();
    try { return await speechStatusRequest; } finally { speechStatusRequest = null; }
  }

  // This transports recognised text only. The real Chrome window owns the
  // microphone, permission indicator and native SpeechRecognition instance.
  class RemoteChromeSpeech {
    constructor(callbacks = {}) {
      this.callbacks = callbacks; this.language = 'en-US'; this.state = 'stopped';
      this.wanted = false; this.destroyed = false; this.ended = false; this.sessionId = null;
      this.sequence = 0; this.interim = ''; this.source = null; this.starting = null; this.stopping = null;
      this.disconnectTimer = null; this.stopTimer = null; this.stopSent = false; this.fatalSent = false;
      this.end = new Promise(resolve => { this.resolveEnd = resolve; });
    }
    get listening() { return this.wanted; }
    get audioTrack() { return null; }
    emit(name, ...args) {
      if (this.destroyed) return;
      try { this.callbacks[name]?.(...args); } catch (error) { console.warn('Chrome helper callback:', error); }
    }
    status(state, message) {
      this.state = state;
      if (speechStatus) speechStatus = {...speechStatus, phase: state, recording: !this.ended, ...(state === 'listening' ? {connected: true, error: null} : {})};
      this.emit('onStatus', {state: state === 'waiting-permission' ? 'starting' : state, message, language: this.language, source: 'chrome-helper', microphoneHeld: state === 'listening', localOnly: false});
      renderChromeTools();
    }
    setInterim(text) {
      text = typeof text === 'string' ? text.trim() : '';
      if (text === this.interim) return;
      this.interim = text; this.emit('onInterim', text, {language: this.language});
    }
    preserveInterim(reason) {
      const text = this.interim; this.setInterim('');
      if (text) this.emit('onGap', {partialText: text, reason, language: this.language, message: 'The last phrase was not confirmed by Chrome.'});
    }
    sendStop() {
      if (this.stopSent || !this.sessionId || this.ended) return;
      this.stopSent = true;
      void shell()?.request('/api/chrome-speech/stop', {sessionId: this.sessionId}).catch(error => { speechUIError = error.message; renderChromeTools(); });
    }
    fail(code, message) {
      if (this.ended || this.fatalSent) return;
      this.fatalSent = true; this.wanted = false;
      speechUIError = message; this.preserveInterim(code); this.sendStop();
      this.emit('onError', {code, message, fatal: true, language: this.language});
      renderChromeTools();
    }
    finish() {
      if (this.ended) return;
      const unexpected = this.wanted && !this.fatalSent;
      this.wanted = false; this.preserveInterim('service-ended'); this.ended = true;
      clearTimeout(this.disconnectTimer); clearTimeout(this.stopTimer);
      this.disconnectTimer = null; this.stopTimer = null;
      this.source?.close(); this.source = null; remoteSpeech.delete(this);
      this.status('stopped', 'Chrome speech stopped.'); this.resolveEnd(true);
      if (unexpected) this.emit('onError', {code: 'helper-ended', message: 'Chrome stopped listening. Press Record to start again.', fatal: true, language: this.language});
    }
    receive(value) {
      if (this.ended || !value || value.sessionId !== this.sessionId || !Number.isSafeInteger(value.sequence) || value.sequence <= this.sequence) return;
      if (value.sequence !== this.sequence + 1) { this.fail('transcript-gap', 'The Chrome transcript connection missed a phrase. Stop and start recording again.'); if (value.type === 'end') this.finish(); return; }
      this.sequence = value.sequence;
      if (value.type === 'status') this.status(value.state || 'starting', value.message || '');
      else if (value.type === 'interim') this.setInterim(value.text);
      else if (value.type === 'final') {
        this.setInterim('');
        if (typeof value.text === 'string' && value.text.trim()) this.emit('onFinal', value.text.trim(), {language: this.language, interimFallback: value.interimFallback === true});
      } else if (value.type === 'gap') {
        const text = typeof value.text === 'string' ? value.text.trim() : this.interim; this.setInterim('');
        if (text) this.emit('onGap', {partialText: text, language: this.language, reason: value.code || 'recognition-restarted', message: value.message});
      } else if (value.type === 'error') {
        if (value.fatal) this.fail(value.code || 'chrome-error', value.message || 'Chrome speech stopped. Open the Chrome window and try again.');
        else this.emit('onError', {code: value.code || 'network', message: value.message || 'Chrome is reconnecting.', fatal: false, language: this.language});
      } else if (value.type === 'end') this.finish();
    }
    connect() {
      const source = new EventSource('/api/chrome-speech/events?sessionId=' + encodeURIComponent(this.sessionId) + '&after=0');
      this.source = source;
      source.addEventListener('speech', event => {
        try { this.receive(JSON.parse(event.data)); }
        catch { this.fail('invalid-event', 'Chrome sent an unreadable transcript event. Stop and start recording again.'); }
      });
      source.onopen = () => { clearTimeout(this.disconnectTimer); this.disconnectTimer = null; };
      source.onerror = () => {
        if (this.ended) return;
        if (this.wanted) this.status('reconnecting', 'Reconnecting to the Chrome transcript…');
        if (!this.disconnectTimer) this.disconnectTimer = setTimeout(() => {
          this.fail('helper-disconnected', 'The connection to Chrome was lost. Your received text was kept. Open Chrome and press Record again.'); this.finish();
        }, 8000);
      };
    }
    async start({localOnly = false, language = 'en-US'} = {}) {
      if (this.destroyed || this.ended) throw new Error('Chrome speech was closed. Start a new recording.');
      language = window.ChurchKitSpeechLanguages.normalizeLocale(language);
      if (localOnly !== false || !language) throw new Error('Choose online Chrome speech and a valid language locale, such as en-US or fr-FR.');
      if (this.wanted) return this.starting || true;
      this.language = language; this.wanted = true; remoteSpeech.add(this); speechUIError = '';
      this.status('starting', 'Opening Google Chrome. Allow its microphone if asked.');
      const task = (async () => {
        const result = await shell().request('/api/chrome-speech/start', {language, localOnly: false});
        if (typeof result?.sessionId !== 'string' || !result.sessionId) throw new Error('Chrome did not return a speech session.');
        this.sessionId = result.sessionId;
        if (this.destroyed || this.ended) {
          void shell().request('/api/chrome-speech/stop', {sessionId: this.sessionId}).catch(() => {}); return false;
        }
        this.connect(); return this.wanted;
      })();
      this.starting = task;
      try { return await task; }
      catch (error) { this.fail(error.code || 'chrome-start', error.message); this.finish(); throw error; }
      finally { if (this.starting === task) this.starting = null; }
    }
    async stop() {
      if (this.stopping) return this.stopping;
      this.wanted = false;
      const task = (async () => {
        await this.starting?.catch(() => {});
        if (this.ended) return true;
        if (!this.sessionId) { this.finish(); return true; }
        this.status('stopping', 'Saving the last Chrome phrase…'); this.sendStop();
        if (!this.ended) this.stopTimer = setTimeout(() => {
          this.fail('stop-timeout', 'Chrome did not confirm stopping. Received text was kept; open the Chrome window to check its microphone.'); this.finish();
        }, 8000);
        await this.end; return true;
      })();
      this.stopping = task;
      try { return await task; } finally { if (this.stopping === task) this.stopping = null; }
    }
    destroy() {
      if (this.destroyed) return;
      this.wanted = false; this.sendStop(); this.destroyed = true; this.finish();
    }
  }

  function installSpeechTransport() {
    if (speechInstalled || !usesChromeHelper() || !window.AutoChromeSpeech) return;
    const OriginalAutoChromeSpeech = window.AutoChromeSpeech;
    window.AutoChromeSpeech = class ChurchKitChromeSpeech extends OriginalAutoChromeSpeech {
      async acquireAudio() {
        this.emit('onStatus', {state: 'starting', language: this.language, source: 'chrome-helper', message: 'Opening the microphone in Google Chrome…'});
      }
      async open(epoch) {
        if (!this.wanted || this.destroyed || epoch !== this.epoch) return;
        const engine = new RemoteChromeSpeech({
          onInterim: (text, meta) => { if (this.engine === engine) { this.emit('onInterim', text, this.metadata(text, meta)); this.observe(text, false); } },
          onFinal: (text, meta) => { if (this.engine === engine) { this.emit('onFinal', text, this.metadata(text, meta)); this.observe(text, true); } },
          onStatus: status => { if (this.engine === engine) this.emit('onStatus', {...status, automatic: this.mode === 'auto'}); },
          onError: error => {
            if (this.engine !== engine) return;
            if (error.fatal) { this.wanted = false; this.epoch++; this.clearCandidate(); this.releaseAudio(); }
            this.emit('onError', error);
          },
          onGap: gap => { if (this.engine === engine) this.emit('onGap', {...gap, language: this.language, automatic: this.mode === 'auto'}); }
        });
        this.engine = engine;
        try { await engine.start({localOnly: false, language: this.language}); }
        catch (error) { if (this.engine === engine) { this.wanted = false; this.clearCandidate(); this.engine = null; } engine.destroy(); throw error; }
      }
    };
    speechInstalled = true;
  }

  function renderChromeTools() {
    const state = window.VerseCue?.state, panel = document.getElementById('churchkit-chrome-tools');
    if (!panel) return;
    panel.hidden = state?.speechProvider !== 'chrome';
    const current = [...remoteSpeech].find(value => !value.ended);
    const phase = current?.state || speechStatus?.phase;
    const message = speechUIError || (current ? (phase === 'listening' ? 'Listening in Google Chrome. You can minimise its window.' : phase === 'stopping' ? 'Saving the last recognised phrase…' : phase === 'reconnecting' ? 'Reconnecting to Google Chrome…' : 'Open the Chrome window and press Start if it asks for microphone access.') : chromeSpeechMessage());
    const status = document.getElementById('churchkit-chrome-status'); status.textContent = message; status.classList.toggle('error', !!speechUIError || !speechStatus?.available);
    document.getElementById('churchkit-open-chrome').disabled = speechUIBusy || !speechStatus?.available;
    document.getElementById('churchkit-check-chrome').disabled = speechUIBusy || !!current;
    const choose = document.getElementById('churchkit-choose-chrome'); choose.hidden = typeof shell()?.selectChromeExecutable !== 'function';
    choose.disabled = speechUIBusy || !!(state?.recording || state?.stopping || state?.nativeOperation);
    if (state?.speechProvider === 'chrome' && !state.recording && !state.stopping && !state.nativeOperation && !state.rebuilding && !state.nativeEngineReady) document.querySelector('#record-button span').textContent = 'Record';
    if (state?.speechProvider === 'chrome' && chromeSpeechSupported()) {
      const notice = document.getElementById('notice');
      if (notice && /Chrome speech recognition is unavailable|Google Chrome is not available/.test(notice.textContent)) { notice.textContent = ''; notice.hidden = true; }
    }
  }
  function installChromeTools() {
    if (!usesChromeHelper() || document.getElementById('churchkit-chrome-tools')) return;
    const style = document.createElement('style');
    style.textContent = '.churchkit-chrome-tools{margin:12px 0 18px;padding:15px;border:1px solid #444e54;border-radius:8px;background:#1b2227}.churchkit-chrome-tools p{font-size:14px;line-height:1.5;color:#c8d4dd;margin:0 0 12px}.churchkit-chrome-tools p.error{color:#ffb0a6}.churchkit-chrome-actions{display:flex;gap:9px;flex-wrap:wrap}.churchkit-chrome-actions button{min-height:38px;font-size:14px}.churchkit-chrome-tools[hidden]{display:none}'; document.head.append(style);
    const panel = document.createElement('section'); panel.id = 'churchkit-chrome-tools'; panel.className = 'churchkit-chrome-tools';
    const description = document.createElement('p'); description.textContent = 'Uses installed Google Chrome. On first use, allow microphone access in its window. Audio is sent to Chrome’s online speech service; internet is required.';
    const status = document.createElement('p'); status.id = 'churchkit-chrome-status'; status.setAttribute('role', 'status');
    const actions = document.createElement('div'); actions.className = 'churchkit-chrome-actions';
    const action = async (button, operation) => {
      if (speechUIBusy) return;
      speechUIBusy = true; speechUIError = ''; renderChromeTools();
      try { await operation(); await prepareChromeSpeech(); }
      catch (error) { speechUIError = error.message; }
      finally { speechUIBusy = false; renderChromeTools(); }
    };
    for (const [id, label, operation] of [
      ['churchkit-open-chrome', 'Open Chrome window', () => shell().request('/api/chrome-speech/open', {})],
      ['churchkit-choose-chrome', 'Choose Chrome…', () => shell().selectChromeExecutable()],
      ['churchkit-check-chrome', 'Check again', () => prepareChromeSpeech()]
    ]) {
      const button = document.createElement('button'); button.type = 'button'; button.id = id; button.className = 'small-button'; button.textContent = label;
      button.onclick = () => action(button, operation); actions.append(button);
    }
    panel.append(description, status, actions); document.getElementById('settings-provider-note')?.after(panel);
    const option = document.querySelector('#settings-speech-provider option[value="chrome"]');
    if (option) { option.disabled = false; option.textContent = 'Google Chrome · online'; }
    const hub = window.VerseCue?.state?.settingsHub;
    if (hub) { const renderProvider = hub.renderProvider; hub.renderProvider = function () { renderProvider.call(this); renderChromeTools(); }; }
    renderChromeTools();
  }

  async function readShared() {
    const host = shell();
    if (!host?.getSettings) throw new Error('Open VerseCue inside ChurchKit to use PresenterLink.');
    const settings = await host.getSettings();
    const pp = settings?.propresenter;
    if (!pp || typeof pp !== 'object') throw new Error('Configure PresenterLink in ChurchKit first.');
    const config = {
      host: pp.host || '127.0.0.1',
      port: pp.port || 1025,
      messageId: pp.scriptureMessageId || '',
      referenceToken: pp.referenceToken || 'Reference',
      verseToken: pp.verseToken || 'Verse'
    };
    shared = window.ProPresenterLink ? window.ProPresenterLink.normalizeConfig(config) : config;
    settingsFailure = '';
    return shared;
  }

  async function mergeSettings(saved = {}) {
    try {
      const config = await readShared();
      return {...saved, ...config, autoShow: saved?.autoShow === true, autoConnect: saved?.autoConnect !== false};
    } catch (error) {
      shared = null;
      settingsFailure = error.message;
      return {host: '127.0.0.1', port: 1025, messageId: '', referenceToken: 'Reference', verseToken: 'Verse', autoShow: false, autoConnect: false};
    }
  }

  function decorate(controls) {
    // One connection configuration lives in the shell. These fields remain for
    // compatibility with VerseCue's existing message validation and UI code.
    for (const id of ['host', 'port', 'message', 'reference-token', 'verse-token']) {
      const field = document.getElementById('propresenter-' + id);
      if (field) {
        field.disabled = true;
        field.title = 'Managed in ChurchKit PresenterLink';
      }
    }
    const intro = document.querySelector('.propresenter-intro');
    if (intro) intro.textContent = 'PresenterLink manages the connection and scripture Message for every ChurchKit module. Set scripture display options here.';
    const summary = document.getElementById('settings-presenter-summary');
    if (summary) summary.textContent = controls.connected ? 'Shared PresenterLink · connected' : 'Shared PresenterLink and scripture display';
  }

  function audienceSelection(card, fallback) {
    const value=card?.verseParts?.value||fallback;
    return {...value,label:card?.verseParts?.title?.textContent||value?.label||fallback?.label||''};
  }

  function updateAudienceControls() {
    const state=shell()?.getAudienceState?.()||{mode:'blank'};
    for(const button of document.querySelectorAll('.churchkit-audience-show'))button.disabled=audienceBusy||!!button.churchkitSelection?.().interim;
    const hide=document.getElementById('churchkit-hide-scripture');if(hide)hide.disabled=audienceBusy||state.mode!=='scripture';
    const status=document.getElementById('churchkit-audience-status');
    if(status){status.textContent=audienceError||(audienceBusy?'Updating the audience screen…':state.mode==='scripture'?'On the audience screen: '+state.reference:'Scripture is hidden. Choose Show on audience screen on a verse.');status.classList.toggle('error',!!audienceError);}
  }

  async function sendAudience(selection,hide=false) {
    if(audienceBusy)return;
    const host=shell();
    if(!host?.showScripture||!host?.hideScripture)return;
    audienceBusy=true;audienceError='';updateAudienceControls();
    try{
      if(hide)await host.hideScripture();
      else{
        if(!selection||selection.interim||!selection.label||!selection.text)throw new Error('Choose a completed verse with a reference and text.');
        const controls=window.VerseCue?.state?.proPresenter;
        const snapshot={...selection,label:String(selection.label),text:String(selection.text)};
        delete snapshot.projectionLabel;delete snapshot.projectionText;
        if(controls?.prepareSelection)Object.assign(snapshot,await controls.prepareSelection({...snapshot},{outputMode:controls.outputMode}));
        await host.showScripture({reference:snapshot.projectionLabel??snapshot.label,text:snapshot.projectionText??snapshot.text});
      }
      host.notify?.(hide?'Scripture hidden.':'Scripture shown on the audience screen.');
    }catch(error){audienceError=error.message;host.notify?.(error.message,true);}
    finally{audienceBusy=false;updateAudienceControls();}
  }

  function addAudienceButton(card,selection) {
    if(!shell()||card.querySelector('.churchkit-audience-show'))return;
    const button=document.createElement('button');button.type='button';button.className='small-button churchkit-audience-show';
    button.textContent='Show on audience screen';button.churchkitSelection=()=>audienceSelection(card,selection);
    button.onclick=()=>sendAudience(button.churchkitSelection());
    card.querySelector('.verse-actions')?.append(button);
    button.disabled=audienceBusy||!!selection.interim;
  }

  function installAudienceTools() {
    if(!shell()||document.getElementById('churchkit-audience-tools'))return;
    const style=document.createElement('style');style.textContent='.churchkit-audience-tools{margin:10px 0 16px;padding:12px 14px;border:1px solid #444e54;border-radius:8px;background:#1b2227;color:#eaf0f3}.churchkit-audience-tools p{font-size:13px;line-height:1.5;margin:0 0 9px;color:#c8d4dd}.churchkit-audience-tools p.error{color:#ffb0a6}.churchkit-audience-tools>div{display:flex;gap:10px;flex-wrap:wrap}.churchkit-audience-tools .small-button{font-size:12px;min-height:34px}.verse-actions .churchkit-audience-show{flex-basis:100%;font-size:12px;min-height:34px;padding:7px 10px;margin-top:6px;border:1px solid #849b76;background:#2a3925;color:#e9f1e3;white-space:normal}.verse-actions .churchkit-audience-show:hover:not(:disabled){background:#364c2e}';document.head.append(style);
    const tools=document.createElement('section');tools.id='churchkit-audience-tools';tools.className='churchkit-audience-tools';tools.setAttribute('aria-label','ChurchKit audience screen');
    const status=document.createElement('p');status.id='churchkit-audience-status';status.setAttribute('role','status');
    const actions=document.createElement('div'),hide=document.createElement('button'),edit=document.createElement('button');
    hide.id='churchkit-hide-scripture';hide.type='button';hide.className='small-button';hide.textContent='Hide scripture';hide.onclick=()=>sendAudience(null,true);
    edit.type='button';edit.className='small-button';edit.textContent='Edit scripture screen';edit.onclick=()=>tell({type:'churchkit:navigate',view:'layouts',mode:'scripture'});
    actions.append(hide,edit);tools.append(status,actions);document.getElementById('cue-list')?.before(tools);updateAudienceControls();
  }

  function installTransport() {
    installSpeechTransport();
    if (installed || !window.ProPresenterLink || !window.ProPresenterControls) return;
    installed = true;
    const Client = window.ProPresenterLink.Client;
    // Bypass the original browser-to-ProPresenter fetch layer without changing
    // the browser Parakeet host, model fetching, microphone or Bible engine.
    Client.prototype._request = async function (config, path, {method = 'GET', body, json = false, output = false} = {}) {
      const host = shell();
      if (!host?.request) throw new Error('PresenterLink is available when VerseCue is opened inside ChurchKit.');
      if (!shared || config.host !== shared.host || Number(config.port) !== Number(shared.port)) {
        throw new Error('PresenterLink settings changed. Reconnect before sending scripture.');
      }
      let response;
      try {
        response = await host.request('/api/pp/request', {method, path, ...(body === undefined ? {} : {body})}, 'POST');
      } catch (error) {
        // The server carries this flag for requests whose outcome is uncertain.
        // If an older shell loses it, treating a send as uncertain is safer than
        // silently retrying output which could already be on the congregation screen.
        if (output && error.possiblyApplied === undefined) error.possiblyApplied = true;
        throw error;
      }
      if (!response || !Number.isInteger(response.status) || response.status < 200 || response.status >= 300) {
        const error = new Error('ProPresenter did not acknowledge this request. Check PresenterLink.');
        error.possiblyApplied = output;
        throw error;
      }
      if (!json) return null;
      if (typeof response.body !== 'string') return response.body;
      try { return JSON.parse(response.body); }
      catch { throw new Error('ProPresenter returned an unreadable response. Check the configured address and port.'); }
    };

    const proto = window.ProPresenterControls.prototype;
    const attach = proto.attach;
    proto.attach = function(card,selection){attach.call(this,card,selection);addAudienceButton(card,selection);};
    const render = proto.render;
    proto.render = function () { render.call(this); decorate(this); };
    proto.readConfig = function () {
      if (!shared) throw new Error(settingsFailure || 'Configure PresenterLink in ChurchKit first.');
      return window.ProPresenterLink.normalizeConfig(shared);
    };
    const connect = proto.connect;
    proto.connect = async function (options = {}) {
      try {
        await readShared();
        if (!shared.messageId) {
          this.invalidateAuto();
          this.connected = false;
          this.setStatus('Choose the scripture Message in PresenterLink, then reconnect here.', 'error');
          return false;
        }
      } catch (error) {
        this.setStatus(error.message, 'error');
        return false;
      }
      return connect.call(this, options);
    };
    const clear = proto.clear;
    proto.clear = async function () {
      const result = await clear.call(this);
      if (result) tell({type: 'churchkit:verse-cleared'});
      return result;
    };
  }

  async function refreshConnection() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const controls = window.VerseCue?.state?.proPresenter;
      if (!controls) return;
      controls.invalidateAuto();
      // Let an in-flight send settle before changing its connection snapshot.
      if (controls.busy) {
        setTimeout(refreshConnection, 300);
        return;
      }
      const previous = {
        autoShow: controls.autoShow,
        autoConnect: controls.autoConnect,
        autoAccuracy: controls.autoAccuracy,
        outputMode: controls.outputMode,
        lastOutput: controls.live && controls.outputConfig ? {...controls.live, config: {...controls.outputConfig}} : null
      };
      controls.disconnect();
      controls.load(await mergeSettings(previous));
      controls.autoConnectStarted = false;
      if (shared?.messageId && controls.autoConnect) await controls.startAutoConnect();
    })();
    try { await refreshing; } finally { refreshing = null; }
  }

  function onShown(selection, info = {}) {
    tell({
      type: 'churchkit:verse-output',
      reference: selection.projectionLabel ?? selection.label,
      text: selection.projectionText ?? selection.text,
      automatic: !!info.automatic
    });
  }

  function ready() {
    installAudienceTools();
    const controls = window.VerseCue?.state?.proPresenter;
    if (controls) decorate(controls);
    const intro = document.querySelector('.propresenter-intro');
    if (intro && !document.getElementById('churchkit-presenter-settings')) {
      const button = document.createElement('button');
      button.id = 'churchkit-presenter-settings';
      button.className = 'small-button churchkit-link';
      button.type = 'button';
      button.textContent = 'Open PresenterLink';
      button.onclick = () => open('presenter');
      intro.after(button);
    }
    const mediaButton = document.getElementById('media-button');
    if (mediaButton) {
      mediaButton.innerHTML = '<span>MediaCue<small>Download and prepare media in ChurchKit</small></span><span aria-hidden="true">↗</span>';
      mediaButton.onclick = () => open('media');
    }
    installChromeTools();
    const report = () => {
      const state = window.VerseCue?.state;
      if (!state) return;
      const value = {type: 'churchkit:verse-status', recording: !!(state.recording || state.stopping), model: state.speechModel || state.speechModelId || '', indexReady: !!state.indexReady};
      const key = JSON.stringify(value);
      if (key !== statusKey) { statusKey = key; tell(value); }
      updateAudienceControls();
    };
    report();
    setInterval(report, 1500);
    tell({type: 'churchkit:verse-ready'});
  }

  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.origin !== location.origin) return;
    if (event.data?.type === 'churchkit:settings-changed') void refreshConnection();
    if (event.data?.type === 'churchkit:audience-state')updateAudienceControls();
  });
  window.addEventListener('pagehide', () => { for (const speech of [...remoteSpeech]) speech.destroy(); });
  window.ChurchKitVerseBridge = Object.freeze({installTransport, mergeSettings, onShown, ready, refreshConnection,isAudienceBusy:()=>audienceBusy,
    usesChromeHelper, chromeSpeechSupported, chromeSpeechMessage, prepareChromeSpeech, isSpeechBusy:()=>remoteSpeech.size>0});
})();
