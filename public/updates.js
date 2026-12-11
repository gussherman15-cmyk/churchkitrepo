/* The desktop process owns package verification, staging, and installation. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  let status = null, currentVersion = '0.4.0', busy = '', errorText = '', settingsDirty = false, loading = null;
  let announcedVersion = '';
  const desktop = () => window.churchkitDesktop;
  const supported = () => status ? status.supported === true : typeof desktop()?.getUpdateStatus === 'function';
  const prepared = () => status?.prepared || status?.staged || null;
  const stagedId = value => value?.stagedId || value?.id || '';
  const versionOf = value => value?.version || value?.targetVersion || '';
  const text = (id, value) => { $(id).textContent = value || ''; };
  const bytes = value => {
    if (!Number.isFinite(value) || value < 0) return 'Size unavailable';
    if (value < 1024 * 1024) return Math.max(1, Math.round(value / 1024)).toLocaleString() + ' KB';
    return (value / (1024 * 1024)).toLocaleString(undefined, {maximumFractionDigits: 1}) + ' MB';
  };
  const notes = value => Array.isArray(value) ? value.join('\n') : String(value || 'No release notes were included.');
  const date = value => {
    if (!value) return '';
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? '' : parsed.toLocaleDateString(undefined, {year: 'numeric', month: 'short', day: 'numeric'});
  };
  function setVersion(value) {
    if (typeof value === 'string' && value) currentVersion = value;
    document.querySelectorAll('[data-app-version]').forEach(el => { el.textContent = currentVersion; });
    text('update-current-version', 'Current version ' + currentVersion);
  }
  function normalizeRepository(value) {
    const input = String(value || '').trim();
    if (/^https:\/\/github\.com\//i.test(input)) {
      const url = new URL(input);
      return url.pathname.split('/').filter(Boolean).slice(0, 2).join('/').replace(/\.git$/i, '');
    }
    return input.replace(/\/+$/, '').replace(/\.git$/i, '');
  }
  function render() {
    const allowed = supported(), selected = prepared(), online = status?.online || {status: 'not-configured'};
    const repository = status?.settings?.repository || '';
    const rollback = status?.rollback || {available: false};
    setVersion(status?.currentVersion || currentVersion);
    if (!settingsDirty) {
      $('update-repository').value = repository;
      $('update-auto-check').checked = status?.settings?.autoCheck === true;
    }
    let message;
    if (busy) message = busy;
    else if (!allowed) message = status?.unavailableReason || 'Open the Windows app to install updates.';
    else if (selected) message = 'ChurchKit ' + versionOf(selected) + ' is ready to install.';
    else if (online.status === 'checking') message = 'Checking GitHub Releases…';
    else if (online.status === 'available') message = 'ChurchKit ' + online.version + ' is available.';
    else if (online.status === 'current') message = 'ChurchKit is up to date.';
    else if (online.status === 'error') message = 'The update check could not finish.';
    else message = repository ? 'Updates are checked from ' + repository + '.' : 'Choose a downloaded update, or add a GitHub repository below.';
    text('update-status', message);
    text('update-config-help', settingsDirty ? 'Save your changes before checking for updates.' : repository ? 'Use the public GitHub repository that publishes your ChurchKit releases.' : 'Enter the public repository that publishes your ChurchKit releases.');
    const lastChecked = date(online.lastChecked);
    text('update-last-checked', lastChecked ? 'Last checked ' + lastChecked : '');
    $('update-last-checked').hidden = !lastChecked;

    const showOnline = online.status === 'available' && (!selected || versionOf(selected) !== online.version);
    $('update-online').hidden = !showOnline;
    text('update-online-title', 'ChurchKit ' + (online.version || '') + ' is available');
    text('update-online-size', bytes(online.downloadBytes));
    text('update-online-notes', notes(online.releaseNotes));

    $('update-review').hidden = !selected;
    if (selected) {
      text('update-target-version', 'Install ChurchKit ' + versionOf(selected));
      text('update-file-name', selected.fileName || selected.filename || 'ChurchKit update');
      text('update-size', bytes(selected.packageBytes));
      text('update-release-date', date(selected.releasedAt || selected.publishedAt));
      $('update-release-date').hidden = !$('update-release-date').textContent;
      text('update-notes', notes(selected.releaseNotes));
      text('update-verification', selected.installable === false ? 'Update unavailable' : 'Verified update');
      text('update-install-help', selected.unavailableReason || 'ChurchKit will save your work and restart. The current app version is kept for recovery.');
    }

    const result = status?.lastResult;
    let resultMessage = result?.message || '';
    if (!resultMessage && result?.action === 'installed') resultMessage = 'Installed ChurchKit ' + result.version + '.';
    if (!resultMessage && result?.action === 'rolledBack') resultMessage = 'Restored ChurchKit ' + result.version + '.';
    if (!resultMessage && result?.action === 'failed') resultMessage = 'The last update did not complete. The previous app version was kept.';
    text('update-last-result', resultMessage);
    $('update-last-result').hidden = !resultMessage;
    text('update-rollback-version', rollback.available ? 'Previous version available: ' + rollback.version : rollback.unavailableReason || 'No previous app version is available yet.');
    $('restore-update').hidden = !rollback.available;
    text('restore-update', rollback.version ? 'Restore ' + rollback.version + ' and restart' : 'Restore previous version');

    const shownError = errorText || (online.status === 'error' ? online.error : '') || '';
    text('update-error', shownError);
    $('update-error').hidden = !shownError;
    $('updates-panel').setAttribute('aria-busy', String(Boolean(busy)));
    $('update-repository').disabled = !allowed || Boolean(busy);
    $('update-auto-check').disabled = !allowed || Boolean(busy) || !$('update-repository').value.trim();
    $('save-update-settings').disabled = !allowed || Boolean(busy) || !settingsDirty;
    $('check-updates').disabled = !allowed || Boolean(busy) || !repository || settingsDirty;
    $('download-update').disabled = !allowed || Boolean(busy) || !showOnline || settingsDirty;
    $('choose-update').disabled = !allowed || Boolean(busy);
    $('install-update').disabled = !allowed || Boolean(busy) || !stagedId(selected) || selected?.installable === false;
    $('discard-update').disabled = !allowed || Boolean(busy) || !stagedId(selected);
    $('restore-update').disabled = !allowed || Boolean(busy) || !rollback.available;
  }
  function receive(value) {
    if (!value || typeof value !== 'object') return;
    status = value;
    render();
    if (value.online?.status === 'available' && value.settings?.autoCheck && value.online.version !== announcedVersion && !document.getElementById('view-settings')?.classList.contains('active')) {
      announcedVersion = value.online.version;
      window.ChurchKitBridge?.notify?.('ChurchKit ' + value.online.version + ' is available. Open Settings to update.');
    }
  }
  async function readStatus() {
    if (typeof desktop()?.getUpdateStatus !== 'function') { render(); return; }
    if (loading) return loading;
    loading = (async () => { receive(await desktop().getUpdateStatus()); })();
    try { await loading; } finally { loading = null; }
  }
  async function acceptResult(value) {
    if (value?.cancelled) return;
    if (value && ('supported' in value || 'prepared' in value || 'online' in value)) receive(value);
    else if (value && stagedId(value) && value.installable !== undefined) receive({...status, prepared: value});
    else await readStatus();
  }
  async function action(message, operation, {restart = false} = {}) {
    if (busy) return;
    errorText = ''; busy = message; render();
    try {
      const value = await operation();
      if (restart && !value?.cancelled) {
        busy = 'Restarting ChurchKit…'; render(); return;
      }
      await acceptResult(value);
    } catch (error) {
      window.ChurchKitCancelUpdate?.();
      errorText = error?.message || 'The update action could not finish.';
      try { await readStatus(); } catch {}
    }
    busy = ''; render();
  }
  $('update-settings-form').addEventListener('input', () => { settingsDirty = true; errorText = ''; render(); });
  $('update-settings-form').addEventListener('submit', event => {
    event.preventDefault();
    void action('Saving update settings…', async () => {
      const repository = normalizeRepository($('update-repository').value);
      if (repository && !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error('Enter a GitHub repository as owner/repository, or paste its GitHub address.');
      const value = await desktop().configureUpdates({repository, autoCheck: Boolean(repository) && $('update-auto-check').checked});
      settingsDirty = false;
      return value;
    });
  });
  $('check-updates').addEventListener('click', () => { void action('Checking GitHub Releases…', () => desktop().checkForUpdates()); });
  $('download-update').addEventListener('click', () => { void action('Downloading and verifying the update…', () => desktop().downloadUpdate()); });
  $('choose-update').addEventListener('click', () => { void action('Choose a ChurchKit update file…', () => desktop().chooseUpdate()); });
  $('discard-update').addEventListener('click', () => { void action('Removing the selected update…', () => desktop().discardUpdate(stagedId(prepared()))); });
  $('install-update').addEventListener('click', () => {
    const id = stagedId(prepared());
    if (id) void action('Saving your work and preparing to restart…', () => desktop().installUpdate(id), {restart: true});
  });
  $('restore-update').addEventListener('click', () => { void action('Saving your work and preparing to restore the previous version…', () => desktop().rollbackUpdate(), {restart: true}); });
  window.ChurchKitUpdates = Object.freeze({
    setVersion,
    open: async () => {
      try { await readStatus(); } catch (error) { errorText = error?.message || 'Update information could not be read.'; render(); }
    }
  });
  desktop()?.onUpdateStatus?.(receive);
  render();
})();
