/* ChurchKit adapter. The supplied VerseCue engine remains the source of truth. */
(() => {
  'use strict';
  let installed = false;
  let shared = null;
  let settingsFailure = '';
  let refreshing = null;
  let statusKey = '';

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

  function installTransport() {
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
    // Google's Chrome speech service is not licensed to Electron. The supplied
    // local Parakeet engine is available in the desktop app instead.
    if (/Electron\//i.test(navigator.userAgent)) {
      const option = document.querySelector('#settings-speech-provider option[value="chrome"]');
      if (option) {
        option.disabled = true;
        option.textContent = 'Chrome online speech · browser only';
      }
    }
    const report = () => {
      const state = window.VerseCue?.state;
      if (!state) return;
      const value = {type: 'churchkit:verse-status', recording: !!(state.recording || state.stopping), model: state.speechModel || state.speechModelId || '', indexReady: !!state.indexReady};
      const key = JSON.stringify(value);
      if (key !== statusKey) { statusKey = key; tell(value); }
    };
    report();
    setInterval(report, 1500);
    tell({type: 'churchkit:verse-ready'});
  }

  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.origin !== location.origin) return;
    if (event.data?.type === 'churchkit:settings-changed') void refreshConnection();
  });
  window.ChurchKitVerseBridge = Object.freeze({installTransport, mergeSettings, onShown, ready, refreshConnection});
})();
