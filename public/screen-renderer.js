(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./screen-layouts.js'));
  else root.ChurchKitScreenRenderer = factory(root.ChurchKitLayouts);
})(typeof window === 'object' ? window : null, function (Layouts) {
  'use strict';
  if (!Layouts) throw new Error('ChurchKit screen layouts must load before the screen renderer.');
  const defaults = Layouts.defaultLayouts();
  const clamp = (value, min, max, fallback = min) => typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  const px = value => value + 'px';
  const numericVotes = value => Math.round(clamp(value, 0, 1000000000));
  function font(value) {
    const name = Layouts.FONT_FAMILIES.includes(value) ? value : 'Kumbh Sans';
    return '"' + name + '",' + (['Georgia', 'Times New Roman', 'Cambria'].includes(name) ? 'serif' : name === 'Consolas' ? 'monospace' : 'sans-serif');
  }
  function safeColor(value, fallback) { return typeof value === 'string' && /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value) ? value : fallback; }
  function safeImage(value) { return typeof value === 'string' && value.length <= 6 * 1024 * 1024 && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z\d+/]+={0,2}$/.test(value) ? value : ''; }
  function candidates(snapshot) {
    if (snapshot.sessionType === 'motion' && !snapshot.candidates?.length) return ['For', 'Against', 'Abstain'].map(name => ({id: name, name, role: '', votes: numericVotes(snapshot.motionVotes?.[name])}));
    return Array.isArray(snapshot.candidates) ? snapshot.candidates.filter(value => value && typeof value === 'object').slice(0, 200) : [];
  }
  function threshold(snapshot) {
    if (snapshot.thresholdPct === null || snapshot.threshold === null) return null;
    if (Number.isFinite(snapshot.threshold)) return snapshot.threshold;
    try {
      const members = Math.floor(clamp(snapshot.membersPresent, 0, 1000000)), percentage = clamp(snapshot.thresholdPct, 0, 100, 67);
      const [mantissa, exponent = '0'] = String(percentage).toLowerCase().split('e');
      const scale = (mantissa.split('.')[1] || '').length - Number(exponent) + 2;
      const top = BigInt(members) * BigInt(mantissa.replace('.', '')) * (scale < 0 ? 10n ** BigInt(-scale) : 1n);
      const bottom = scale > 0 ? 10n ** BigInt(scale) : 1n;
      return Number((top + bottom - 1n) / bottom);
    } catch { return 0; }
  }
  function boundText(element, snapshot, page, pages) {
    const fallback = typeof element.text === 'string' ? element.text : '';
    switch (element.binding) {
      case 'sessionTitle': return snapshot.sessionTitle || fallback;
      case 'churchName': return snapshot.churchName || fallback;
      case 'reference': return snapshot.reference || fallback;
      case 'verse': return snapshot.text || snapshot.verse || fallback;
      case 'category': return snapshot.mode === 'scripture' ? 'SCRIPTURE' : snapshot.mode === 'counting' ? 'COUNTING IN PROGRESS' : snapshot.sessionType === 'motion' ? 'MOTION RESULTS' : 'ELECTION RESULTS';
      case 'countingMessage': return snapshot.countingMessage || fallback || 'Votes are being counted.\nResults will be announced shortly.';
      case 'threshold':
        if (snapshot.mode !== 'results') return fallback;
        if (!snapshot.membersPresent) return 'Attendance has not been set';
        return snapshot.sessionType === 'motion' ? snapshot.membersPresent + ' members present · percentages use members present'
          : snapshot.thresholdPct === null ? snapshot.membersPresent + ' members present · no passing threshold set'
          : (snapshot.thresholdPct ?? 67) + '% of ' + snapshot.membersPresent + ' members present · ' + threshold(snapshot) + ' votes required';
      case 'footer': {
        if (snapshot.footer) return String(snapshot.footer);
        if (snapshot.mode !== 'results') return fallback;
        const state = snapshot.live ? 'Live count' : 'Results published by the operator';
        const text = (snapshot.sessionType === 'motion' ? '' : 'Whole no-vote papers: ' + (snapshot.wholePapers || 0) + ' · ') + state;
        return text + (pages > 1 ? ' · Page ' + (page + 1) + ' of ' + pages : '');
      }
      default: return fallback;
    }
  }
  function create(root, options = {}) {
    if (!root?.ownerDocument) throw new Error('Choose a screen container before creating a renderer.');
    const doc = root.ownerDocument, win = doc.defaultView, objects = new Map();
    const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce)');
    let disposed = false, previous = null, current = {mode: 'blank', page: 0, pages: 1, pageSize: 0, overflowIds: []}, recent = null;
    root.classList.add('ck-screen'); root.dataset.mode = 'blank';
    root.style.width = px(Layouts.WIDTH); root.style.height = px(Layouts.HEIGHT);
    function stopRow(row) {
      if (row.frame) win.cancelAnimationFrame(row.frame); row.frame = null;
      row.changeAnimation?.cancel(); row.changeAnimation = null; row.delta.hidden = true;
    }
    function disposeObject(record) { if (record.rows) for (const row of record.rows.values()) stopRow(row); record.node.remove(); }
    function element(tag, className) { const node = doc.createElement(tag); node.className = className; return node; }
    function makeObject(value) {
      const node = element('div', 'ck-object ck-' + value.type); node.dataset.layoutId = value.id;
      const record = {node, type: value.type, textSignature: null};
      if (value.type === 'text') { record.content = element('div', 'ck-text-content'); node.append(record.content); }
      if (value.type === 'image') { record.image = element('img', 'ck-image-content'); record.image.alt = ''; record.image.draggable = false; node.append(record.image); }
      if (value.type === 'bars') record.rows = new Map();
      return record;
    }
    function setText(record, value, snapshot, page, pages) {
      const content = String(boundText(value, snapshot, page, pages)).slice(0, 24000);
      const size = clamp(value.fontSize, 8, 240, 36), family = font(value.fontFamily);
      const signature = JSON.stringify([content, size, family, value.width, value.height, value.fontWeight, value.hidden]);
      record.node.style.color = safeColor(value.color, '#f0f2f4'); record.node.style.fontFamily = family;
      record.node.style.fontWeight = ['400', '600', '700'].includes(value.fontWeight) ? value.fontWeight : '400';
      record.node.style.textAlign = ['left', 'center', 'right'].includes(value.align) ? value.align : 'left';
      record.node.style.justifyContent = {top: 'flex-start', middle: 'center', bottom: 'flex-end'}[value.verticalAlign] || 'flex-start';
      if (signature === record.textSignature) return;
      record.textSignature = signature; record.content.textContent = content; record.content.style.fontSize = px(size);
      // Bound text can grow independently of its layout. Shrink only a bound
      // field when necessary; the chosen font size remains its upper limit.
      if (value.binding && content && record.node.isConnected && record.node.clientWidth && record.content.scrollHeight > value.height + 1) {
        let low = Math.min(16, size), high = size;
        for (let step = 0; step < 8; step++) {
          const middle = (low + high) / 2; record.content.style.fontSize = px(middle);
          if (record.content.scrollHeight <= value.height + 1) low = middle; else high = middle;
        }
        record.content.style.fontSize = px(Math.floor(low * 10) / 10);
      }
      record.overflow = record.content.scrollHeight > value.height + 1 || record.content.scrollWidth > value.width + 1;
      record.node.dataset.overflow = String(record.overflow);
      if (!record.node.clientWidth) record.textSignature = null;
    }
    function makeRow(key) {
      const node = element('div', 'ck-bar-row'); node.dataset.candidateId = key;
      const labels = element('div', 'ck-bar-labels'), name = element('span', 'ck-candidate-name'), leader = element('span', 'ck-leader-badge'); leader.hidden = true;
      const count = element('span', 'ck-vote-count'), number = element('strong', 'ck-count-number'), percent = element('span', 'ck-vote-percent');
      const role = element('div', 'ck-candidate-role'), track = element('div', 'ck-bar-track'), fill = element('div', 'ck-bar-fill');
      const delta = element('span', 'ck-vote-change'); delta.hidden = true; delta.setAttribute('aria-hidden', 'true');
      count.append(number, percent, delta); labels.append(name, leader, count); track.append(fill); node.append(labels, role, track);
      return {node, labels, name, leader, count, number, percent, role, track, fill, delta, target: null, displayed: 0, frame: null, changeAnimation: null};
    }
    function setCount(row, votes, animate) {
      if (row.target === votes) {
        if (!animate) { stopRow(row); row.number.textContent = String(votes); row.displayed = votes; }
        return;
      }
      const priorTarget = row.target, from = row.displayed; row.target = votes; row.node.dataset.votes = String(votes);
      stopRow(row);
      if (!animate || priorTarget === null || votes === from) { row.number.textContent = String(votes); row.displayed = votes; return; }
      const start = win.performance.now(), duration = 420;
      const step = time => {
        const progress = Math.min(1, (time - start) / duration);
        row.displayed = from + (votes - from) * (1 - (1 - progress) ** 3);
        const shown = String(Math.round(row.displayed)); if (row.number.textContent !== shown) row.number.textContent = shown;
        if (progress < 1) row.frame = win.requestAnimationFrame(step); else { row.frame = null; row.displayed = votes; }
      };
      row.frame = win.requestAnimationFrame(step);
      const difference = votes - priorTarget;
      row.delta.textContent = (difference > 0 ? '+' : '−') + Math.abs(difference); row.delta.hidden = false;
      if (row.delta.animate) {
        row.changeAnimation = row.delta.animate([{opacity: 0, transform: 'translateY(5px)'}, {opacity: 1, transform: 'translateY(0)', offset: 0.2}, {opacity: 0, transform: 'translateY(-10px)'}], {duration: 900, easing: 'ease-out'});
        row.changeAnimation.onfinish = () => { row.delta.hidden = true; row.changeAnimation = null; };
      } else row.delta.hidden = true;
    }
    function drawBars(record, value, snapshot, rows, page, pageSize, animate) {
      const node = record.node, visible = pageSize ? rows.slice(page * pageSize, (page + 1) * pageSize) : [];
      const columns = value.columns === 1 ? 1 : 2, totalRows = Math.max(1, Math.ceil(visible.length / columns));
      const gap = Math.min(56, value.width * 0.04), columnWidth = (value.width - gap * (columns - 1)) / columns;
      const chosenSize = clamp(value.fontSize, 12, 96, 30), roles = value.showRoles !== false;
      const anyRole = roles && visible.some(candidate => Boolean(String(candidate.role || '').trim()));
      const cellHeight = Math.min(value.height / totalRows, chosenSize * (anyRole ? 4.6 : 3.0));
      const offsetTop = Math.max(0, (value.height - cellHeight * totalRows) / 2);
      const size = Math.min(chosenSize, Math.max(10, (cellHeight - 12) / (anyRole ? 2.8 : 1.9)));
      const leadingVotes = Math.max(0, ...rows.map(candidate => numericVotes(candidate.votes)));
      const maximum = Layouts.barScaleMaximum(rows.map(candidate => numericVotes(candidate.votes)), snapshot.membersPresent, value.scaleMode);
      const leaderCount = leadingVotes ? rows.filter(candidate => numericVotes(candidate.votes) === leadingVotes).length : 0;
      const required = threshold(snapshot);
      const allKeys = new Set(rows.map((candidate, index) => String(candidate.id ?? 'candidate-' + index)));
      const visibleKeys = new Set();
      const barsFont = font(value.fontFamily);
      if (record.barsFont !== barsFont) { node.style.fontFamily = barsFont; record.barsFont = barsFont; }
      const palette = {
        color: safeColor(value.color, '#f0f2f4'), count: safeColor(value.countColor, '#f0f2f4'), muted: safeColor(value.mutedColor, '#b5bdc7'),
        bar: safeColor(value.barColor, '#738b6b'), reached: safeColor(value.reachedColor, '#b8d3a6'), leader: safeColor(value.leaderColor, safeColor(value.reachedColor, '#b8d3a6')), track: safeColor(value.trackColor, '#2a3034')
      };
      for (let index = 0; index < visible.length; index++) {
        const candidate = visible[index], key = String(candidate.id ?? 'candidate-' + (page * pageSize + index));
        visibleKeys.add(key); let row = record.rows.get(key);
        if (!row) { row = makeRow(key); record.rows.set(key, row); }
        const column = Math.floor(index / totalRows), position = index % totalRows, votes = numericVotes(candidate.votes);
        const reached = snapshot.sessionType !== 'motion' && required !== null && snapshot.membersPresent > 0 && votes >= required;
        const showRole = roles && Boolean(String(candidate.role || '').trim());
        const isLeader = snapshot.sessionType !== 'motion' && leadingVotes > 0 && votes === leadingVotes;
        row.node.style.width = px(columnWidth); row.node.style.height = px(cellHeight);
        row.node.style.transform = 'translate(' + (column * (columnWidth + gap)) + 'px,' + (offsetTop + position * cellHeight) + 'px)';
        row.node.style.fontSize = px(size); row.node.style.color = palette.color; row.node.classList.toggle('is-reached', reached); row.node.classList.toggle('is-leading', isLeader);
        row.leader.hidden = !isLeader; row.leader.textContent = leaderCount > 1 ? 'TIED LEAD' : 'LEADING';
        row.node.setAttribute('aria-label', String(candidate.name || '') + ', ' + votes + ' votes' + (isLeader ? (leaderCount > 1 ? ', tied for lead' : ', leading') : ''));
        const name = String(candidate.name || ''), percent = snapshot.membersPresent > 0 ? (votes / snapshot.membersPresent * 100).toFixed(1) + '%' : '—', role = String(candidate.role || '');
        if (row.name.textContent !== name) row.name.textContent = name; row.count.style.color = palette.count;
        if (row.percent.textContent !== percent) row.percent.textContent = percent;
        row.percent.hidden = value.showPercent === false; row.percent.style.color = palette.muted;
        if (row.role.textContent !== role) row.role.textContent = role; row.role.hidden = !showRole;
        row.role.style.color = palette.muted; row.role.style.top = px(size * 1.35 + 2);
        row.track.style.top = px(size * (showRole ? 2.25 : 1.4) + (showRole ? 5 : 3)); row.track.style.height = px(Math.max(4, Math.min(10, size * 0.26)));
        row.track.style.backgroundColor = palette.track; row.fill.style.backgroundColor = isLeader ? palette.leader : reached ? palette.reached : palette.bar;
        row.fill.style.width = Math.min(100, votes / maximum * 100) + '%'; row.delta.style.color = palette.reached;
        setCount(row, votes, animate);
        if (node.children[index] !== row.node) node.insertBefore(row.node, node.children[index] || null);
      }
      for (const [key, row] of record.rows) {
        if (!visibleKeys.has(key)) { stopRow(row); row.node.remove(); }
        if (!allKeys.has(key)) record.rows.delete(key);
      }
    }
    function render(snapshot, renderOptions = {}) {
      if (disposed) throw new Error('This screen renderer has been closed.');
      snapshot = snapshot && typeof snapshot === 'object' ? snapshot : {mode: 'blank'};
      const mode = Layouts.MODES.includes(snapshot.mode) ? snapshot.mode : 'blank';
      const layout = renderOptions.layout || snapshot.layout || defaults[mode];
      const pages = Layouts.pageCount(snapshot, layout), pageSize = mode === 'results' ? Layouts.pageSizeForLayout(layout) : 0;
      const requestedPage = Math.floor(clamp(renderOptions.page, 0, 1000000));
      const page = requestedPage % pages;
      const animate = renderOptions.animate !== false && !options.editor && options.reducedMotion !== true && !reduced?.matches && previous?.mode === mode && previous?.page === page;
      current = {mode, page, pages, pageSize, overflowIds: []}; recent = {snapshot, options: {...renderOptions, page}};
      root.dataset.mode = mode; root.dataset.motion = animate ? 'on' : 'off'; root.setAttribute('aria-label', mode === 'blank' ? 'Blank audience screen' : mode + ' audience screen');
      if (mode === 'blank') {
        root.style.backgroundColor = '#000000'; for (const record of objects.values()) disposeObject(record); objects.clear(); previous = current; return {...current};
      }
      root.style.backgroundColor = layout?.background === 'transparent' ? 'transparent' : safeColor(layout?.background, '#000000');
      const values = Array.isArray(layout?.elements) ? layout.elements.slice(0, 40) : [], used = new Set(), rows = candidates(snapshot);
      for (let index = 0; index < values.length; index++) {
        const value = values[index]; if (!value || !['text', 'image', 'shape', 'bars'].includes(value.type) || typeof value.id !== 'string' || used.has(value.id)) continue;
        used.add(value.id); let record = objects.get(value.id);
        if (record && record.type !== value.type) { disposeObject(record); objects.delete(value.id); record = null; }
        if (!record) { record = makeObject(value); objects.set(value.id, record); }
        const node = record.node;
        const geometry = [value.x, value.y, value.width, value.height, value.opacity, value.hidden].join('|');
        if (record.geometry !== geometry) {
          node.style.left = px(clamp(value.x, 0, Layouts.WIDTH)); node.style.top = px(clamp(value.y, 0, Layouts.HEIGHT));
          node.style.width = px(clamp(value.width, 1, Layouts.WIDTH, 1)); node.style.height = px(clamp(value.height, 1, Layouts.HEIGHT, 1));
          node.style.opacity = String(clamp(value.opacity, 0, 1, 1)); node.hidden = value.hidden === true;
          record.geometry = geometry;
        }
        if (root.children[index] !== node) root.insertBefore(node, root.children[index] || null);
        if (value.type === 'text') setText(record, value, snapshot, page, pages);
        else if (value.type === 'shape') { node.style.backgroundColor = safeColor(value.fill, '#b8d3a6'); node.style.borderRadius = px(clamp(value.radius, 0, 540)); }
        else if (value.type === 'image') {
          const input = value.binding === 'logoDataUrl' ? snapshot.logoDataUrl || value.src : value.src;
          if (input !== record.sourceInput) {
            record.sourceInput = input; const source = safeImage(input);
            if (source) record.image.src = source; else record.image.removeAttribute('src');
            record.image.hidden = !source;
          }
          record.image.style.objectFit = value.fit === 'cover' ? 'cover' : 'contain';
        } else if (value.hidden || value.opacity === 0) { for (const row of record.rows.values()) stopRow(row); }
        else drawBars(record, value, snapshot, rows, page, pageSize, animate);
      }
      for (const [id, record] of objects) if (!used.has(id)) { disposeObject(record); objects.delete(id); }
      current.overflowIds = [...objects].filter(([, record]) => record.type === 'text' && !record.node.hidden && record.overflow).map(([id]) => id);
      previous = current; return {...current};
    }
    async function whenReady() {
      await doc.fonts?.ready;
      await Promise.allSettled([...root.querySelectorAll('img[src]')].filter(image => !image.hidden).map(image => image.decode ? image.decode() : Promise.resolve()));
      await new Promise(resolve => win.requestAnimationFrame(() => win.requestAnimationFrame(resolve)));
      return true;
    }
    function motionChanged() { if (reduced?.matches && recent && !disposed) render(recent.snapshot, {...recent.options, animate: false}); }
    reduced?.addEventListener?.('change', motionChanged);
    return Object.freeze({render, whenReady, getState: () => ({...current, overflowIds: [...current.overflowIds]}), destroy: () => {
      if (disposed) return; disposed = true; reduced?.removeEventListener?.('change', motionChanged);
      for (const record of objects.values()) disposeObject(record); objects.clear(); root.classList.remove('ck-screen');
    }});
  }
  return Object.freeze({create, pageCount: Layouts.pageCount, pageSizeForLayout: Layouts.pageSizeForLayout});
});
