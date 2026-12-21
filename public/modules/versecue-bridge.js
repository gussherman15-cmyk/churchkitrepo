/* ChurchKit adapter. The supplied VerseCue engine remains the source of truth. */
(() => {
  'use strict';
  let installed = false;
  let statusKey = '';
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

  // Keep the existing cue matching, automatic queue and translation logic,
  // but publish every verse through the ChurchKit layout renderer only.
  async function mergeSettings(saved = {}) {
    return {autoShow: saved?.autoShow === true, autoAccuracy: saved?.autoAccuracy,
      outputMode: saved?.outputMode, autoConnect: false};
  }
  function audienceState() { return shell()?.getAudienceState?.() || {mode:'blank'}; }
  function matchesAudience(selection) {
    const state = audienceState();
    return !!selection && state.mode === 'scripture' &&
      state.reference === String(selection.projectionLabel ?? selection.label).trim() &&
      state.text === String(selection.projectionText ?? selection.text).trim();
  }
  function decorate(controls) {
    for (const selector of ['.propresenter-address','.propresenter-connect-setting',
      '.propresenter-message-field','.propresenter-details','#propresenter-disconnect']) {
      const node = document.querySelector(selector);
      if (node) node.style.display = 'none';
    }
    const heading = document.querySelector('#propresenter-dialog .dialog-heading h2');
    if (heading) heading.textContent = 'Scripture display';
    const intro = document.querySelector('.propresenter-intro');
    if (intro) intro.textContent = 'Show and Auto-show both use your saved ChurchKit Scripture layout. No ProPresenter Message is needed.';
    const button = document.getElementById('propresenter-button');
    const title = button?.querySelector('span')?.firstChild;
    if (title) title.nodeValue = 'Scripture display';
    if (button) {button.title = 'Scripture display settings';button.setAttribute('aria-label','Scripture display settings');}
    const summary = document.getElementById('settings-presenter-summary');
    if (summary) summary.textContent = 'Saved layout · automatic projection';
    const clear = document.getElementById('propresenter-clear-live');
    if (clear) clear.setAttribute('aria-label','Hide scripture and pause Auto-show');
  }
  function updateAudienceControls() {
    const state = audienceState(), controls = window.VerseCue?.state?.proPresenter;
    const hide = document.getElementById('churchkit-hide-scripture');
    if (hide) hide.disabled = !controls?.canClear() || !!controls.clearQueued || (controls.busy && controls.operation !== 'show');
    const status = document.getElementById('churchkit-audience-status');
    if (status) status.textContent = controls?.busy ? 'Updating the audience screen…' :
      state.mode === 'scripture' ? 'On the audience screen: '+state.reference :
      'Scripture is hidden. Choose Show on a verse, or enable Auto-show.';
  }
  function installAudienceTools() {
    if (!shell() || document.getElementById('churchkit-audience-tools')) return;
    const style=document.createElement('style');
    style.textContent='.churchkit-audience-tools{margin:10px 0 16px;padding:12px 14px;border:1px solid #444e54;border-radius:8px;background:#1b2227;color:#eaf0f3}.churchkit-audience-tools p{font-size:13px;line-height:1.5;margin:0 0 9px;color:#c8d4dd}.churchkit-audience-tools>div{display:flex;gap:10px;flex-wrap:wrap}.churchkit-audience-tools .small-button{font-size:12px;min-height:34px}';
    document.head.append(style);
    const tools=document.createElement('section'),status=document.createElement('p');
    tools.id='churchkit-audience-tools';tools.className='churchkit-audience-tools';tools.setAttribute('aria-label','ChurchKit audience screen');
    status.id='churchkit-audience-status';status.setAttribute('role','status');
    const actions=document.createElement('div'),hide=document.createElement('button'),edit=document.createElement('button');
    hide.id='churchkit-hide-scripture';hide.type='button';hide.className='small-button';hide.textContent='Hide scripture';
    hide.title='Hide scripture and pause Auto-show';hide.onclick=()=>window.VerseCue?.state?.proPresenter?.clear();
    edit.type='button';edit.className='small-button';edit.textContent='Edit scripture screen';
    edit.onclick=()=>tell({type:'churchkit:navigate',view:'layouts',mode:'scripture'});
    actions.append(hide,edit);tools.append(status,actions);document.getElementById('cue-list')?.before(tools);
    updateAudienceControls();
  }

  function installTransport() {
    installSpeechTransport();
    if (installed || !shell() || !window.ProPresenterControls) return;
    installed=true;
    const Base=window.ProPresenterControls;
    window.ProPresenterControls=class ChurchKitScriptureControls extends Base {
      load(saved) {
        this.connected=!this.selectionError();this.live=null;this.outputConfig=null;this.uncertain=false;
        super.load({...saved,lastOutput:null,lastError:'',autoConnect:false});
        this.setStatus(this.readyMessage(),this.connected?'connected':'error');
      }
      persist() {
        const value={autoShow:this.autoShow,autoAccuracy:this.autoAccuracy,outputMode:this.outputMode};
        this.saveChain=this.saveChain.catch(()=>{}).then(()=>this.saveSettings(value))
          .catch(()=>this.setStatus('Scripture display settings could not be saved.','error'));
        return this.saveChain;
      }
      selectionError() {return shell()?.showScripture && shell()?.hideScripture?'':'Open VerseCue inside ChurchKit.';}
      readyMessage() {return this.autoShow?'New verses appear on your saved layout automatically.':'Choose a verse and click Show.';}
      async startAutoConnect() {return !this.selectionError();}
      async connect() {this.connected=!this.selectionError();this.setStatus(this.selectionError()||this.readyMessage(),this.connected?'connected':'error');return this.connected;}
      async checkOutput() {return !this.selectionError();}
      async resumeAuto() {if(!this.busy){this.outputError='';this.setAutoShow(true);}}
      renderButton(button) {
        super.renderButton(button);
        button.title=button.dataset.interim==='true'?'Wait for the completed phrase':this.selectionError()||'Show on the audience screen';
        button.setAttribute('aria-label',(button.getAttribute('aria-label')||'Show verse').replace(/ in ProPresenter$/,' on the audience screen'));
        button.setAttribute('aria-pressed',String(matchesAudience(this.live)&&button.dataset.outputKey===this.outputKey(this.live)));
      }
      render() {
        if(!this.busy&&this.live&&!matchesAudience(this.live))this.live=null;
        super.render();decorate(this);updateAudienceControls();
      }
      canClear() {return !!shell()?.hideScripture&&(audienceState().mode==='scripture'||this.operation==='show');}
      async show(selection,{automatic=false,ticket=null,revision=null}={}) {
        if(this.busy||!selection||selection.interim||this.selectionError())return false;
        if(automatic&&!this.validAutoTicket(ticket))return false;
        if(!automatic)this.invalidateAuto();
        const outputMode=this.outputMode,snapshot={...selection,label:String(selection.label),text:String(selection.text),projectionMode:outputMode};
        delete snapshot.projectionLabel;delete snapshot.projectionText;delete snapshot.projectionTranslations;
        const outputRevision=Number.isInteger(revision)?revision:++this.outputRevision;
        if(outputRevision>=this.outputRevision)this.passageIntent={...snapshot,outputRevision};
        try{this.onSelected({...snapshot},{automatic,ticket,revision:outputRevision});}catch(error){console.warn('Passage selection:',error.message);}
        this.busy=true;this.operation='show';this.setStatus('Preparing '+snapshot.label+'…');
        try{
          Object.assign(snapshot,await this.prepareSelection({...snapshot},{outputMode}));
          if(this.clearQueued||(automatic&&!this.validAutoTicket(ticket)))return false;
          if(automatic&&matchesAudience(snapshot)){this.live=snapshot;return true;}
          const result=await shell().showScripture({reference:snapshot.projectionLabel??snapshot.label,text:snapshot.projectionText??snapshot.text});
          this.live=snapshot;this.uncertain=false;this.blockedAuto='';this.outputError='';
          this.setStatus('Showing '+snapshot.label+'.','connected');
          try{this.onShown({...snapshot},{automatic,ticket,revision:outputRevision,warning:result?.legacyWarning});}catch(error){console.warn('Passage update:',error.message);}
          return true;
        }catch(error){
          this.reportOutputError(error.message+' Automatic sending is waiting; the Auto-show setting is unchanged.');return false;
        }finally{this.finishOperation();}
      }
      async clear() {
        this.setAutoShow(false);
        if(this.busy){
          if(this.operation==='show'){this.clearQueued=true;this.setStatus('Hiding after the current screen change…');}
          return false;
        }
        if(audienceState().mode!=='scripture')return false;
        this.busy=true;this.operation='clear';this.setStatus('Hiding scripture…');
        try{
          await shell().hideScripture();this.live=null;this.uncertain=false;this.outputError='';
          this.setStatus('Scripture hidden. Auto-show is paused.','connected');tell({type:'churchkit:verse-cleared'});return true;
        }catch(error){this.reportOutputError(error.message);return false;}
        finally{this.finishOperation();}
      }
    };
  }
  // PresenterLink election configuration does not reset scripture or Auto-show.
  async function refreshConnection() {}
  function onShown(selection,info={}) {
    tell({type:'churchkit:verse-output',reference:selection.projectionLabel??selection.label,automatic:!!info.automatic,warning:info.warning});
  }

  // The offline host constructs window.BrowserAudioCapture for each recording.
  // Supply 16 kHz samples to the existing VoiceSegmenter without changing model,
  // language, phrase flushing, transcript storage or the Chrome helper.
  function installSharedInput() {
    const audio = shell()?.nativeAudio;
    const BrowserCapture = window.BrowserAudioCapture;
    if (!audio || !BrowserCapture || !window.VoiceSegmenter) return;
    window.BrowserAudioCapture = class SharedInput extends BrowserCapture {
      async prepare(generation, deviceId) {
        const current = () => this.wanted && !this.destroyed && this.generation === generation;
        try {
          const choice = await audio.acquire();
          if (!current()) { choice?.release(); return false; }
          if (!choice) return super.prepare(generation, deviceId);
          this.choice = choice;
          this.controller = new AbortController();
          this.status('starting', 'Opening the shared Windows input…');
          const response = await fetch('/api/native/verse', {
            method: 'POST', signal: this.controller.signal,
            headers: {'Content-Type':'application/json', 'X-ChurchKit-Client':'1'},
            body: JSON.stringify({deviceId:choice.deviceId})
          });
          if (!response.ok) throw Error((await response.json()).error || 'Could not start Windows audio.');
          if (response.headers.get('X-ChurchKit-Format') !== 's16le-16000-mono') throw Error('Unexpected Windows audio format.');
          if (!current()) return false;
          this.segmenter = new window.VoiceSegmenter(this.callbacks, this.options);
          this.status('listening', 'Listening on the shared Windows input');
          void this.consumeStream(response.body.getReader(), current);
          return true;
        } catch (error) {
          if (!current()) return false;
          this.wanted = false;
          await this.release();
          throw error;
        }
      }

      async consumeStream(reader, current) {
        let low = -1;
        try {
          while (current()) {
            const {done, value} = await reader.read();
            if (!current()) return;
            if (done) throw Error('The Windows audio input closed.');
            // Network read boundaries can split even a single PCM sample.
            const samples = new Float32Array(Math.floor((value.length + (low >= 0 ? 1 : 0)) / 2));
            let at = 0;
            for (const byte of value) {
              if (low < 0) low = byte;
              else {
                samples[at++] = ((low | (byte << 8)) << 16 >> 16) / 32768;
                low = -1;
              }
            }
            this.segmenter.feed(samples);
          }
        } catch (error) {
          if (current()) this.fail(Error('Windows audio stopped. Check the device in AudioCue. ' + error.message));
        } finally {
          reader.releaseLock();
        }
      }

      async release() {
        this.controller?.abort();
        this.controller = null;
        this.choice?.release();
        this.choice = null;
        await super.release();
      }
    };
  }

  function ready() {
    installSharedInput();
    installAudienceTools();
    const controls = window.VerseCue?.state?.proPresenter;
    if (controls) decorate(controls);
    const hub=window.VerseCue?.state?.settingsHub;
    if(hub&&controls){const openSettings=hub.open;hub.open=function(...args){const result=openSettings.apply(this,args);decorate(controls);return result;};}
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
    if (event.data?.type === 'churchkit:audience-state') {window.VerseCue?.state?.proPresenter?.render();updateAudienceControls();}
  });
  window.addEventListener('pagehide', () => { for (const speech of [...remoteSpeech]) speech.destroy(); });
  window.ChurchKitVerseBridge = Object.freeze({installTransport, mergeSettings, onShown, ready, refreshConnection,isAudienceBusy:()=>!!window.VerseCue?.state?.proPresenter?.busy,
    usesChromeHelper, chromeSpeechSupported, chromeSpeechMessage, prepareChromeSpeech, isSpeechBusy:()=>remoteSpeech.size>0});
})();
