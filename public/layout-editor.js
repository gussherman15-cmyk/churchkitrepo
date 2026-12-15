(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ChurchKitLayoutEditor = api;
})(typeof window === 'object' ? window : null, function () {
  'use strict';
  const MODES = ['results', 'counting', 'scripture'];
  const MODE_LABELS = {results: 'Results', counting: 'Counting', scripture: 'Scripture'};
  const BINDING_LABELS = {sessionTitle: 'Session title', churchName: 'Church name', category: 'Screen category', threshold: 'Passing threshold', footer: 'Screen footer', reference: 'Bible reference', verse: 'Bible verse', countingMessage: 'Counting message'};
  const MAX_HISTORY_BYTES = 32 * 1024 * 1024;
  const clone = value => JSON.parse(JSON.stringify(value));
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const uid = () => 'object_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  function readableName(element) {
    if (element.type === 'text') return BINDING_LABELS[element.binding] || (element.text || 'Text').replace(/\s+/g, ' ').slice(0, 44);
    if (element.type === 'image') return element.binding === 'logoDataUrl' ? 'Church logo' : 'Image';
    if (element.type === 'shape') return 'Rectangle';
    return 'Results bars';
  }
  function movedRect(element, dx, dy, width = 1920, height = 1080) {
    return {x: Math.round(clamp(element.x + dx, 0, width - element.width)), y: Math.round(clamp(element.y + dy, 0, height - element.height)), width: element.width, height: element.height};
  }
  function resizedRect(element, handle, dx, dy, width = 1920, height = 1080, keepRatio = false) {
    let left = element.x, top = element.y, right = left + element.width, bottom = top + element.height;
    const minimum = Math.min(16, element.width, element.height);
    if (handle.includes('w')) left = clamp(left + dx, 0, right - minimum);
    if (handle.includes('e')) right = clamp(right + dx, left + minimum, width);
    if (handle.includes('n')) top = clamp(top + dy, 0, bottom - minimum);
    if (handle.includes('s')) bottom = clamp(bottom + dy, top + minimum, height);
    if (keepRatio && handle.length === 2) {
      const ratio = element.width / element.height;
      let w = right - left, h = bottom - top;
      if (Math.abs(dx) >= Math.abs(dy)) h = w / ratio; else w = h * ratio;
      const maxWidth = handle.includes('w') ? element.x + element.width : width - element.x;
      const maxHeight = handle.includes('n') ? element.y + element.height : height - element.y;
      const scale = Math.min(1, maxWidth / w, maxHeight / h);
      w *= scale; h *= scale;
      left = handle.includes('w') ? element.x + element.width - w : element.x;
      top = handle.includes('n') ? element.y + element.height - h : element.y;
      right = left + w; bottom = top + h;
    }
    return {x: Math.round(left * 100) / 100, y: Math.round(top * 100) / 100, width: Math.round((right - left) * 100) / 100, height: Math.round((bottom - top) * 100) / 100};
  }
  function create(host, options = {}) {
    if (!host || typeof host.replaceChildren !== 'function') throw new Error('Choose a container for the layout editor.');
    const win = host.ownerDocument.defaultView;
    const doc = host.ownerDocument;
    const model = win.ChurchKitLayouts;
    const rendererAPI = win.ChurchKitScreenRenderer;
    if (!model || !rendererAPI) throw new Error('The screen layout tools have not loaded. Open Layouts again.');
    if (typeof options.request !== 'function') throw new Error('The editor needs a ChurchKit request function.');
    const WIDTH = model.WIDTH, HEIGHT = model.HEIGHT;
    const request = options.request;
    let layouts = null, savedLayouts = null, savedJSON = '', currentJSON = null, revision = 0, draftRevision = 0;
    let mode = 'results', selectedId = null, loaded = false, loadPromise = null, saving = false, destroyed = false;
    let undoStack = [], redoStack = [], editing = null, gesture = null, keyboardBefore = null;
    let snapEnabled = true, gridVisible = true, gridSize = 40;
    let fields = [], previewData = 'sample', page = 0, scale = 1, lastRender = {pages: 1, page: 0};
    let draftTimer = null, draftPromise = null, persistedJSON = '', draftSaved = false, draftError = '', draftConflict = false;
    let pendingImageAction = null, dialogResolver = null, activeSave = null, imagePromise = null, discardPromise = null, discarding = false, reloadPromise = null, reloading = false;
    const lastSelections = {};
    const nodes = {};
    function el(tag, attrs = {}, content) {
      const node = doc.createElement(tag);
      for (const [key, value] of Object.entries(attrs)) {
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'checked') node.checked = !!value;
        else if (key === 'value') node.value = value;
        else if (value !== undefined && value !== null) node.setAttribute(key, String(value));
      }
      if (content !== undefined) node.textContent = content;
      return node;
    }
    function button(label, id, fn, className = 'le-button') {
      const node = el('button', {type: 'button', id, class: className}, label);
      if (fn) node.addEventListener('click', () => run(fn));
      return node;
    }
    function run(fn) {
      try { Promise.resolve(fn()).catch(showError); } catch (error) { showError(error); }
    }
    function showError(error) {
      const message = error?.message || String(error);
      nodes.error.textContent = message;
      nodes.error.hidden = false;
      options.notify?.(message, true);
    }
    function clearError() { if (draftConflict) return; nodes.error.hidden = true; nodes.error.textContent = ''; }
    function writeError(error) {
      if (error?.conflict || error?.draftConflict) {
        draftConflict = true; draftSaved = false; clearTimeout(draftTimer);
        error.message = 'Another ChurchKit window has newer layout changes. Your preview is still here. Export layouts to keep a copy, then choose Reload saved layouts.';
        draftError = error.message; nodes.error.textContent = error.message; nodes.error.hidden = false; updateStatus();
      }
      return error;
    }
    function acknowledgedDraftRevision(response) {
      if (!Number.isInteger(response?.draftRevision) || response.draftRevision < 0) throw new Error('ChurchKit did not confirm the layout draft revision. Reload saved layouts before trying again.');
      return response.draftRevision;
    }
    function info(message) { options.notify?.(message, false); }
    function json() { return currentJSON === null ? (currentJSON = JSON.stringify(layouts)) : currentJSON; }
    function isDirty() { return !!loaded && json() !== savedJSON; }
    function layout() { return layouts[mode]; }
    function selected() { return layout()?.elements.find(item => item.id === selectedId) || null; }
    function historyState() { return {json: json(), mode, selectedId}; }
    function trimHistory() {
      let bytes = [...undoStack, ...redoStack].reduce((sum, entry) => sum + entry.json.length * 2, 0);
      while ((undoStack.length + redoStack.length > 40 || bytes > MAX_HISTORY_BYTES) && undoStack.length + redoStack.length > 1) {
        const stack = undoStack.length >= redoStack.length ? undoStack : redoStack;
        bytes -= stack.shift().json.length * 2;
      }
    }
    function pushHistory(state) {
      if (state.json === json()) return;
      undoStack.push(state); redoStack = []; trimHistory();
    }
    function touch() { currentJSON = null; draftSaved = false; if (!draftConflict) draftError = ''; updateStatus(); scheduleDraft(); }
    function beginEditing() { if (!editing) editing = historyState(); }
    function finishEditing() { if (editing) { pushHistory(editing); editing = null; updateStatus(); } }
    function fieldError(entry, message) {
      entry.input.setAttribute('aria-invalid', 'true');
      entry.error.textContent = message;
      entry.error.hidden = false;
      entry.input.setCustomValidity?.(message);
    }
    function clearFieldError(entry) {
      entry.input.removeAttribute('aria-invalid');
      entry.error.textContent = ''; entry.error.hidden = true;
      entry.input.setCustomValidity?.('');
    }
    function readFields(focus = true) {
      const values = [];
      let first = null;
      for (const entry of fields) {
        try { const value = entry.read(); clearFieldError(entry); values.push([entry, value]); }
        catch (error) { fieldError(entry, error.message); if (!first) first = {entry, error}; }
      }
      if (first) { if (focus) first.entry.input.focus(); throw first.error; }
      return values;
    }
    function commitPending() {
      if (!loaded) return null;
      const values = readFields();
      for (const [entry, value] of values) entry.apply(value);
      finishEditing();
      const validated = model.validateLayouts(layouts);
      if (!same(validated, layouts)) { layouts = validated; currentJSON = null; renderInspector(); }
      renderScene(); updateStatus();
      return clone(layouts);
    }
    function mutate(label, fn, {preserveSelection = true} = {}) {
      commitPending();
      const before = historyState();
      const previous = layouts, previousSelection = selectedId;
      layouts = clone(layouts); currentJSON = null;
      try {
        fn(layouts[mode], layouts);
        layouts = model.validateLayouts(layouts);
      } catch (error) { layouts = previous; currentJSON = before.json; selectedId = previousSelection; throw error; }
      currentJSON = null;
      if (!preserveSelection) selectedId = null;
      pushHistory(before); touch(); clearError(); renderAll();
    }
    function updateStatus({fast = false} = {}) {
      if (!loaded) return;
      const dirty = fast ? true : isDirty();
      nodes.save.disabled = saving || discarding || reloading || !dirty;
      nodes.save.textContent = saving ? 'Saving…' : 'Save layout';
      nodes.undo.disabled = !undoStack.length && !editing;
      nodes.redo.disabled = !redoStack.length;
      nodes.discard.disabled = !dirty || saving || discarding || reloading;
      nodes.reload.disabled = saving || discarding || reloading;
      nodes.status.textContent = reloading ? 'Reloading layouts…' : discarding ? 'Discarding preview changes…' : saving ? 'Saving layouts…' : draftConflict ? 'Layout changed in another window · reload needed' : dirty ? (draftError ? 'Unsaved preview · draft could not be saved locally' : draftSaved ? 'Unsaved preview · draft saved locally' : 'Unsaved preview · only visible here') : persistedJSON ? (draftError ? 'Saved layout · old draft could not be cleared' : 'Saved layout · clearing old draft…') : 'All layouts saved';
      nodes.status.dataset.state = dirty ? 'dirty' : 'saved';
      for (const name of MODES) {
        nodes.tabs[name].setAttribute('aria-selected', String(name === mode));
        nodes.tabs[name].classList.toggle('active', name === mode);
        if (!fast) { const changed = !same(layouts[name], savedLayouts[name]); nodes.tabs[name].querySelector('.le-tab-dot').hidden = !changed; }
      }
      nodes.limit.textContent = layout().elements.length + ' of 40 objects';
    }
    function scheduleDraft() {
      clearTimeout(draftTimer);
      if ((!isDirty() && !persistedJSON) || destroyed || draftConflict) return;
      draftTimer = setTimeout(() => {
        if (gesture || saving || discarding || reloading) return scheduleDraft();
        try { readFields(false); } catch { return; }
        persistSnapshot().catch(error => { draftError = error.message; updateStatus(); });
      }, 1100);
    }
    async function persistSnapshot({force = false} = {}) {
      if (!loaded || destroyed || saving || discarding || reloading) return null;
      while (draftPromise) await draftPromise;
      if (destroyed || saving || discarding || reloading) return null;
      const dirty = isDirty();
      if (!dirty && !persistedJSON) return null;
      const draft = dirty ? model.validateLayouts(layouts) : null, draftJSON = draft ? JSON.stringify(draft) : '', baseRevision = revision;
      if (!force && dirty && persistedJSON === draftJSON) { draftSaved = true; updateStatus(); return null; }
      draftPromise = request('/api/layouts/draft', {baseRevision, draftRevision, layouts: draft});
      try {
        const result = await draftPromise;
        const acknowledged = acknowledgedDraftRevision(result);
        if (revision === baseRevision) { draftRevision = acknowledged; persistedJSON = draftJSON; draftSaved = !!draft && json() === draftJSON; draftError = ''; draftConflict = false; }
        updateStatus();
        if (!isDirty() && persistedJSON) scheduleDraft();
        return result;
      } catch (error) { if (baseRevision !== revision) return null; throw writeError(error); } finally { draftPromise = null; }
    }
    async function persistDraft() {
      clearTimeout(draftTimer);
      if (activeSave) await activeSave;
      if (discardPromise) await discardPromise;
      if (reloadPromise) await reloadPromise;
      if (imagePromise) await imagePromise;
      commitPending();
      return persistSnapshot({force: true});
    }
    function snapshotForPreview() {
      const sample = model.sampleSnapshot(mode);
      if (previewData !== 'current' || mode === 'scripture') return sample;
      const session = options.getSession?.();
      if (!session || (!session.sessionTitle && !session.candidates?.length)) return sample;
      if (mode === 'counting') return {mode, id: 'editor-private-counting', sessionTitle: session.sessionTitle, churchName: session.churchName, logoDataUrl: session.logoDataUrl || ''};
      const candidates = session.sessionType === 'motion' ? [] : (session.candidates || []).map(item => ({...item}));
      if (session.candidateOrder === 'alpha') candidates.sort((a, b) => a.name.localeCompare(b.name));
      if (session.candidateOrder === 'leading') candidates.sort((a, b) => b.votes - a.votes);
      return {...session, candidates, mode, id: 'editor-private-' + mode};
    }
    function renderScene() {
      if (!loaded) return;
      lastRender = renderer.render(snapshotForPreview(), {layout: layout(), animate: false, page}) || {page: 0, pages: 1};
      page = Number.isInteger(lastRender.page) ? lastRender.page : page;
      const pages = Math.max(1, lastRender.pages || 1);
      nodes.pageLabel.textContent = 'Page ' + (page + 1) + ' of ' + pages;
      nodes.pagePrev.disabled = page <= 0;
      nodes.pageNext.disabled = page + 1 >= pages;
      nodes.pagination.hidden = pages <= 1;
      const overflowing = lastRender.overflowIds || [];
      nodes.overflow.hidden = !overflowing.length;
      if (overflowing.length) {
        const names = overflowing.slice(0, 3).map(id => { const item = layout().elements.find(value => value.id === id); return item ? readableName(item) : 'Text'; });
        nodes.overflow.textContent = 'Text does not fit: ' + names.join(', ') + (overflowing.length > 3 ? ' and more' : '') + '. Enlarge the text box or reduce its font size.';
      }
      nodes.previewNote.textContent = mode === 'counting' ? 'Counting screen · candidate counts stay hidden.' : previewData === 'current' && mode !== 'scripture' ? 'Private preview using your current session.' : 'Private preview using sample content.';
      renderOverlay();
    }
    function updateGrid() {
      if (!nodes.grid) return;
      nodes.grid.hidden = !gridVisible;
      nodes.grid.style.backgroundSize = gridSize + 'px ' + gridSize + 'px';
      nodes.snapToggle.checked = snapEnabled;
      nodes.gridToggle.checked = gridVisible;
      nodes.gridSize.value = String(gridSize);
    }
    function alignToGrid(rect, handle = null) {
      if (!snapEnabled) return rect;
      const rounded = value => Math.round(value / gridSize) * gridSize;
      const next = {...rect};
      if (!handle) {
        next.x = Math.max(0, Math.min(WIDTH - rect.width, rounded(rect.x)));
        next.y = Math.max(0, Math.min(HEIGHT - rect.height, rounded(rect.y)));
      } else {
        const left = handle.includes('w') ? rounded(rect.x) : rect.x;
        const top = handle.includes('n') ? rounded(rect.y) : rect.y;
        const right = handle.includes('e') ? rounded(rect.x + rect.width) : rect.x + rect.width;
        const bottom = handle.includes('s') ? rounded(rect.y + rect.height) : rect.y + rect.height;
        if (right - left >= 1 && left >= 0 && right <= WIDTH) { next.x = left; next.width = right - left; }
        if (bottom - top >= 1 && top >= 0 && bottom <= HEIGHT) { next.y = top; next.height = bottom - top; }
      }
      return next;
    }
    function renderGuides(item) {
      nodes.guides.replaceChildren();
      if (!item) return;
      const xCenter = item.x + item.width / 2, yCenter = item.y + item.height / 2;
      // Show the screen's exact centre axes when an object approaches them.
      if (Math.abs(xCenter - WIDTH / 2) < 20) nodes.guides.append(el('div', {class: 'le-guide le-guide-vertical', 'aria-hidden': 'true'}));
      if (Math.abs(yCenter - HEIGHT / 2) < 20) nodes.guides.append(el('div', {class: 'le-guide le-guide-horizontal', 'aria-hidden': 'true'}));
    }
    function centerSelected(axis) {
      if (!selected()) return;
      mutate('Centre object', current => {
        const item = current.elements.find(value => value.id === selectedId);
        if (!item) return;
        if (axis === 'horizontal' || axis === 'both') item.x = Math.round((WIDTH - item.width) / 2 * 100) / 100;
        if (axis === 'vertical' || axis === 'both') item.y = Math.round((HEIGHT - item.height) / 2 * 100) / 100;
      });
      nodes.frame.focus({preventScroll: true});
    }
    function renderOverlay() {
      nodes.overlay.replaceChildren();
      renderGuides(gesture ? selected() : null);
      for (const item of layout().elements) {
        if (item.hidden && item.id !== selectedId) continue;
        const box = el('div', {class: 'le-object-hit' + (item.id === selectedId ? ' selected' : '') + (item.hidden ? ' le-hidden-object' : ''), 'data-element-id': item.id, 'aria-hidden': 'true'});
        Object.assign(box.style, {left: item.x + 'px', top: item.y + 'px', width: item.width + 'px', height: item.height + 'px'});
        if (item.id === selectedId) {
          const caption = el('span', {class: 'le-object-caption'}, readableName(item));
          box.append(caption);
          for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) box.append(el('span', {class: 'le-handle le-handle-' + handle, 'data-handle': handle}));
        }
        nodes.overlay.append(box);
      }
    }
    function scaleStage() {
      if (destroyed) return;
      const containerWidth = nodes.frame.parentElement.clientWidth;
      if (!containerWidth) return;
      const main = host.closest('main'), scrollOffset = main ? main.scrollTop : 0;
      if (win.innerWidth > 1060) {
        const top = nodes.frame.getBoundingClientRect().top + scrollOffset;
        const availableHeight = Math.max(160, win.innerHeight - top - 66);
        nodes.frame.style.width = Math.floor(Math.min(containerWidth, availableHeight * WIDTH / HEIGHT)) + 'px';
        nodes.inspector.style.maxHeight = Math.max(220, win.innerHeight - nodes.inspector.getBoundingClientRect().top - scrollOffset - 48) + 'px';
      } else { nodes.frame.style.width = '100%'; nodes.inspector.style.maxHeight = ''; }
      const width = nodes.frame.clientWidth;
      scale = width / WIDTH;
      nodes.stage.style.transform = 'scale(' + scale + ')';
      nodes.stage.style.setProperty('--le-inverse-scale', String(1 / scale));
      nodes.zoom.textContent = Math.round(scale * 100) + '% · 1920 × 1080';
    }
    function makeField(label, input, read, apply, container) {
      const row = el('label', {class: 'le-field'});
      row.append(el('span', {class: 'le-field-label'}, label), input);
      const error = el('span', {class: 'le-field-error', hidden: true}); row.append(error);
      const entry = {input, error, read, apply}; fields.push(entry);
      input.addEventListener('focus', () => beginEditing());
      input.addEventListener('input', () => {
        beginEditing();
        try { const value = read(); clearFieldError(entry); apply(value); touch(); renderScene(); renderLayerNames(); }
        catch (error) { fieldError(entry, error.message); }
      });
      input.addEventListener('change', () => { try { readFields(false); finishEditing(); } catch {} });
      (container || nodes.inspector).append(row);
      return input;
    }
    function numberField(label, value, min, max, apply, container, {step = 1, integer = false, id = ''} = {}) {
      const input = el('input', {type: 'number', value, min: typeof min === 'function' ? min() : min, max: typeof max === 'function' ? max() : max, step, id: id || undefined});
      return makeField(label, input, () => {
        const raw = input.value.trim(), number = Number(raw), minimum = typeof min === 'function' ? min() : min, maximum = typeof max === 'function' ? max() : max;
        if (!raw || !Number.isFinite(number) || number < minimum || number > maximum || (integer && !Number.isInteger(number))) throw new Error(label + ' must be ' + (integer ? 'a whole number' : 'a number') + ' between ' + minimum + ' and ' + Math.round(maximum * 100) / 100 + '.');
        return number;
      }, apply, container);
    }
    function selectField(label, value, choices, apply, container, id) {
      const input = el('select', {id});
      for (const [val, text] of choices.map(item => Array.isArray(item) ? item : [item, item])) input.append(el('option', {value: val}, text));
      input.value = String(value);
      return makeField(label, input, () => input.value, apply, container);
    }
    function textField(label, value, apply, container, {multiline = false, max = 12000, id} = {}) {
      const input = el(multiline ? 'textarea' : 'input', {value: multiline ? undefined : value, type: multiline ? undefined : 'text', rows: multiline ? 4 : undefined, maxlength: max, id});
      if (multiline) input.value = value;
      return makeField(label, input, () => { if (input.value.length > max) throw new Error(label + ' is too long.'); return input.value; }, apply, container);
    }
    function colorField(label, value, apply, container, id) {
      const row = el('div', {class: 'le-field'}), labelNode = el('label', {for: id, class: 'le-field-label'}, label);
      const group = el('div', {class: 'le-color-field'}), picker = el('input', {type: 'color', value, 'aria-label': label + ' picker', tabindex: -1});
      const input = el('input', {type: 'text', value, id, maxlength: 7, spellcheck: 'false', 'aria-label': label});
      const error = el('span', {class: 'le-field-error', hidden: true});
      const entry = {input, error, read() {
        let value = input.value.trim();
        if (!/^#(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(value)) throw new Error(label + ' needs a hex colour such as #b8d3a6.');
        if (value.length === 4) value = '#' + [...value.slice(1)].map(char => char + char).join('');
        return value.toLowerCase();
      }, apply}; fields.push(entry);
      input.addEventListener('focus', beginEditing); picker.addEventListener('focus', beginEditing);
      input.addEventListener('input', () => { beginEditing(); try { const next = entry.read(); clearFieldError(entry); picker.value = next; apply(next); touch(); renderScene(); } catch (error) { fieldError(entry, error.message); } });
      picker.addEventListener('input', () => { beginEditing(); input.value = picker.value; clearFieldError(entry); apply(picker.value); touch(); renderScene(); });
      for (const control of [input, picker]) control.addEventListener('change', () => { try { entry.read(); finishEditing(); } catch {} });
      group.append(picker, input); row.append(labelNode, group, error); (container || nodes.inspector).append(row);
    }
    function checkbox(label, checked, apply, container, id) {
      const row = el('label', {class: 'le-check'}), input = el('input', {type: 'checkbox', checked, id});
      row.append(input, el('span', {}, label));
      input.addEventListener('change', () => run(() => { const value = input.checked; mutate(label, () => apply(value)); }));
      (container || nodes.inspector).append(row); return input;
    }
    function section(title, container = nodes.inspector) {
      const node = el('section', {class: 'le-inspector-section'}); node.append(el('h3', {}, title)); container.append(node); return node;
    }
    function renderInspector() {
      fields = [];
      nodes.inspector.replaceChildren();
      const screen = section(MODE_LABELS[mode] + ' screen');
      const transparent = layout().background === 'transparent';
      const backgroundRow = el('div', {class: 'le-background-options'});
      const transparentLabel = el('label', {class: 'le-check'}), transparentInput = el('input', {type: 'checkbox', id: 'le-background-transparent', checked: transparent});
      transparentLabel.append(transparentInput, el('span', {}, 'Transparent background (overlay media/video)'));
      backgroundRow.append(transparentLabel, el('p', {class: 'le-help'}, 'Use this with an OBS browser source, transparent PNG, or other compositing workflow. The editor still shows a dark canvas for visibility.'));
      screen.append(backgroundRow);
      transparentInput.addEventListener('change', () => run(() => mutate('Change background transparency', current => {
        current.background = transparentInput.checked ? 'transparent' : '#000000';
      })));
      if (!transparent) colorField('Background colour', layout().background, value => { layout().background = value; }, screen, 'le-background');
      const item = selected();
      if (!item) {
        const empty = el('div', {class: 'le-inspector-empty'});
        empty.append(el('h3', {}, 'Select an object'), el('p', {}, 'Select text, an image or a shape on the canvas or in Layers. Drag to move, use handles to resize, or select an object to find centring controls. Grid and snap options are above the preview.'));
        nodes.inspector.append(empty); return;
      }
      const heading = el('div', {class: 'le-selected-heading'});
      heading.append(el('h3', {id: 'le-selected-name'}, readableName(item)), el('span', {class: 'le-muted'}, item.type === 'bars' ? 'Results bars' : item.type === 'shape' ? 'Rectangle' : item.type === 'text' && item.binding ? 'Dynamic text' : item.type[0].toUpperCase() + item.type.slice(1)));
      nodes.inspector.append(heading);
      const controls = el('div', {class: 'le-object-actions'});
      controls.append(button('Duplicate', 'le-duplicate', duplicateSelected), button('Delete', 'le-delete', deleteSelected, 'le-button le-danger'));
      const alignment = el('div', {class: 'le-align-actions', role: 'group', 'aria-label': 'Centre selected object on screen'});
      alignment.append(button('Centre horizontally', 'le-center-horizontal', () => centerSelected('horizontal')), button('Centre vertically', 'le-center-vertical', () => centerSelected('vertical')), button('Centre both', 'le-center-both', () => centerSelected('both')));
      nodes.inspector.append(alignment);
      nodes.inspector.append(controls);
      const geometry = section('Position & size');
      const grid = el('div', {class: 'le-field-grid'}); geometry.append(grid);
      numberField('Left (px)', item.x, 0, () => WIDTH - item.width, value => { item.x = value; }, grid, {step: 0.1, id: 'le-x'});
      numberField('Top (px)', item.y, 0, () => HEIGHT - item.height, value => { item.y = value; }, grid, {step: 0.1, id: 'le-y'});
      numberField('Width (px)', item.width, 1, () => WIDTH - item.x, value => { item.width = value; }, grid, {step: 0.1, id: 'le-width'});
      numberField('Height (px)', item.height, 1, () => HEIGHT - item.y, value => { item.height = value; }, grid, {step: 0.1, id: 'le-height'});
      if (item.type === 'text') renderTextInspector(item);
      else if (item.type === 'image') renderImageInspector(item);
      else if (item.type === 'shape') {
        const shape = section('Rectangle');
        colorField('Fill', item.fill, value => { item.fill = value; }, shape, 'le-fill');
        numberField('Corner radius (px)', item.radius, 0, 540, value => { item.radius = value; }, shape, {id: 'le-radius'});
      } else renderBarsInspector(item);
      const display = section('Visibility & layers');
      numberField('Opacity (%)', Math.round(item.opacity * 100), 0, 100, value => { item.opacity = value / 100; }, display, {integer: true, id: 'le-opacity'});
      checkbox('Show this object', !item.hidden, value => { const current = selected(); if (current) current.hidden = !value; }, display, 'le-visible');
      const layers = el('div', {class: 'le-object-actions'});
      layers.append(button('Send to back', 'le-layer-back', () => reorderSelected('back')), button('Bring to front', 'le-layer-front', () => reorderSelected('front')));
      display.append(layers);
    }
    function renderTextInspector(item) {
      const content = section('Text');
      selectField('Content', item.binding || '', [['', 'Custom text'], ...Object.entries(BINDING_LABELS)], value => { if (value) item.binding = value; else delete item.binding; }, content, 'le-binding');
      textField(item.binding ? 'Fallback text' : 'Text', item.text, value => { item.text = value; }, content, {multiline: true, id: 'le-text'});
      if (item.binding) content.append(el('p', {class: 'le-help'}, 'The screen fills this object from ' + BINDING_LABELS[item.binding].toLowerCase() + '. Fallback text appears when that value is empty.'));
      const font = section('Typography');
      selectField('Font', item.fontFamily, model.FONT_FAMILIES, value => { item.fontFamily = value; }, font, 'le-font-family');
      const grid = el('div', {class: 'le-field-grid'}); font.append(grid);
      numberField('Size (px)', item.fontSize, 8, 240, value => { item.fontSize = value; }, grid, {id: 'le-font-size'});
      selectField('Weight', item.fontWeight, [['400', 'Regular'], ['600', 'Semibold'], ['700', 'Bold']], value => { item.fontWeight = value; }, grid, 'le-font-weight');
      colorField('Text colour', item.color, value => { item.color = value; }, font, 'le-text-color');
      const alignment = el('div', {class: 'le-field-grid'}); font.append(alignment);
      selectField('Horizontal', item.align, [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], value => { item.align = value; }, alignment, 'le-align');
      selectField('Vertical', item.verticalAlign, [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']], value => { item.verticalAlign = value; }, alignment, 'le-vertical-align');
    }
    function renderImageInspector(item) {
      const image = section('Image');
      selectField('Source', item.binding || '', [['', 'Uploaded image'], ['logoDataUrl', 'Current church logo']], value => { if (value) item.binding = value; else delete item.binding; }, image, 'le-image-source');
      image.append(button('Choose image…', 'le-replace-image', () => { commitPending(); pendingImageAction = {kind: 'replace', id: item.id, mode}; nodes.imageInput.click(); }));
      image.append(el('p', {class: 'le-help'}, 'PNG, JPEG or WebP · up to 3 MB. Images are stored inside the layout.'));
      selectField('Fit', item.fit, [['contain', 'Show the whole image'], ['cover', 'Fill and crop']], value => { item.fit = value; }, image, 'le-image-fit');
    }
    function renderBarsInspector(item) {
      const bars = section('Results bars');
      selectField('Font', item.fontFamily, model.FONT_FAMILIES, value => { item.fontFamily = value; }, bars, 'le-bars-font');
      const grid = el('div', {class: 'le-field-grid'}); bars.append(grid);
      numberField('Text size (px)', item.fontSize, 12, 96, value => { item.fontSize = value; }, grid, {id: 'le-bars-size'});
      selectField('Columns', item.columns, [['1', 'One'], ['2', 'Two']], value => { item.columns = Number(value); }, grid, 'le-columns');
      selectField('Bar comparison', item.scaleMode || 'leader', [['leader', 'Relative to leader (recommended)'], ['turnout', 'Relative to voters present']], value => { item.scaleMode = value; }, bars, 'le-bars-scale');
      bars.append(el('p', {class: 'le-help'}, 'Leader mode fills the highest vote bar to 100% and scales everyone else proportionally, including across result pages. Vote percentages still reflect the number of voters present.'));
      numberField('Candidates per page', item.pageSize, 1, model.MAX_CANDIDATES_PER_PAGE, value => { item.pageSize = value; }, bars, {integer: true, id: 'le-page-size'});
      checkbox('Show percentages', item.showPercent, value => { selected().showPercent = value; }, bars, 'le-show-percent');
      checkbox('Show candidate roles', item.showRoles, value => { selected().showRoles = value; }, bars, 'le-show-roles');
      const colors = section('Bar colours');
      for (const [key, label] of [['barColor', 'Standard candidate bar'], ['leaderColor', 'Leading candidate bar'], ['reachedColor', 'Passing threshold (when set)'], ['trackColor', 'Empty bar track'], ['color', 'Candidate name'], ['countColor', 'Vote count'], ['mutedColor', 'Role & percentage']]) colorField(label, item[key], value => { item[key] = value; }, colors, 'le-' + key);
      colors.append(el('p', {class: 'le-help'}, 'Choose custom colours for regular bars, the leader, the optional passing threshold and the unfilled track. Changes appear in your preview before you save the layout.'));
      if (mode !== 'results') bars.append(el('p', {class: 'le-help'}, 'Bars are only drawn on the results screen. The counting screen never shows candidate counts.'));
    }
    function renderLayerNames() {
      for (const node of nodes.layers.querySelectorAll('[data-layer-id]')) {
        const item = layout().elements.find(element => element.id === node.dataset.layerId);
        if (item) node.querySelector('.le-layer-name').textContent = readableName(item);
      }
      const heading = nodes.inspector.querySelector('#le-selected-name'); if (heading && selected()) heading.textContent = readableName(selected());
    }
    function renderLayers() {
      nodes.layers.replaceChildren();
      for (const item of [...layout().elements].reverse()) {
        const row = button('', null, () => selectObject(item.id), 'le-layer' + (item.id === selectedId ? ' active' : ''));
        row.dataset.layerId = item.id; row.setAttribute('aria-pressed', String(item.id === selectedId));
        row.append(el('span', {class: 'le-layer-icon', 'aria-hidden': 'true'}, {text: 'T', image: '▧', shape: '□', bars: '▤'}[item.type]), el('span', {class: 'le-layer-name'}, readableName(item)));
        if (item.hidden) row.append(el('span', {class: 'le-muted'}, 'Hidden'));
        nodes.layers.append(row);
      }
      if (!layout().elements.length) nodes.layers.append(el('p', {class: 'le-muted'}, 'This screen is empty. Add an object above.'));
    }
    function renderAll() { renderScene(); renderInspector(); renderLayers(); updateStatus(); requestAnimationFrame(scaleStage); }
    function selectObject(id, focus = true) {
      commitPending(); selectedId = id; lastSelections[mode] = id; clearError(); renderOverlay(); renderInspector(); renderLayers();
      if (focus) nodes.frame.focus({preventScroll: true});
    }
    function switchMode(next) {
      if (!MODES.includes(next)) throw new Error('Choose Results, Counting or Scripture.');
      if (loaded) commitPending();
      mode = next; selectedId = lastSelections[next] || null; page = 0;
      if (loaded) renderAll();
    }
    function ensureRoom() { if (layout().elements.length >= 40) throw new Error('This screen already has 40 objects. Delete an object before adding another.'); }
    function addElement(type, binding) {
      ensureRoom();
      const id = uid(), offset = (layout().elements.length % 6) * 24;
      let item = {id, type, x: 240 + offset, y: 240 + offset, width: 960, height: 140, opacity: 1, hidden: false};
      if (type === 'text') item = {...item, text: binding ? '' : 'Your text', ...(binding ? {binding} : {}), fontFamily: 'Kumbh Sans', fontSize: 56, fontWeight: '600', color: '#f0f2f4', align: 'left', verticalAlign: 'middle', ...(binding === 'verse' ? {height: 420, fontSize: 60} : {})};
      if (type === 'shape') item = {...item, width: 600, height: 260, fill: '#b8d3a6', radius: 0};
      if (type === 'bars') item = {...item, x: 96, y: 340, width: 1728, height: 560, fontFamily: 'Kumbh Sans', fontSize: 30, color: '#f0f2f4', countColor: '#f0f2f4', mutedColor: '#b5bdc7', barColor: '#738b6b', leaderColor: '#b8d3a6', reachedColor: '#b8d3a6', trackColor: '#2a3034', columns: 2, scaleMode: 'leader', pageSize: model.MAX_CANDIDATES_PER_PAGE, showPercent: true, showRoles: true};
      mutate('Add ' + type, current => { current.elements.push(item); selectedId = id; });
      nodes.frame.focus({preventScroll: true});
    }
    function deleteSelected() {
      if (!selected()) return;
      const id = selectedId;
      mutate('Delete object', current => { current.elements = current.elements.filter(item => item.id !== id); selectedId = null; });
      nodes.frame.focus({preventScroll: true});
    }
    function duplicateSelected() {
      const item = selected(); if (!item) return; ensureRoom();
      const copy = clone(item); copy.id = uid(); copy.x = clamp(copy.x + 24, 0, WIDTH - copy.width); copy.y = clamp(copy.y + 24, 0, HEIGHT - copy.height);
      mutate('Duplicate object', current => { const index = current.elements.findIndex(element => element.id === item.id); current.elements.splice(index + 1, 0, copy); selectedId = copy.id; });
      nodes.frame.focus({preventScroll: true});
    }
    function reorderSelected(direction) {
      if (!selected()) return;
      const id = selectedId;
      mutate('Reorder object', current => { const index = current.elements.findIndex(item => item.id === id); const [item] = current.elements.splice(index, 1); if (direction === 'front') current.elements.push(item); else current.elements.unshift(item); });
    }
    function undo() {
      commitPending(); if (!undoStack.length) return;
      redoStack.push(historyState()); const previous = undoStack.pop(); trimHistory(); restoreHistory(previous);
    }
    function redo() {
      commitPending(); if (!redoStack.length) return;
      undoStack.push(historyState()); const next = redoStack.pop(); trimHistory(); restoreHistory(next);
    }
    function restoreHistory(state) { layouts = JSON.parse(state.json); currentJSON = state.json; mode = state.mode; selectedId = state.selectedId; editing = null; clearError(); draftSaved = false; scheduleDraft(); renderAll(); }
    function confirm(title, message, label) {
      if (dialogResolver) return Promise.resolve(false);
      nodes.dialogTitle.textContent = title; nodes.dialogMessage.textContent = message; nodes.dialogConfirm.textContent = label;
      return new Promise(resolve => { dialogResolver = resolve; nodes.dialog.showModal(); nodes.dialogCancel.focus(); });
    }
    function closeDialog(accepted) { if (!dialogResolver) return; const resolve = dialogResolver; dialogResolver = null; nodes.dialog.close(); resolve(accepted); }
    async function resetTemplate() {
      commitPending();
      if (!await confirm('Reset the ' + MODE_LABELS[mode].toLowerCase() + ' screen?', 'This replaces the current screen with the ChurchKit template. You can undo the reset. It stays private until you save.', 'Reset this screen')) return;
      mutate('Reset template', (current, library) => { library[mode] = model.defaultLayouts()[mode]; selectedId = null; });
    }
    async function discard() {
      if (discardPromise) return discardPromise;
      const pending = discardImpl(); discardPromise = pending;
      try { return await pending; } finally { if (discardPromise === pending) discardPromise = null; }
    }
    async function discardImpl() {
      if (activeSave) await activeSave;
      if (reloadPromise) await reloadPromise;
      if (imagePromise) await imagePromise;
      if (!loaded || !isDirty()) return;
      if (!await confirm('Discard unsaved layouts?', 'Your preview changes will be replaced by the last saved layouts on this computer.', 'Discard changes')) return;
      clearTimeout(draftTimer); discarding = true; nodes.content.inert = true; updateStatus();
      try {
        if (draftPromise) await draftPromise.catch(() => {});
        const result = await request('/api/layouts/draft', {baseRevision: revision, draftRevision, layouts: null});
        draftRevision = acknowledgedDraftRevision(result); draftConflict = false;
        layouts = clone(savedLayouts); currentJSON = savedJSON; editing = null; fields = []; undoStack = []; redoStack = []; selectedId = null; persistedJSON = ''; draftSaved = false; draftError = ''; clearError(); renderAll();
      } catch (error) { throw writeError(error); } finally { discarding = false; nodes.content.inert = false; updateStatus(); }
    }
    async function save() {
      if (reloadPromise) await reloadPromise;
      if (discardPromise) await discardPromise;
      if (activeSave) return activeSave;
      const pending = saveImpl(); activeSave = pending;
      try { return await pending; } finally { if (activeSave === pending) activeSave = null; }
    }
    async function saveImpl() {
      if (imagePromise) await imagePromise;
      if (!loaded || saving) return null;
      clearTimeout(draftTimer); commitPending();
      if (!isDirty()) return {revision, draftRevision, layouts: clone(savedLayouts)};
      const next = model.validateLayouts(layouts), sentJSON = JSON.stringify(next);
      saving = true; nodes.content.inert = true; updateStatus(); clearError();
      try {
        if (draftPromise) await draftPromise.catch(() => {});
        const result = await request('/api/layouts', {revision, draftRevision, layouts: next});
        if (!result || !Number.isInteger(result.revision)) throw new Error('ChurchKit did not confirm the saved layout revision. Reload the layout editor before saving again.');
        const confirmed = model.validateLayouts(result.layouts || next);
        const acknowledged = acknowledgedDraftRevision(result);
        revision = result.revision; draftRevision = acknowledged; draftConflict = false; savedLayouts = confirmed; savedJSON = JSON.stringify(confirmed);
        if (json() === sentJSON) { layouts = clone(confirmed); currentJSON = savedJSON; }
        persistedJSON = ''; draftSaved = false; draftError = ''; undoStack = []; redoStack = []; editing = null;
        renderAll(); info('Layouts saved. Audience screens now use the saved design.');
        try { options.onSaved?.({...result, revision, layouts: clone(confirmed)}); } catch {}
        return {...result, revision, layouts: clone(confirmed)};
      } catch (error) { throw writeError(error); } finally { saving = false; nodes.content.inert = false; updateStatus(); if (isDirty()) scheduleDraft(); }
    }
    async function reloadSavedLayouts() {
      if (reloadPromise) return reloadPromise;
      const pending = reloadSavedImpl(); reloadPromise = pending;
      try { return await pending; } finally { if (reloadPromise === pending) reloadPromise = null; }
    }
    async function reloadSavedImpl() {
      if (activeSave) await activeSave;
      if (discardPromise) await discardPromise;
      if (imagePromise) await imagePromise;
      const hasPendingError = fields.some(entry => entry.input.getAttribute('aria-invalid') === 'true');
      if ((isDirty() || hasPendingError) && !await confirm('Reload the latest layouts?', 'This replaces your current preview with the latest saved layouts and any matching private draft. Choose Cancel and Export layouts first if you want to keep a copy of this preview.', 'Reload saved layouts')) return false;
      clearTimeout(draftTimer); reloading = true; nodes.content.inert = true; updateStatus();
      try {
        if (draftPromise) await draftPromise.catch(() => {});
        await load();
        info(isDirty() ? 'Latest layouts loaded. The newer unsaved draft has been restored.' : 'Latest saved layouts loaded.');
        return true;
      } finally { reloading = false; nodes.content.inert = false; updateStatus(); }
    }
    function download(name, text) {
      const blob = new win.Blob([text], {type: 'application/json'}), url = win.URL.createObjectURL(blob);
      const link = el('a', {href: url, download: name}); doc.body.append(link); link.click(); link.remove(); setTimeout(() => win.URL.revokeObjectURL(url), 1000);
    }
    function exportLayouts() {
      commitPending();
      const validated = model.validateLayouts(layouts);
      download('ChurchKit-layouts-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(validated, null, 2));
    }
    async function importFile(file) {
      if (!file) return;
      if (file.size > model.MAX_LIBRARY_BYTES * 2) throw new Error('Choose a layout JSON file smaller than 24 MB.');
      let parsed; try { parsed = JSON.parse(await file.text()); } catch { throw new Error('This file is not valid JSON. Choose an exported ChurchKit layout file.'); }
      const validated = model.validateLayouts(parsed.layouts || parsed);
      if (!await confirm('Import these screen layouts?', 'This replaces all three preview designs. You can undo the import. Audience output changes only when you choose Save layout.', 'Import layouts')) return;
      mutate('Import layouts', (current, library) => { for (const name of MODES) library[name] = clone(validated[name]); selectedId = null; });
      info('Layouts imported into the private preview.');
    }
    async function readImage(file) {
      if (!file) return;
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Choose a PNG, JPEG or WebP image.');
      if (file.size > model.MAX_IMAGE_BYTES) throw new Error('The image is larger than 3 MB. Resize it before adding it.');
      const src = await new Promise((resolve, reject) => { const reader = new win.FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('The image could not be read. Try choosing it again.')); reader.readAsDataURL(file); });
      const image = await new Promise((resolve, reject) => { const image = new win.Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error('The selected file could not be opened as an image.')); image.src = src; });
      if (!image.naturalWidth || !image.naturalHeight) throw new Error('The image has no usable dimensions.');
      const action = pendingImageAction; if (!action) return;
      if (action.mode !== mode) switchMode(action.mode);
      if (action.kind === 'replace') {
        if (action.mode !== mode) switchMode(action.mode);
        mutate('Replace image', current => { const item = current.elements.find(element => element.id === action.id); if (!item) throw new Error('The selected image was removed. Add it again.'); item.src = src; delete item.binding; selectedId = item.id; });
      } else {
        ensureRoom();
        const ratio = Math.min(1, 960 / image.naturalWidth, 600 / image.naturalHeight), width = Math.max(1, Math.round(image.naturalWidth * ratio)), height = Math.max(1, Math.round(image.naturalHeight * ratio)), id = uid();
        mutate('Add image', current => { current.elements.push({id, type: 'image', x: Math.round((WIDTH - width) / 2), y: Math.round((HEIGHT - height) / 2), width, height, src, fit: 'contain', opacity: 1, hidden: false}); selectedId = id; });
      }
      pendingImageAction = null;
    }
    function pointerDown(event) {
      if (event.button !== 0 || !loaded || saving || discarding || reloading) return;
      const hit = event.target.closest('[data-element-id]');
      try {
        commitPending();
        if (!hit) { selectedId = null; renderOverlay(); renderInspector(); renderLayers(); nodes.frame.focus({preventScroll: true}); return; }
        const id = hit.dataset.elementId, handle = event.target.dataset.handle || null;
        selectedId = id; lastSelections[mode] = id;
        const item = selected(); if (!item) return;
        gesture = {pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, item: clone(item), handle, before: historyState(), changed: false};
        nodes.frame.setPointerCapture(event.pointerId); nodes.frame.focus({preventScroll: true});
        renderOverlay(); renderInspector(); renderLayers(); event.preventDefault();
      } catch (error) { showError(error); }
    }
    function pointerMove(event) {
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      const dx = (event.clientX - gesture.startX) / scale, dy = (event.clientY - gesture.startY) / scale;
      if (!gesture.changed && Math.abs(dx * scale) + Math.abs(dy * scale) < 3) return;
      const raw = gesture.handle ? resizedRect(gesture.item, gesture.handle, dx, dy, WIDTH, HEIGHT, event.shiftKey) : movedRect(gesture.item, dx, dy, WIDTH, HEIGHT);
      const rect = alignToGrid(raw, gesture.handle);
      const item = selected(); if (!item) return;
      Object.assign(item, rect);
      gesture.changed = true; currentJSON = null; draftSaved = false; renderScene(); syncGeometryFields(); updateStatus({fast: true}); event.preventDefault();
    }
    function syncGeometryFields() {
      const item = selected(); if (!item) return;
      for (const [id, key] of [['le-x', 'x'], ['le-y', 'y'], ['le-width', 'width'], ['le-height', 'height']]) { const input = nodes.inspector.querySelector('#' + id); if (input) input.value = item[key]; }
      const radius = nodes.inspector.querySelector('#le-radius'); if (radius) radius.value = item.radius;
    }
    function pointerUp(event) {
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      const before = gesture.before, changed = gesture.changed; gesture = null;
      if (nodes.frame.hasPointerCapture(event.pointerId)) nodes.frame.releasePointerCapture(event.pointerId);
      if (event.type === 'pointercancel') { layouts = JSON.parse(before.json); currentJSON = before.json; }
      else if (changed) { pushHistory(before); touch(); }
      renderAll();
    }
    function keyDown(event) {
      if (!loaded || saving || discarding || reloading || nodes.dialog.open) return;
      if (event.target.closest('input,textarea,select,[contenteditable="true"]')) return;
      const command = event.ctrlKey || event.metaKey;
      if (command && event.key.toLowerCase() === 'z') { event.preventDefault(); run(event.shiftKey ? redo : undo); return; }
      if (command && event.key.toLowerCase() === 'y') { event.preventDefault(); run(redo); return; }
      if (command && event.key.toLowerCase() === 'd' && selected()) { event.preventDefault(); run(duplicateSelected); return; }
      if (event.target !== nodes.frame && !nodes.overlay.contains(event.target)) return;
      if (event.key === 'Escape') { event.preventDefault(); run(() => selectObject(null)); return; }
      if (['Delete', 'Backspace'].includes(event.key) && selected()) { event.preventDefault(); run(deleteSelected); return; }
      const delta = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]}[event.key];
      if (!delta || !selected()) return;
      event.preventDefault();
      if (!keyboardBefore) { commitPending(); keyboardBefore = historyState(); }
      const step = event.shiftKey ? 10 : 1, item = selected(); Object.assign(item, movedRect(item, delta[0] * step, delta[1] * step, WIDTH, HEIGHT));
      currentJSON = null; draftSaved = false; renderScene(); syncGeometryFields(); updateStatus({fast: true});
    }
    function keyUp(event) {
      if (keyboardBefore && (event.type === 'blur' || event.key.startsWith('Arrow'))) { pushHistory(keyboardBefore); keyboardBefore = null; touch(); }
    }
    function build() {
      host.classList.add('churchkit-layout-editor');
      const intro = el('div', {class: 'le-intro'}), description = el('div');
      description.append(el('h2', {}, 'Screen layouts'), el('p', {}, 'Design your audience screens. Changes remain private until you select Save layout.'));
      const saveArea = el('div', {class: 'le-save-area'}); nodes.status = el('span', {class: 'le-save-status', role: 'status'}, 'Loading layouts…');
      nodes.save = button('Save layout', 'le-save', save, 'le-button le-primary'); nodes.save.disabled = true;
      saveArea.append(nodes.status, nodes.save); intro.append(description, saveArea);
      nodes.error = el('div', {class: 'le-error', role: 'alert', hidden: true});
      nodes.content = el('div', {class: 'le-content'}); nodes.content.hidden = true;
      const menu = el('div', {class: 'le-menu'}), tabs = el('div', {class: 'le-tabs', role: 'tablist', 'aria-label': 'Screen layout'}); nodes.tabs = {};
      for (const name of MODES) { const tab = button('', 'le-tab-' + name, () => switchMode(name), 'le-tab'); tab.setAttribute('role', 'tab'); tab.append(doc.createTextNode(MODE_LABELS[name]), el('span', {class: 'le-tab-dot', hidden: true, 'aria-label': 'Unsaved changes'})); nodes.tabs[name] = tab; tabs.append(tab); }
      const history = el('div', {class: 'le-history'}); nodes.undo = button('Undo', 'le-undo', undo); nodes.redo = button('Redo', 'le-redo', redo); history.append(nodes.undo, nodes.redo); menu.append(tabs, history);
      const add = el('div', {class: 'le-add-toolbar', 'aria-label': 'Add screen object'});
      add.append(button('+ Text', 'le-add-text', () => addElement('text')));
      const dynamic = el('div', {class: 'le-dynamic-add'}), binding = el('select', {id: 'le-add-binding', 'aria-label': 'Dynamic text source'});
      for (const [value, label] of Object.entries(BINDING_LABELS)) binding.append(el('option', {value}, label));
      dynamic.append(binding, button('+ Dynamic text', 'le-add-dynamic', () => addElement('text', binding.value))); add.append(dynamic);
      add.append(button('+ Image', 'le-add-image', () => { commitPending(); ensureRoom(); pendingImageAction = {kind: 'add', mode}; nodes.imageInput.click(); }), button('+ Rectangle', 'le-add-shape', () => addElement('shape')), button('+ Results bars', 'le-add-bars', () => addElement('bars')));
      const workspace = el('div', {class: 'le-workspace'}), canvasColumn = el('div', {class: 'le-canvas-column'});
      const previewBar = el('div', {class: 'le-preview-bar'}), dataLabel = el('label', {class: 'le-inline-field'}, 'Preview');
      nodes.previewData = el('select', {id: 'le-preview-data'}); nodes.previewData.append(el('option', {value: 'sample'}, 'Sample content'), el('option', {value: 'current'}, 'Current session'));
      nodes.previewData.addEventListener('change', () => { previewData = nodes.previewData.value; page = 0; renderScene(); }); dataLabel.append(nodes.previewData);
      nodes.zoom = el('span', {class: 'le-muted'}, '1920 × 1080'); previewBar.append(dataLabel, nodes.zoom);
      const snapToolbar = el('div', {class: 'le-snap-toolbar', role: 'group', 'aria-label': 'Canvas alignment options'});
      const snapLabel = el('label', {class: 'le-snap-option'}), gridLabel = el('label', {class: 'le-snap-option'});
      nodes.snapToggle = el('input', {type: 'checkbox', id: 'le-snap-toggle', checked: true});
      nodes.gridToggle = el('input', {type: 'checkbox', id: 'le-grid-toggle', checked: true});
      snapLabel.append(nodes.snapToggle, el('span', {}, 'Snap to grid'));
      gridLabel.append(nodes.gridToggle, el('span', {}, 'Show grid'));
      const sizeLabel = el('label', {class: 'le-snap-option'}, 'Grid spacing');
      nodes.gridSize = el('select', {id: 'le-grid-size', 'aria-label': 'Grid spacing'});
      for (const size of [10, 20, 40, 80, 120]) nodes.gridSize.append(el('option', {value: size}, size + ' px'));
      sizeLabel.append(nodes.gridSize);
      nodes.snapToggle.addEventListener('change', () => { snapEnabled = nodes.snapToggle.checked; });
      nodes.gridToggle.addEventListener('change', () => { gridVisible = nodes.gridToggle.checked; updateGrid(); });
      nodes.gridSize.addEventListener('change', () => { gridSize = Number(nodes.gridSize.value); updateGrid(); });
      snapToolbar.append(snapLabel, gridLabel, sizeLabel);
      nodes.frame = el('div', {class: 'le-stage-frame', id: 'le-canvas', tabindex: 0, role: 'region', 'aria-label': 'Screen canvas. Select objects, drag to move, use arrow keys to adjust or Delete to remove. Grid snapping can be switched off.'});
      nodes.stage = el('div', {class: 'le-stage'}); nodes.renderHost = el('div', {class: 'le-render-host'}); nodes.grid = el('div', {class: 'le-alignment-grid', 'aria-hidden': 'true'}); nodes.guides = el('div', {class: 'le-alignment-guides', 'aria-hidden': 'true'}); nodes.overlay = el('div', {class: 'le-selection-overlay'}); nodes.stage.append(nodes.renderHost, nodes.grid, nodes.guides, nodes.overlay); nodes.frame.append(nodes.stage); updateGrid();
      nodes.frame.addEventListener('pointerdown', pointerDown); nodes.frame.addEventListener('pointermove', pointerMove); nodes.frame.addEventListener('pointerup', pointerUp); nodes.frame.addEventListener('pointercancel', pointerUp); nodes.frame.addEventListener('blur', keyUp);
      const beneath = el('div', {class: 'le-canvas-footer'}); nodes.previewNote = el('p', {class: 'le-help'}); nodes.pagination = el('div', {class: 'le-pagination'}); nodes.pageLabel = el('span', {class: 'le-muted'});
      nodes.pagePrev = button('Previous', 'le-page-prev', () => { page = Math.max(0, page - 1); renderScene(); }); nodes.pageNext = button('Next', 'le-page-next', () => { page++; renderScene(); }); nodes.pagination.append(nodes.pagePrev, nodes.pageLabel, nodes.pageNext); beneath.append(nodes.previewNote, nodes.pagination);
      const layers = el('section', {class: 'le-layers-panel'}), layersHeading = el('div', {class: 'le-panel-heading'}); nodes.limit = el('span', {class: 'le-muted'}); layersHeading.append(el('h3', {}, 'Layers'), nodes.limit); nodes.layers = el('div', {class: 'le-layers'}); layers.append(layersHeading, el('p', {class: 'le-help'}, 'Top items appear in front. Select an object to change its position, style or layer.'), nodes.layers);
      nodes.overflow = el('p', {class: 'le-overflow-warning', role: 'status', hidden: true});
      canvasColumn.append(previewBar, snapToolbar, nodes.frame, beneath, nodes.overflow, el('p', {class: 'le-keyboard-help'}, 'Drag to move · Snap can be toggled above · Handles to resize · Arrow keys: 1 px · Shift + arrows: 10 px · Ctrl + Z: undo'), layers);
      nodes.inspector = el('aside', {class: 'le-inspector', 'aria-label': 'Selected object settings'}); workspace.append(canvasColumn, nodes.inspector);
      const filebar = el('div', {class: 'le-file-bar'}), fileActions = el('div', {class: 'le-file-actions'});
      fileActions.append(button('Export layouts', 'le-export', exportLayouts), button('Import layouts', 'le-import', () => { commitPending(); nodes.importInput.click(); }), button('Reset this screen', 'le-reset-template', resetTemplate));
      nodes.reload = button('Reload saved layouts', 'le-reload', reloadSavedLayouts); fileActions.append(nodes.reload);
      nodes.discard = button('Discard changes', 'le-discard', discard, 'le-button le-danger'); filebar.append(fileActions, nodes.discard);
      nodes.content.append(menu, add, workspace, filebar);
      nodes.loading = el('p', {class: 'le-loading', role: 'status'}, 'Loading your screen layouts…');
      nodes.importInput = el('input', {type: 'file', accept: '.json,application/json', hidden: true, id: 'le-import-file'});
      nodes.importInput.addEventListener('change', () => { const file = nodes.importInput.files[0]; nodes.importInput.value = ''; run(() => importFile(file)); });
      nodes.imageInput = el('input', {type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, id: 'le-image-file'});
      nodes.imageInput.addEventListener('change', () => { const file = nodes.imageInput.files[0]; nodes.imageInput.value = ''; run(() => { const pending = readImage(file); imagePromise = pending; return pending.finally(() => { if (imagePromise === pending) imagePromise = null; }); }); });
      nodes.dialog = el('dialog', {class: 'le-dialog', id: 'le-dialog', 'aria-labelledby': 'le-dialog-title', 'aria-describedby': 'le-dialog-message'});
      nodes.dialogTitle = el('h2', {id: 'le-dialog-title'}); nodes.dialogMessage = el('p', {id: 'le-dialog-message'});
      const dialogActions = el('div', {class: 'le-dialog-actions'}); nodes.dialogCancel = button('Cancel', 'le-dialog-cancel', () => closeDialog(false)); nodes.dialogConfirm = button('Continue', 'le-dialog-confirm', () => closeDialog(true), 'le-button le-primary'); dialogActions.append(nodes.dialogCancel, nodes.dialogConfirm); nodes.dialog.append(nodes.dialogTitle, nodes.dialogMessage, dialogActions);
      nodes.dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(false); });
      host.replaceChildren(intro, nodes.error, nodes.loading, nodes.content, nodes.importInput, nodes.imageInput, nodes.dialog);
      host.addEventListener('keydown', keyDown); host.addEventListener('keyup', keyUp);
    }
    build();
    const renderer = rendererAPI.create(nodes.renderHost, {editor: true});
    const resizeObserver = new win.ResizeObserver(() => win.requestAnimationFrame(scaleStage)); resizeObserver.observe(nodes.frame); win.addEventListener('resize', scaleStage);
    async function load() {
      const response = await request('/api/layouts');
      if (!response || !Number.isInteger(response.revision)) throw new Error('ChurchKit returned an invalid layout revision. Try opening Layouts again.');
      const confirmed = model.validateLayouts(response.layouts), acknowledged = acknowledgedDraftRevision(response);
      draftRevision = acknowledged; draftConflict = false; draftSaved = false; draftError = ''; persistedJSON = ''; editing = null; fields = []; undoStack = []; redoStack = []; selectedId = null;
      for (const name of MODES) delete lastSelections[name];
      clearError();
      revision = response.revision; savedLayouts = confirmed; savedJSON = JSON.stringify(confirmed); layouts = clone(confirmed); currentJSON = savedJSON;
      let restored = false;
      if (response.draft && response.draft.baseRevision === revision) {
        try { const draft = model.validateLayouts(response.draft.layouts); if (!same(draft, confirmed)) { layouts = draft; currentJSON = JSON.stringify(draft); persistedJSON = currentJSON; draftSaved = true; restored = true; } }
        catch (error) { showError(new Error('The saved layout draft could not be restored: ' + error.message)); }
      }
      loaded = true; nodes.loading.hidden = true; nodes.content.hidden = false; renderAll();
      if (restored) info('Unsaved draft restored. Your audience still sees the saved layouts.');
    }
    async function open({mode: nextMode} = {}) {
      if (destroyed) throw new Error('This layout editor has been closed.');
      if (nextMode !== undefined && !MODES.includes(nextMode)) throw new Error('Choose Results, Counting or Scripture.');
      if (!loaded) {
        if (nextMode) mode = nextMode;
        if (!loadPromise) { nodes.loading.hidden = false; loadPromise = load().catch(error => { nodes.loading.textContent = 'Layouts could not be loaded. Open Layouts again to retry.'; throw error; }).finally(() => { loadPromise = null; }); }
        await loadPromise;
      } else if (nextMode && nextMode !== mode) switchMode(nextMode);
      requestAnimationFrame(scaleStage);
      return {revision, mode, dirty: isDirty()};
    }
    function destroy() {
      clearTimeout(draftTimer); destroyed = true; resizeObserver.disconnect(); win.removeEventListener('resize', scaleStage); renderer.destroy?.();
      host.removeEventListener('keydown', keyDown); host.removeEventListener('keyup', keyUp);
      if (dialogResolver) closeDialog(false); host.replaceChildren();
    }
    return Object.freeze({open, isDirty, commitPending, persistDraft, save, discard, reloadSavedLayouts, destroy,
      snapshot: () => loaded ? clone(layouts) : null,
      getState: () => ({loaded, mode, selectedId, revision, draftRevision, draftConflict, dirty: isDirty(), saving, reloading, undoCount: undoStack.length, redoCount: redoStack.length})});
  }
  return Object.freeze({create, movedRect, resizedRect, readableName});
});
