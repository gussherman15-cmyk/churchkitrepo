"use strict";
const query = new URLSearchParams(location.search);
const exporting = query.has('export'), preview = query.has('preview') && window.parent !== window;
const PAGE_DURATION = 10000, POLL_DELAY = 500;
const renderer = window.ChurchKitScreenRenderer.create(document.getElementById('output'));
let resolveReady, latest = null, pageStarted = Date.now(), paintedPage = -1, cycleKey = '', lastId = null;
let previewActive = false, previewTimer = null, pageTimer = null, pollTimer = null, polling = false, fetching = false, firstSnapshotTimer = null;
let stream = null, streamConnected = false;
let snapshotSerial = 0;
window.ChurchKitOutputReady = new Promise(resolve => { resolveReady = resolve; });
if (exporting) document.documentElement.classList.add('export');

function scaleStage() {
  const viewport = document.getElementById('output-viewport');
  const scale = Math.min(viewport.clientWidth / ChurchKitLayouts.WIDTH, viewport.clientHeight / ChurchKitLayouts.HEIGHT);
  document.getElementById('output').style.transform = 'translate(-50%,-50%) scale(' + scale + ')';
}
new ResizeObserver(scaleStage).observe(document.getElementById('output-viewport'));
scaleStage(); renderer.render({mode: 'blank'}, {animate: false});

function acceptSnapshot(value) {
  if (!value || !['blank', 'counting', 'results', 'scripture'].includes(value.mode)) return false;
  if (value.id && value.id === latest?.id && value.mode === latest.mode && value.layoutRevision === latest.layoutRevision && (!value.layout || latest.layout)) return false;
  const next = {...value};
  if (!next.layout && latest?.mode === next.mode && latest?.layoutRevision === next.layoutRevision) next.layout = latest.layout;
  // Count changes and candidate reordering do not restart the page clock.
  const nextCycle = [next.mode, next.sessionType || '', next.sessionTitle || ''].join('\u0000');
  if (cycleKey !== nextCycle) { cycleKey = nextCycle; pageStarted = Date.now(); paintedPage = -1; }
  latest = next; lastId = next.id || null; snapshotSerial++;
  clearTimeout(firstSnapshotTimer); firstSnapshotTimer = null;
  return true;
}
function currentPage() {
  const pages = ChurchKitLayouts.pageCount(latest, latest?.layout);
  return exporting ? 0 : Math.floor((Date.now() - pageStarted) / PAGE_DURATION) % pages;
}
function paintCurrent() {
  if (!latest) return;
  const page = currentPage();
  renderer.render(latest, {layout: latest.layout, page, animate: !exporting && page === paintedPage});
  paintedPage = page;
  renderer.whenReady().then(() => resolveReady(true)).catch(() => {});
}
function schedulePages() {
  clearTimeout(pageTimer); pageTimer = null;
  if (preview || exporting || !latest || ChurchKitLayouts.pageCount(latest, latest.layout) <= 1) return;
  const remaining = PAGE_DURATION - (Date.now() - pageStarted) % PAGE_DURATION;
  pageTimer = setTimeout(() => { paintCurrent(); schedulePages(); }, Math.max(25, remaining));
}
function updatePreview() {
  clearTimeout(previewTimer); previewTimer = null;
  if (!previewActive || document.hidden || !latest) return;
  paintCurrent();
  if (ChurchKitLayouts.pageCount(latest, latest.layout) > 1) {
    const remaining = PAGE_DURATION - (Date.now() - pageStarted) % PAGE_DURATION;
    previewTimer = setTimeout(updatePreview, Math.max(25, remaining));
  }
}
function displaySnapshot(value) {
  if (!acceptSnapshot(value)) return;
  if (preview) updatePreview(); else { paintCurrent(); schedulePages(); }
}
window.ChurchKitRenderExport = async (snapshot, page = 0) => {
  renderer.render(snapshot, {layout: snapshot?.layout, page, animate: false});
  return renderer.whenReady();
};

async function refresh() {
  if (fetching) return;
  fetching = true;
  const startedAtSerial = snapshotSerial;
  try {
    const address = '/api/output' + (lastId ? '?since=' + encodeURIComponent(lastId) : '');
    const response = await fetch(address, {cache: 'no-store'});
    if (response.status !== 304) {
      if (!response.ok) throw new Error('Output unavailable');
      const value = await response.json();
      if (snapshotSerial === startedAtSerial) displaySnapshot(value);
    }
  } catch { /* Preserve the last public frame during a temporary connection loss. */ }
  finally {
    fetching = false;
    if (polling && !exporting) { clearTimeout(pollTimer); pollTimer = setTimeout(refresh, POLL_DELAY); }
  }
}
function startPolling() {
  if (polling) return;
  polling = true; clearTimeout(pollTimer); pollTimer = null; void refresh();
}
function stopPolling() { polling = false; clearTimeout(pollTimer); pollTimer = null; }
function openStream() {
  if (typeof EventSource !== 'function') { startPolling(); return; }
  stream = new EventSource('/api/output/events');
  const receive = event => {
    try { const value = JSON.parse(event.data); if (!['blank', 'counting', 'results', 'scripture'].includes(value?.mode)) return; streamConnected = true; stopPolling(); displaySnapshot(value); }
    catch { /* A malformed event cannot replace the last public frame. */ }
  };
  stream.addEventListener('output', receive); stream.addEventListener('message', receive);
  stream.onopen = () => { streamConnected = true; stopPolling(); };
  stream.onerror = () => { streamConnected = false; startPolling(); };
  firstSnapshotTimer = setTimeout(() => { if (!latest) startPolling(); }, 1500);
}
if (preview) {
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.origin !== location.origin || event.data?.type !== 'churchkit:preview-state') return;
    previewActive = event.data.active === true;
    if (event.data.output) acceptSnapshot(event.data.output);
    updatePreview();
  });
  document.addEventListener('visibilitychange', updatePreview);
} else if (exporting) {
  // PNG helpers receive an explicit frozen snapshot through RenderExport.
  // A single initial read also keeps a directly opened export page useful.
  void refresh();
} else openStream();
window.addEventListener('pagehide', () => {
  stream?.close(); stopPolling(); clearTimeout(firstSnapshotTimer); clearTimeout(pageTimer); clearTimeout(previewTimer); renderer.destroy();
}, {once: true});
