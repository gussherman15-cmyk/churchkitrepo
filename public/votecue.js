/* VoteCue: direct ChurchKit component. Saving and publication belong to the shell. */
(function (global) {
  'use strict';
  const MAX_COUNT = 1000000;
  const MAX_AUDIT = 20000;
  const MAX_IMAGE_BYTES = 2999900;
  const IMAGE_FIELDS = ['logoDataUrl', 'ballotLogoDataUrl', 'ballotLetterheadDataUrl'];
  const clone = value => structuredClone(value);
  const fail = message => { throw new Error(message); };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function plain(value, label, max = 300) {
    const result = value == null ? '' : value;
    if (typeof result !== 'string' || result.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(result)) fail(`${label} must be text of at most ${max} characters.`);
    return result;
  }
  function count(value, label) {
    if (value == null || value === '') return 0;
    if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value.trim()))) fail(`${label} must be a whole number from 0 to ${MAX_COUNT.toLocaleString()}.`);
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 0 || n > MAX_COUNT) fail(`${label} must be a whole number from 0 to ${MAX_COUNT.toLocaleString()}.`);
    return n;
  }
  function percentage(value) {
    const n = Number(value ?? 67);
    if (!Number.isFinite(n) || n <= 0 || n > 100 || (typeof value !== 'number' && typeof value !== 'string' && value != null)) fail('The passing threshold must be greater than 0 and no more than 100%.');
    return n;
  }
  function optionalThreshold(value) {
    if (value === null || value === undefined || value === '') return null;
    return percentage(value);
  }
  function choice(value, allowed, fallback, label) {
    if (value == null || value === '') return fallback;
    if (!allowed.includes(value)) fail(`${label} is not supported.`);
    return value;
  }
  function date(value, label) {
    if (value == null || value === '') return null;
    if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail(`${label} is not a valid date.`);
    return new Date(value).toISOString();
  }
  function imageData(value, label) {
    if (value == null || value === '') return '';
    if (typeof value !== 'string' || value.length > 4000000) fail(`${label} must be a PNG, JPEG or WebP image under 3 MB.`);
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!match || match[2].length % 4 !== 0) fail(`${label} must be an embedded PNG, JPEG or WebP image.`);
    let bytes;
    try { bytes = atob(match[2]); } catch { fail(`${label} contains invalid image data.`); }
    if (bytes.length > MAX_IMAGE_BYTES) fail(`${label} must be under 3 MB.`);
    const signatures = {png: bytes.startsWith('\x89PNG\r\n\x1a\n'), jpeg: bytes.startsWith('\xff\xd8\xff'), webp: bytes.startsWith('RIFF') && bytes.slice(8,12) === 'WEBP'};
    if (!signatures[match[1]]) fail(`${label} does not match its image format.`);
    return value;
  }
  function thresholdFor(members, pct) {
    members = count(members, 'Members present'); pct = percentage(pct);
    const [m, e = '0'] = String(pct).toLowerCase().split('e');
    const scale = (m.split('.')[1] || '').length - Number(e) + 2;
    const n = BigInt(members) * BigInt(m.replace('.','')) * (scale < 0 ? 10n ** BigInt(-scale) : 1n);
    const d = scale > 0 ? 10n ** BigInt(scale) : 1n;
    return Number((n + d - 1n) / d);
  }
  // Warnings are private to the VoteCue controller. They are never part of an
  // audience snapshot or ProPresenter message, and never block vote updates.
  function attendanceWarning(session) {
    const members = Number(session?.membersPresent);
    if (!Number.isSafeInteger(members) || members < 1) return '';
    const continued = 'The live audience results remain visible; review the tally if necessary.';
    if (session.sessionType === 'motion') {
      const votes = ['For','Against','Abstain'].reduce((sum, side) => sum + (Number(session.motionVotes?.[side]) || 0), 0);
      if (votes < members) return '';
      return 'Operator only — ' + votes + ' motion votes ' + (votes === members ? 'equal' : 'exceed') +
        ' the ' + members + ' members present. ' + continued;
    }
    const candidates = Array.isArray(session.candidates) ? session.candidates : [];
    const papers = Number(session.wholePapers) || 0;
    const atLimit = candidates.find(candidate => (Number(candidate.votes) || 0) + papers >= members);
    if (atLimit) {
      const tally = (Number(atLimit.votes) || 0) + papers;
      return 'Operator only — ' + atLimit.name + ' has ' + atLimit.votes + ' votes' +
        (papers ? ' plus ' + papers + ' whole no-vote papers' : '') +
        '; this ' + (tally === members ? 'equals' : 'exceeds') +
        ' the ' + members + ' members present. ' + continued;
    }
    const selections = candidates.reduce((sum, candidate) => sum + (Number(candidate.votes) || 0), 0) + papers;
    if (selections < members) return '';
    return 'Operator only — ' + selections + ' selections ' + (selections === members ? 'equal' : 'exceed') +
      ' the ' + members + ' members present. Multiple selections per voter may be expected. ' + continued;
  }
  function emptySession() {
    return {version:2,sessionTitle:'',sessionType:'election',membersPresent:0,thresholdPct:null,candidateOrder:'default',churchName:'',candidates:[],motionVotes:{For:0,Against:0,Abstain:0},wholePapers:0,auditLog:[],logoDataUrl:'',ballotLogoDataUrl:'',ballotLetterheadDataUrl:'',ballotNameSize:'auto',ballotCustomTitle:'',ballotCustomDate:'',ballotCustomInstructions:'',ballotCustomFooter:'',viewMode:'list',sessionStartTime:null};
  }
  function validateSession(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Choose a valid AGM or VoteCue session file.');
    const s = emptySession();
    s.sessionTitle = plain(input.sessionTitle ?? input.title, 'Session title');
    s.churchName = plain(input.churchName, 'Church name');
    s.sessionType = choice(input.sessionType, ['election','motion'], 'election', 'Session type');
    s.membersPresent = count(input.membersPresent, 'Members present');
    s.thresholdPct = optionalThreshold(input.thresholdPct);
    s.candidateOrder = choice(input.candidateOrder, ['default','alpha','leading'], 'default', 'Candidate order');
    s.viewMode = choice(input.viewMode, ['list','grid'], 'list', 'Tally layout');
    const candidates = input.candidates ?? [];
    if (!Array.isArray(candidates) || candidates.length > 200) fail('A session can have up to 200 candidates.');
    const used = new Set(); let next = 1;
    s.candidates = candidates.map((candidate, index) => {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) fail(`Candidate ${index + 1} is invalid.`);
      let id = candidate.id;
      if (!Number.isSafeInteger(id) || id < 1 || used.has(id)) { while (used.has(next)) next++; id = next++; }
      used.add(id);
      const name = plain(candidate.name, 'Candidate name', 200).trim();
      if (!name) fail(`Candidate ${index + 1} needs a name.`);
      return {id,name,role:plain(candidate.role, 'Candidate role',200).trim(),votes:count(candidate.votes, `${name}'s votes`),noVotes:count(candidate.noVotes, `${name}'s no-votes`)};
    });
    if (input.motionVotes != null && (typeof input.motionVotes !== 'object' || Array.isArray(input.motionVotes))) fail('The motion counts are invalid.');
    for (const side of ['For','Against','Abstain']) s.motionVotes[side] = count(input.motionVotes?.[side], `${side} votes`);
    s.wholePapers = count(input.wholePapers, 'Whole no-vote papers');
    if (input.auditLog != null && (!Array.isArray(input.auditLog) || input.auditLog.length > MAX_AUDIT)) fail(`The activity history must contain no more than ${MAX_AUDIT.toLocaleString()} entries.`);
    s.auditLog = (input.auditLog || []).map((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail(`Activity entry ${index + 1} is invalid.`);
      return {time:plain(entry.time || entry.timestamp, 'Activity time',128),action:plain(entry.action, 'Activity entry',1500),...(entry.timestamp ? {timestamp:date(entry.timestamp, 'Activity time')} : {})};
    });
    for (const key of IMAGE_FIELDS) s[key] = imageData(input[key], 'Logo');
    s.ballotNameSize = choice(input.ballotNameSize, ['auto','large','medium','small'], 'auto', 'Ballot text size');
    s.ballotCustomTitle = plain(input.ballotCustomTitle, 'Ballot title');
    s.ballotCustomDate = plain(input.ballotCustomDate, 'Ballot date',200);
    s.ballotCustomInstructions = plain(input.ballotCustomInstructions, 'Ballot instructions',4000);
    s.ballotCustomFooter = plain(input.ballotCustomFooter, 'Ballot footer',500);
    s.sessionStartTime = date(input.sessionStartTime, 'Session start time');
    return s;
  }
  function ordered(s) {
    const list = s.sessionType === 'motion' ? ['For','Against','Abstain'].map(name => ({name,role:'',votes:s.motionVotes[name]})) : s.candidates.slice();
    if (s.candidateOrder === 'alpha' && s.sessionType === 'election') list.sort((a,b) => a.name.localeCompare(b.name));
    if (s.candidateOrder === 'leading' && s.sessionType === 'election') list.sort((a,b) => b.votes - a.votes);
    return list;
  }
  function printFrame(title, body) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
      @page{size:A4;margin:16mm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;font-size:11pt;line-height:1.45;color:#151515;margin:0;background:white}h1{font-size:23pt;line-height:1.2;margin:7mm 0 3mm}h2{font-size:14pt;margin:8mm 0 3mm}p{margin:2mm 0 4mm}.muted{color:#555;font-size:10pt}.logo{display:block;max-width:100%;height:auto;max-height:28mm;object-fit:contain;margin:0 auto 5mm}.brand{font-size:14pt;font-weight:bold}.header{text-align:center;margin-bottom:8mm}.instructions{white-space:pre-wrap;padding:4mm 0;border-top:1px solid #aaa;border-bottom:1px solid #aaa}.meta{margin:5mm 0;padding:3mm 0;border-top:1px solid #aaa;border-bottom:1px solid #aaa}table{width:100%;border-collapse:collapse;table-layout:fixed}thead{display:table-header-group}th,td{padding:3mm;border:1px solid #aaa;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#efefef;font-size:10pt}tr{break-inside:avoid}.number{text-align:right;font-variant-numeric:tabular-nums}.ballot-list{list-style:none;padding:0;margin:0}.ballot-list li{padding:5mm 1mm;border-bottom:1px solid #bbb;break-inside:avoid}.ballot-role{font-size:10pt;color:#555;display:block;margin-top:1mm}.ballot-circle{display:inline-block;width:5mm;height:5mm;border:1.2px solid #222;margin-right:4mm;vertical-align:middle}.tally-row td{height:17mm}.signatures{display:flex;gap:15mm;margin-top:12mm}.signatures p{flex:1;padding-top:3mm;border-top:1px solid #555;font-size:10pt}.footer{white-space:pre-wrap;font-size:10pt;color:#444;margin-top:10mm}.audit{font-size:9pt;line-height:1.5}.audit li{margin-bottom:2mm;overflow-wrap:anywhere}footer{margin-top:12mm;padding-top:3mm;border-top:1px solid #bbb;font-size:9pt;color:#555} .check-cell{width:16mm}
    </style></head><body>${body}</body></html>`;
  }
  function buildPrintDocument(kind, input, options = {}) {
    const s = validateSession(input), rows = ordered(s), title = s.sessionTitle || (s.sessionType === 'motion' ? 'Motion vote' : 'Election');
    const required = s.thresholdPct === null ? null : thresholdFor(s.membersPresent,s.thresholdPct);
    const image = s.ballotLetterheadDataUrl || s.ballotLogoDataUrl || s.logoDataUrl;
    const header = `<div class="header">${image ? `<img class="logo" src="${esc(image)}" alt="">` : ''}${s.churchName ? `<div class="brand">${esc(s.churchName)}</div>` : ''}`;
    const meta = `<div class="meta"><strong>Members present:</strong> ${s.membersPresent}${s.sessionType === 'election' && required !== null ? ` &nbsp; <strong>Threshold:</strong> ${s.thresholdPct}% (${required} votes)` : ''}</div>`;
    const generated = `Prepared ${esc(new Date().toLocaleString('en-AU'))} · VoteCue`;
    if (kind === 'ballot') {
      if (s.sessionType === 'election' && !s.candidates.length) fail('Add a candidate before printing ballot papers.');
      const instructions = s.ballotCustomInstructions || (s.sessionType === 'motion' ? 'Mark one option. Return your completed ballot to the scrutineer.' : 'Cross out any name you do NOT wish to vote for. Return your completed ballot to the scrutineer.');
      const font = {large:22,medium:18,small:14}[s.ballotNameSize] || (rows.length > 16 ? 14 : rows.length > 9 ? 17 : 21);
      return printFrame('Ballot — ' + title, `${header}<h1>${esc(s.ballotCustomTitle || title)}</h1><p class="muted">${esc(s.ballotCustomDate || new Date().toLocaleDateString('en-AU',{day:'numeric',month:'long',year:'numeric'}))}</p></div><p class="instructions">${esc(instructions)}</p><ul class="ballot-list">${rows.map(c => `<li style="font-size:${font}pt">${s.sessionType === 'motion' ? '<span class="ballot-circle"></span>' : ''}${esc(c.name)}${c.role ? `<span class="ballot-role">${esc(c.role)}</span>` : ''}</li>`).join('')}</ul>${s.ballotCustomFooter ? `<p class="footer">${esc(s.ballotCustomFooter)}</p>` : ''}`);
    }
    if (kind === 'scrutineer') {
      return printFrame('Scrutineer sheet — ' + title, `${header}<h1>${esc(title)}</h1><p>Scrutineer counting sheet</p></div>${meta}<table><thead><tr><th style="width:30%">${s.sessionType === 'motion' ? 'Option' : 'Candidate'}</th><th>Tally marks</th><th style="width:16%">Total</th></tr></thead><tbody>${rows.map(c => `<tr class="tally-row"><td><strong>${esc(c.name)}</strong>${c.role ? `<br><span class="muted">${esc(c.role)}</span>` : ''}</td><td></td><td></td></tr>`).join('')}${s.sessionType === 'election' ? '<tr class="tally-row"><td>Whole no-vote papers</td><td></td><td></td></tr>' : ''}</tbody></table><div class="signatures"><p>Counted by / signature</p><p>Verified by / signature</p></div><footer>${generated}</footer>`);
    }
    if (kind === 'results') {
      const total = rows.reduce((n,c) => n+c.votes,0);
      const history = options.includeAudit && s.auditLog.length ? `<h2>Activity history</h2><ol class="audit">${s.auditLog.map(a => `<li>${esc(a.time)} — ${esc(a.action)}</li>`).join('')}</ol>` : '';
      return printFrame('Results — ' + title, `${header}<h1>${esc(title)}</h1><p>${s.sessionType === 'motion' ? 'Motion' : 'Election'} results</p></div>${meta}<table><thead><tr><th style="width:40%">${s.sessionType === 'motion' ? 'Option' : 'Candidate'}</th><th class="number" style="width:15%">Votes</th><th class="number" style="width:20%">% of members</th>${s.sessionType === 'election' && required !== null ? '<th>Threshold</th>' : ''}</tr></thead><tbody>${rows.map(c => `<tr><td><strong>${esc(c.name)}</strong>${c.role ? `<br><span class="muted">${esc(c.role)}</span>` : ''}</td><td class="number">${c.votes}</td><td class="number">${s.membersPresent ? (c.votes/s.membersPresent*100).toFixed(1)+'%' : '—'}</td>${s.sessionType === 'election' && required !== null ? `<td>${s.membersPresent ? c.votes >= required ? 'Reached' : 'Not reached' : 'Attendance not set'}</td>` : ''}</tr>`).join('')}</tbody></table><p class="footer">${s.sessionType === 'election' ? `Candidate selections recorded: ${total}. Whole no-vote papers: ${s.wholePapers}.\n${required === null ? 'Percentages use members present as the denominator. No passing threshold was set.' : 'Percentages and thresholds use members present as the denominator.'}` : `Votes counted: ${total}. Percentages use members present as the denominator.`}</p><div class="signatures"><p>Verified by / signature</p><p>Chair / signature</p></div>${history}<footer>${generated}</footer>`);
    }
    fail('Choose a ballot, scrutineer sheet or results report.');
  }

  function create(root, options = {}) {
    if (!root || typeof root.replaceChildren !== 'function') fail('VoteCue needs a workspace element.');
    const doc = root.ownerDocument;
    let state = emptySession(), busy = false, modalResolve = null, importPending = null;
    const fieldBindings = [], countBindings = new Map();
    root.classList.add('votecue');
    root.innerHTML = `
      <div class="vc-error" id="vc-error" role="alert" hidden></div>
      <section class="vc-card vc-setup">
        <div class="vc-section-heading"><h2>Session</h2><div class="vc-tabs" aria-label="Vote type"><button type="button" id="vc-type-election" aria-pressed="true">Election</button><button type="button" id="vc-type-motion" aria-pressed="false">Motion</button></div></div>
        <div class="vc-setup-grid"><label class="vc-title-field" for="vc-session-title">Session title<input id="vc-session-title" type="text" maxlength="300" placeholder="e.g. Deacon election"></label><label for="vc-members">Members present<input id="vc-members" type="number" min="0" max="1000000" step="1" inputmode="numeric" value="0"></label><label id="vc-threshold-field" for="vc-threshold">Passing threshold (%) <span class="vc-optional">(optional)</span><input id="vc-threshold" type="number" min="0" max="100" step="any" placeholder="Leave blank for none" value=""></label></div>
        <p id="vc-threshold-summary" class="vc-help">No passing threshold is required. Leave the field blank if you only want vote totals.</p>
      </section>
      <section class="vc-card vc-counting">
        <div class="vc-section-heading"><h2 id="vc-count-heading">Candidates</h2><div class="vc-list-options" id="vc-list-options"><label for="vc-order">Order<select id="vc-order"><option value="default">Added order</option><option value="alpha">Name A–Z</option><option value="leading">Most votes</option></select></label><label for="vc-view">Layout<select id="vc-view"><option value="list">List</option><option value="grid">Cards</option></select></label></div></div>
        <p id="vc-tally-warning" class="vc-warning vc-attendance-warning" role="alert" aria-live="assertive" hidden></p>
        <form id="vc-candidate-form" class="vc-add-form" novalidate><label for="vc-candidate-name">Candidate name<input id="vc-candidate-name" type="text" maxlength="200" autocomplete="off" placeholder="Full name" required></label><label for="vc-candidate-role">Role <span class="vc-optional">(optional)</span><input id="vc-candidate-role" type="text" maxlength="200" autocomplete="off" placeholder="e.g. Deacon"></label><button type="submit" id="vc-add-candidate" class="vc-button vc-primary">Add candidate</button></form>
        <div id="vc-add-status" class="vc-add-status" role="status" aria-live="polite"></div>
        <div id="vc-candidate-list" class="vc-candidate-list"></div>
        <div id="vc-motion-list" class="vc-motion-list" hidden></div>
        <div id="vc-no-votes" class="vc-no-votes"><div><strong>Whole no-vote papers</strong><p>Ballots with every candidate crossed out.</p></div><div id="vc-no-vote-controls"></div></div>
        <div class="vc-count-footer"><span id="vc-total">No candidates yet</span><button type="button" class="vc-link vc-danger-link" id="vc-reset-votes">Reset counts</button></div>
       </section>
      <details class="vc-card vc-details" id="vc-print-tools"><summary>Print previews & backup</summary><div class="vc-details-content"><p class="vc-help vc-print-guidance">Preview your documents in your default browser, then use the browser’s Print command (Ctrl+P) or Save as PDF.</p><div class="vc-tool-buttons"><button type="button" class="vc-button" id="vc-print-ballot">Preview ballot</button><button type="button" class="vc-button" id="vc-print-scrutineer">Preview scrutineer sheet</button><button type="button" class="vc-button" id="vc-print-results">Preview results</button></div><label class="vc-check"><input id="vc-report-audit" type="checkbox">Include activity history in the results report</label><div class="vc-tool-buttons vc-backup-tools"><button type="button" class="vc-button" id="vc-export-backup">Save backup</button><button type="button" class="vc-button" id="vc-import-backup">Import session</button><button type="button" class="vc-link vc-danger-link" id="vc-new-session">New session</button><input id="vc-import-file" type="file" accept=".json,application/json" hidden></div><p class="vc-help">Backups include the tally, activity history and ballot settings. Older AGM session files can be imported.</p></div></details>
      <details class="vc-card vc-details" id="vc-customize"><summary>Ballot & branding</summary><div class="vc-details-content">
        <label for="vc-church-name">Church or organisation<input id="vc-church-name" maxlength="300" placeholder="Optional"></label>
        <div class="vc-logo-grid" id="vc-logo-fields"></div>
        <div class="vc-custom-grid"><label for="vc-ballot-title">Ballot title<input id="vc-ballot-title" maxlength="300" placeholder="Use session title"></label><label for="vc-ballot-date">Date line<input id="vc-ballot-date" maxlength="200" placeholder="Use today's date"></label></div>
        <label for="vc-ballot-instructions">Voting instructions<textarea id="vc-ballot-instructions" maxlength="4000" rows="3" placeholder="Use the default instructions"></textarea></label>
        <div class="vc-custom-grid"><label for="vc-ballot-footer">Footer note<input id="vc-ballot-footer" maxlength="500" placeholder="Optional"></label><label for="vc-ballot-size">Candidate text size<select id="vc-ballot-size"><option value="auto">Auto-fit</option><option value="large">Large</option><option value="medium">Medium</option><option value="small">Small</option></select></label></div>
      </div></details>
      <details class="vc-card vc-details" id="vc-history"><summary id="vc-history-summary">Activity history</summary><div class="vc-details-content"><p class="vc-help" id="vc-history-info">Changes to this session appear here.</p><ol id="vc-history-list" class="vc-history-list"></ol></div></details>
      <dialog class="vc-dialog" id="vc-dialog" aria-labelledby="vc-dialog-title" aria-describedby="vc-dialog-description"><form method="dialog"><h2 id="vc-dialog-title"></h2><p id="vc-dialog-description"></p><div class="vc-dialog-actions"><button value="cancel" class="vc-button" id="vc-dialog-cancel">Cancel</button><button value="confirm" class="vc-button vc-primary" id="vc-dialog-confirm">Continue</button></div></form></dialog>
    `;
    const get = id => root.querySelector('#' + id);
    function showError(error) {
      const message = error?.message || String(error);
      get('vc-error').textContent = message; get('vc-error').hidden = false;
      if (typeof options.onError === 'function') options.onError(message);
      return message;
    }
    function clearError() { get('vc-error').hidden = true; }
    function guarded(fn) { return (...args) => { try { clearError(); return fn(...args); } catch (error) { showError(error); return false; } }; }
    function snapshot() { return clone(state); }
    function notify() { try { options.onChange?.(snapshot()); } catch (error) { showError(error); } }
    function record(action) {
      if (state.auditLog.length >= MAX_AUDIT) fail('This session has reached its activity-history limit. Save a backup and start a new session.');
      const time = new Date().toISOString(); state.sessionStartTime ||= time;
      state.auditLog.push({time,timestamp:time,action});
    }
    function commit(action, change, render = renderTallies) {
      if (state.auditLog.length >= MAX_AUDIT) fail('This session has reached its activity-history limit. Save a backup and start a new session.');
      change(); record(action); render(); renderHistorySummary(); notify();
    }
    function confirmAction(title, description, label) {
      if (modalResolve) return Promise.resolve(false);
      get('vc-dialog-title').textContent = title; get('vc-dialog-description').textContent = description; get('vc-dialog-confirm').textContent = label;
      const dialog = get('vc-dialog'); dialog.returnValue = 'cancel';
      return new Promise(resolve => {modalResolve = resolve; dialog.showModal(); get('vc-dialog-cancel').focus();});
    }
    get('vc-dialog').addEventListener('close', () => { const done = modalResolve; modalResolve = null; done?.(get('vc-dialog').returnValue === 'confirm'); });

    function renderSummary() {
      get('vc-type-election').setAttribute('aria-pressed',String(state.sessionType === 'election'));
      get('vc-type-motion').setAttribute('aria-pressed',String(state.sessionType === 'motion'));
      get('vc-threshold-field').hidden = state.sessionType !== 'election';
      get('vc-threshold-summary').textContent = state.sessionType === 'motion'
        ? (state.membersPresent ? 'Counting For, Against and Abstain for ' + state.membersPresent + ' members present.' : 'Enter attendance before showing live motion counts.')
        : state.thresholdPct === null
          ? 'No passing threshold selected. Candidate vote totals and the leader will still be shown.'
          : state.membersPresent
            ? thresholdFor(state.membersPresent, state.thresholdPct) + ' votes required · ' + state.thresholdPct + '% of ' + state.membersPresent + ' members present.'
            : 'Passing threshold selected. Enter attendance to calculate the number of votes required.';
      get('vc-list-options').hidden = state.sessionType !== 'election';
      get('vc-candidate-form').hidden = state.sessionType !== 'election';
      get('vc-add-status').hidden = state.sessionType !== 'election';
      get('vc-candidate-list').hidden = state.sessionType !== 'election';
      get('vc-motion-list').hidden = state.sessionType !== 'motion';
      get('vc-no-votes').hidden = state.sessionType !== 'election';
      get('vc-count-heading').textContent = state.sessionType === 'election' ? 'Candidates' : 'Count votes';
    }
    function renderFooter() {
      const total = state.sessionType === 'election' ? state.candidates.reduce((n,c) => n+c.votes,0) : Object.values(state.motionVotes).reduce((n,c) => n+c,0);
      get('vc-total').textContent = state.sessionType === 'election' ? `${state.candidates.length} candidate${state.candidates.length === 1 ? '' : 's'} · ${total} selections recorded` : `${total} votes counted`;
      const warning = attendanceWarning(state);
      const banner = get('vc-tally-warning');
      if (banner.textContent !== warning) banner.textContent = warning;
      banner.hidden = !warning;
      settleCandidateOrder();
    }
    function settleCandidateOrder() {
      if(state.sessionType!=='election'||state.candidateOrder!=='leading')return;
      const list=get('vc-candidate-list');
      // Keep a focused tally in place for repeated mouse clicks and keyboard
      // entry. Reorder the existing rows once the operator leaves that tally.
      if(list.contains(doc.activeElement))return;
      const rows=new Map([...list.children].filter(row=>row.dataset.candidateId).map(row=>[row.dataset.candidateId,row]));
      if(rows.size!==state.candidates.length)return;
      const orderedRows=ordered({...state,sessionType:'election'}).map(candidate=>rows.get(String(candidate.id)));
      if(orderedRows.some((row,index)=>row!==list.children[index]))list.append(...orderedRows);
    }
    get('vc-candidate-list').addEventListener('focusout',()=>setTimeout(settleCandidateOrder,0));
    function renderSettings() { renderSummary(); renderFooter(); }
    function controls(label, value, setValue, identity) {
      const box = doc.createElement('div'); box.className = 'vc-vote-controls';
      const minus = doc.createElement('button'); minus.type = 'button'; minus.className = 'vc-count-button vc-count-minus'; minus.textContent = '−1'; minus.setAttribute('aria-label','Subtract one vote from ' + label);
      const input = doc.createElement('input'); input.className = 'vc-count-input'; input.id = identity; input.type = 'number'; input.min = '0'; input.max = String(MAX_COUNT); input.step = '1'; input.inputMode = 'numeric'; input.value = String(value); input.setAttribute('aria-label',label + ' votes');
      const plus = doc.createElement('button'); plus.type = 'button'; plus.className = 'vc-count-button vc-count-plus'; plus.textContent = '+1'; plus.setAttribute('aria-label','Add one vote to ' + label);
      let current = value,feedbackTimer;
      const update = next => {
        next = count(next,label + ' votes'); input.removeAttribute('aria-invalid');
        if (current !== next) {setValue(next);box.classList.add('vc-count-changed');clearTimeout(feedbackTimer);feedbackTimer=setTimeout(()=>box.classList.remove('vc-count-changed'),240);}
        current = next; input.value = String(next); minus.disabled = next === 0;
      };
      countBindings.set(identity,{input,label,apply:update,value:()=>current});
      minus.disabled = value === 0;
      minus.addEventListener('click',guarded(() => update(Math.max(0,count(input.value,label+' votes')-1))));
      plus.addEventListener('click',guarded(() => update(count(input.value,label+' votes')+1)));
      input.addEventListener('change',() => {try {clearError();update(input.value);} catch (error) {input.setAttribute('aria-invalid','true');showError(error);}});
      input.addEventListener('keydown',event => {if (event.key === 'Enter') {event.preventDefault();input.blur();}});
      box.append(minus,input,plus); return box;
    }
    function renderTallies() {
      countBindings.clear();
      renderSummary();
      const list = get('vc-candidate-list'); list.replaceChildren(); list.classList.toggle('vc-grid',state.viewMode === 'grid');
      if (!state.candidates.length) {
        const empty = doc.createElement('div'); empty.className = 'vc-empty'; const heading = doc.createElement('strong'); heading.textContent = 'Add your first candidate'; const help = doc.createElement('p'); help.textContent = 'Enter a name above, then click Add candidate or press Enter.'; empty.append(heading,help); list.append(empty);
      }
      for (const candidate of ordered({...state,sessionType:'election'})) {
        const row = doc.createElement('div'); row.className = 'vc-candidate-row'; row.dataset.candidateId = String(candidate.id);
        const info = doc.createElement('div'); info.className = 'vc-candidate-info'; const name = doc.createElement('strong'); name.className = 'vc-candidate-name'; name.textContent = candidate.name; info.append(name);
        if (candidate.role) {const role=doc.createElement('span');role.className='vc-candidate-role';role.textContent=candidate.role;info.append(role);}
        const tally = controls(candidate.name,candidate.votes,next => {
          const target = state.candidates.find(c => c.id === candidate.id); if (!target) return;
          const previous = target.votes;
          // Keep controls mounted while tallying so keyboard and pointer focus do not jump.
          commit(`${target.name}: ${previous} → ${next} votes`,() => {target.votes=next;},renderFooter);
        },'vc-votes-'+candidate.id);
        const remove = doc.createElement('button'); remove.type='button';remove.className='vc-remove';remove.textContent='Remove';remove.setAttribute('aria-label','Remove '+candidate.name);
        remove.addEventListener('click',async() => {
          try {clearError();const current=state.candidates.find(c=>c.id===candidate.id);if(!current)return;
            if (current.votes && !await confirmAction('Remove candidate?',`Remove ${current.name} and their ${current.votes} recorded votes from this session?`,'Remove candidate'))return;
            commit(`Candidate removed: ${current.name} (${current.votes} votes)`,()=>{state.candidates=state.candidates.filter(c=>c.id!==current.id);});
          }catch(error){showError(error);}
        });
        row.append(info,tally,remove);list.append(row);
      }
      const motion = get('vc-motion-list');motion.replaceChildren();
      for (const side of ['For','Against','Abstain']) {
        const row=doc.createElement('div');row.className='vc-motion-row';const label=doc.createElement('strong');label.textContent=side;
        row.append(label,controls(side,state.motionVotes[side],next=>{const previous=state.motionVotes[side];commit(`${side}: ${previous} → ${next} votes`,()=>{state.motionVotes[side]=next;},renderFooter);},'vc-motion-'+side.toLowerCase()));motion.append(row);
      }
      get('vc-no-vote-controls').replaceChildren(controls('Whole no-vote papers',state.wholePapers,next=>{const previous=state.wholePapers;commit(`Whole no-vote papers: ${previous} → ${next}`,()=>{state.wholePapers=next;},renderFooter);},'vc-whole-papers'));
      renderFooter();
    }
    function renderHistorySummary() {
      get('vc-history-summary').textContent = 'Activity history' + (state.auditLog.length ? ` (${state.auditLog.length})` : '');
      if (get('vc-history').open) renderHistory();
    }
    function renderHistory() {
      const list=get('vc-history-list');list.replaceChildren();const recent=state.auditLog.slice(-50).reverse();
      get('vc-history-info').textContent=state.auditLog.length>50?'Showing the latest 50 changes. The full activity history is included in your backup.':state.auditLog.length?'Most recent changes appear first.':'Changes to this session appear here.';
      for(const entry of recent){const li=doc.createElement('li'),action=doc.createElement('span'),time=doc.createElement('time');action.textContent=entry.action;time.textContent=entry.timestamp?new Date(entry.timestamp).toLocaleString('en-AU'):entry.time;li.append(action,time);list.append(li);}
    }
    function renderImages() {
      for (const key of IMAGE_FIELDS) {
        const preview=get('vc-image-'+key),remove=get('vc-remove-'+key),caption=get('vc-image-caption-'+key);
        preview.hidden=!state[key]; remove.hidden=!state[key]; caption.textContent=state[key]?'Image added':'PNG, JPEG or WebP · under 3 MB';
        if(state[key])preview.src=state[key];else preview.removeAttribute('src');
      }
    }
    function renderAll() {
      const fields = {'vc-session-title':'sessionTitle','vc-members':'membersPresent','vc-threshold':'thresholdPct','vc-order':'candidateOrder','vc-view':'viewMode','vc-church-name':'churchName','vc-ballot-title':'ballotCustomTitle','vc-ballot-date':'ballotCustomDate','vc-ballot-instructions':'ballotCustomInstructions','vc-ballot-footer':'ballotCustomFooter','vc-ballot-size':'ballotNameSize'};
      for(const [id,key] of Object.entries(fields)){get(id).value=state[key] ?? '';get(id).removeAttribute('aria-invalid');}
      renderTallies();renderImages();renderHistorySummary();
    }
    function restore(value) {
      const next=validateSession(value);state=next;clearError();get('vc-add-status').textContent='';get('vc-candidate-name').value='';get('vc-candidate-role').value='';renderAll();return snapshot();
    }

    get('vc-candidate-form').addEventListener('submit',event => {
      event.preventDefault();
      try {
        clearError(); const name=plain(get('vc-candidate-name').value,'Candidate name',200).trim(),role=plain(get('vc-candidate-role').value,'Candidate role',200).trim();
        if(!name){get('vc-candidate-name').setAttribute('aria-invalid','true');get('vc-candidate-name').focus();fail('Enter a candidate name, then choose Add candidate.');}
        if(state.candidates.length>=200)fail('A session can have up to 200 candidates.');
        if(state.candidates.some(c=>c.name.toLocaleLowerCase()===name.toLocaleLowerCase())){get('vc-candidate-name').setAttribute('aria-invalid','true');get('vc-candidate-name').focus();fail(`${name} is already in this session. Use a distinct name if this is a different person.`);}
        commitPending();
        const used=new Set(state.candidates.map(c=>c.id));let id=1;while(used.has(id))id++;
        commit('Candidate added: '+name,()=>state.candidates.push({id,name,role,votes:0,noVotes:0}));
        get('vc-candidate-name').value='';get('vc-candidate-role').value='';get('vc-candidate-name').removeAttribute('aria-invalid');get('vc-add-status').textContent=name+' added.';get('vc-candidate-name').focus();
      }catch(error){get('vc-add-status').textContent='';showError(error);}
    });
    get('vc-candidate-name').addEventListener('input',()=>{get('vc-candidate-name').removeAttribute('aria-invalid');get('vc-add-status').textContent='';});
    for(const type of ['election','motion'])get('vc-type-'+type).addEventListener('click',guarded(()=>{commitPending();if(state.sessionType!==type)commit('Vote type changed to '+type,()=>{state.sessionType=type;});}));
    function field(id,key,validate,label,render=renderSettings) {
      fieldBindings.push({id,key,validate,label});
      const input=get(id);input.addEventListener('change',() => {try{clearError();const next=validate(input.value);input.removeAttribute('aria-invalid');if(next===state[key])return;if(render===renderTallies){commitPending();return;}commit(label,()=>{state[key]=next;},render);input.value=state[key] ?? '';}catch(error){input.setAttribute('aria-invalid','true');showError(error);}});
      if(input.tagName==='INPUT')input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();input.blur();}});
    }
    field('vc-session-title','sessionTitle',v=>plain(v,'Session title').trim(),'Session title updated');
    field('vc-members','membersPresent',v=>count(v,'Members present'),'Attendance updated');
    field('vc-threshold','thresholdPct',optionalThreshold,'Optional passing threshold updated');
    field('vc-order','candidateOrder',v=>choice(v,['default','alpha','leading'],'default','Candidate order'),'Candidate order changed',renderTallies);
    field('vc-view','viewMode',v=>choice(v,['list','grid'],'list','Tally layout'),'Tally layout changed',renderTallies);
    field('vc-church-name','churchName',v=>plain(v,'Church name'),'Church branding updated');
    for(const [id,key,label,max]of [['vc-ballot-title','ballotCustomTitle','Ballot title',300],['vc-ballot-date','ballotCustomDate','Ballot date',200],['vc-ballot-instructions','ballotCustomInstructions','Ballot instructions',4000],['vc-ballot-footer','ballotCustomFooter','Ballot footer',500]])field(id,key,v=>plain(v,label,max),label+' updated');
    field('vc-ballot-size','ballotNameSize',v=>choice(v,['auto','large','medium','small'],'auto','Ballot text size'),'Ballot text size updated');
    get('vc-history').addEventListener('toggle',()=>{if(get('vc-history').open)renderHistory();});

    for(const [key,title]of [['logoDataUrl','Audience logo'],['ballotLogoDataUrl','Ballot logo'],['ballotLetterheadDataUrl','Letterhead']]){
      const box=doc.createElement('div');box.className='vc-logo-field';const label=doc.createElement('label');label.htmlFor='vc-file-'+key;label.textContent=title;
      const file=doc.createElement('input');file.id='vc-file-'+key;file.type='file';file.accept='image/png,image/jpeg,image/webp';
      const preview=doc.createElement('img');preview.id='vc-image-'+key;preview.className='vc-logo-preview';preview.alt=title;preview.hidden=true;
      const caption=doc.createElement('p');caption.id='vc-image-caption-'+key;caption.className='vc-help';
      const remove=doc.createElement('button');remove.type='button';remove.id='vc-remove-'+key;remove.className='vc-link';remove.textContent='Remove image';remove.hidden=true;
      file.addEventListener('change',async()=>{
        const selected=file.files?.[0];if(!selected)return;
        try{clearError();if(selected.size>MAX_IMAGE_BYTES||!['image/png','image/jpeg','image/webp'].includes(selected.type))fail('Choose a PNG, JPEG or WebP image under 3 MB.');
          const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('The image could not be read.'));reader.readAsDataURL(selected);});
          const valid=imageData(data,title);await new Promise((resolve,reject)=>{const image=new Image();image.onload=resolve;image.onerror=()=>reject(new Error('The selected image could not be decoded.'));image.src=valid;});
          commit(title+' updated',()=>{state[key]=valid;},renderImages);
        }catch(error){showError(error);}finally{file.value='';}
      });
      remove.addEventListener('click',guarded(()=>commit(title+' removed',()=>{state[key]='';},renderImages)));
      box.append(label,file,preview,caption,remove);get('vc-logo-fields').append(box);
    }
    get('vc-reset-votes').addEventListener('click',async()=>{
      try{clearError();const type=state.sessionType;if(!await confirmAction('Reset counts?',type==='election'?'Set every candidate count and whole no-vote papers to zero? Candidate names and activity history will be kept.':'Set For, Against and Abstain to zero? Activity history will be kept.','Reset counts'))return;
        commit('All '+type+' counts reset to zero',()=>{if(type==='election'){state.candidates.forEach(c=>{c.votes=0;c.noVotes=0;});state.wholePapers=0;}else state.motionVotes={For:0,Against:0,Abstain:0};});
      }catch(error){showError(error);}
    });
    get('vc-new-session').addEventListener('click',async()=>{
      try{clearError();if(!await confirmAction('Start a new session?','This clears the current title, candidates, counts and activity history. Save a backup first if you need them. Your branding and ballot design will be kept.','Start new session'))return;
        const previous=state;const next=emptySession();for(const key of [...IMAGE_FIELDS,'churchName','ballotNameSize','ballotCustomInstructions','ballotCustomFooter'])next[key]=previous[key];state=next;record('New session started');renderAll();notify();get('vc-session-title').focus();
      }catch(error){showError(error);}
    });
    function exportBackup() {
      commitPending();
      const data=snapshot();const name=(data.sessionTitle||'VoteCue-session').replace(/[^a-zA-Z0-9_-]/g,'-').slice(0,100)+'-'+new Date().toISOString().slice(0,10)+'.json';
      const text=JSON.stringify({...data,savedAt:new Date().toISOString()},null,2);
      if(typeof options.onDownload==='function')return options.onDownload({name,text,type:'application/json'});
      const url=URL.createObjectURL(new Blob([text],{type:'application/json'}));const a=doc.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);return data;
    }
    get('vc-export-backup').addEventListener('click',guarded(exportBackup));
    get('vc-import-backup').addEventListener('click',()=>get('vc-import-file').click());
    get('vc-import-file').addEventListener('change',async event=>{
      const file=event.target.files?.[0];if(!file)return;
      try{clearError();if(file.size>16*1024*1024)fail('The session file is larger than 16 MB.');let value;try{value=JSON.parse(await file.text());}catch{fail('The selected file is not valid JSON. Choose an AGM or VoteCue session backup.');}
        importPending=validateSession(value);if(!await confirmAction('Import session?',`Replace the current session with “${importPending.sessionTitle||'Untitled session'}”? Save a backup first if you need the current tally.`,'Import session'))return;
        restore(importPending);if(state.auditLog.length<MAX_AUDIT)record('Session imported from backup');renderHistorySummary();notify();get('vc-add-status').textContent='Session imported.';
      }catch(error){showError(error);}finally{importPending=null;event.target.value='';}
    });
    for(const kind of ['ballot','scrutineer','results'])get('vc-print-'+kind).addEventListener('click',async()=>{
      if(busy)return;const button=get('vc-print-'+kind);busy=true;button.disabled=true;
      try{clearError();commitPending();const html=buildPrintDocument(kind,snapshot(),{includeAudit:get('vc-report-audit').checked});if(typeof options.onPrint!=='function')fail('Print preview is unavailable. Open VoteCue inside ChurchKit.');await options.onPrint(html);}catch(error){showError(error);}finally{busy=false;button.disabled=false;}
    });
    function commitPending() {
      const fields=[],counts=[];
      try {
        // Validate every pending field before committing any of them. In
        // particular, Enter/Publish must not send an earlier exact count.
        for(const binding of fieldBindings){const input=get(binding.id);let value;try{value=binding.validate(input.value);input.removeAttribute('aria-invalid');}catch(error){input.setAttribute('aria-invalid','true');input.focus();throw error;}if(value!==state[binding.key])fields.push({...binding,value});}
        for(const [id,binding]of countBindings){if(binding.input.closest('[hidden]'))continue;let value;try{value=count(binding.input.value,binding.label+' votes');binding.input.removeAttribute('aria-invalid');}catch(error){binding.input.setAttribute('aria-invalid','true');binding.input.focus();throw error;}if(value!==binding.value())counts.push({id,value});}
        if(state.auditLog.length+(fields.length?1:0)+counts.length>MAX_AUDIT)fail('This session has reached its activity-history limit. Save a backup and start a new session.');
        clearError();
        if(fields.length)commit('Session settings updated',()=>{for(const field of fields)state[field.key]=field.value;},renderAll);
        for(const pending of counts)countBindings.get(pending.id)?.apply(pending.value);
        return snapshot();
      } catch(error) {showError(error);throw error;}
    }
    renderAll();
    return Object.freeze({restore,snapshot,commitPending,exportBackup,validate:validateSession,printDocument:(kind,opts)=>buildPrintDocument(kind,snapshot(),opts)});
  }
  const api=Object.freeze({create,validateSession,thresholdFor,buildPrintDocument,emptySession,attendanceWarning});
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(global)global.ChurchKitVoteUI=api;
})(typeof window!=='undefined'?window:null);
