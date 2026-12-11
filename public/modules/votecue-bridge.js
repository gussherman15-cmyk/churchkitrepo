/* VoteCue adapter for the original AGM controller. It never publishes output. */
(() => {
  'use strict';
  const MAX_COUNT = 1000000;
  const MAX_IMAGE_BYTES = 2999900;
  const MAX_IMAGE_DATA_CHARS = 4000000;
  const MAX_AUDIT = 20000;
  const ballotFields = ['ballotCustomTitle', 'ballotCustomDate', 'ballotCustomInstructions', 'ballotCustomFooter'];
  let restoring = false;
  let changeTimer;

  // Convert the entered decimal percentage to a rational before rounding up.
  // Floating-point products such as 250 * 0.644 must not require an extra vote.
  window.exactThreshold = function (members, percent) {
    if (!Number.isSafeInteger(members) || members < 0 || typeof percent !== 'number' || !Number.isFinite(percent) || percent <= 0 || percent > 100) fail('Attendance or passing threshold is invalid.');
    const [coefficient, exponent = '0'] = String(percent).split(/[eE]/);
    const [whole, fraction = ''] = coefficient.split('.');
    const scale = fraction.length - Number(exponent) + 2;
    let numerator = BigInt(members) * BigInt(whole + fraction);
    let denominator = 1n;
    if (scale >= 0) denominator = 10n ** BigInt(scale);
    else numerator *= 10n ** BigInt(-scale);
    return Number((numerator + denominator - 1n) / denominator);
  };

  function element(id) { return document.getElementById(id); }
  function fail(message) { throw new Error(message); }
  function plain(value, label, limit = 500, fallback = '') {
    const text = value == null ? fallback : value;
    if (typeof text !== 'string' || text.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) fail(`${label} must be plain text of at most ${limit} characters.`);
    return text;
  }
  function count(value, label, fallback = 0) {
    const number = value == null ? fallback : value;
    if (!Number.isSafeInteger(number) || number < 0 || number > MAX_COUNT) fail(`${label} must be a whole number from 0 to ${MAX_COUNT.toLocaleString()}.`);
    return number;
  }
  function inputCount(value, label) {
    if (typeof value === 'string' && !/^\d+$/.test(value.trim())) fail(`${label} must be a nonnegative whole number.`);
    return count(Number(value), label);
  }
  function choice(value, choices, fallback, label) {
    const selected = value == null ? fallback : value;
    if (!choices.includes(selected)) fail(`${label} is not supported.`);
    return selected;
  }
  function imageData(value, label) {
    if (value == null || value === '') return '';
    if (typeof value !== 'string' || value.length > MAX_IMAGE_DATA_CHARS) fail(`${label} must be a PNG, JPEG or WebP image under 3 MB.`);
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!match || match[2].length % 4 !== 0) fail(`${label} must be an embedded PNG, JPEG or WebP image.`);
    let bytes;
    try { bytes = atob(match[2]); } catch { fail(`${label} contains invalid image data.`); }
    if (bytes.length > MAX_IMAGE_BYTES) fail(`${label} must be under 3 MB.`);
    const png = bytes.startsWith('\x89PNG\r\n\x1a\n');
    const jpeg = bytes.startsWith('\xff\xd8\xff');
    const webp = bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP';
    if (!({ png, jpeg, webp })[match[1]]) fail(`${label} does not match its image format.`);
    return value;
  }
  function timestamp(value, label) {
    if (value == null || value === '') return null;
    if (typeof value !== 'string' && !(value instanceof Date)) fail(`${label} must be a valid date and time.`);
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) fail(`${label} must be a valid date and time.`);
    return date.toISOString();
  }
  function validate(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Choose a valid AGM session JSON file.');
    const candidateList = value.candidates == null ? [] : value.candidates;
    if (!Array.isArray(candidateList) || candidateList.length > 200) fail('A session can contain up to 200 candidates.');
    const used = new Set();
    let next = 1;
    const safeCandidates = candidateList.map((candidate, index) => {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) fail(`Candidate ${index + 1} is invalid.`);
      let id = candidate.id;
      if (!Number.isSafeInteger(id) || id < 1 || used.has(id)) {
        while (used.has(next)) next++;
        id = next++;
      }
      used.add(id);
      const name = plain(candidate.name, 'Candidate name', 200).trim();
      if (!name) fail(`Candidate ${index + 1} needs a name.`);
      return { id, name, role: plain(candidate.role, 'Candidate role', 200).trim(), votes: count(candidate.votes, `${name}'s votes`), noVotes: count(candidate.noVotes, `${name}'s no-votes`) };
    });
    const percent = value.thresholdPct == null ? 67 : value.thresholdPct;
    if (typeof percent !== 'number' || !Number.isFinite(percent) || percent <= 0 || percent > 100) fail('Passing threshold must be greater than 0 and no more than 100 percent.');
    const motion = value.motionVotes == null ? {} : value.motionVotes;
    if (!motion || typeof motion !== 'object' || Array.isArray(motion)) fail('Motion votes are invalid.');
    const log = value.auditLog == null ? [] : value.auditLog;
    if (!Array.isArray(log) || log.length > MAX_AUDIT) fail(`The activity log can contain up to ${MAX_AUDIT.toLocaleString()} entries.`);
    const safeLog = log.map((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail(`Activity log entry ${index + 1} is invalid.`);
      const safe = { time: plain(entry.time || entry.timestamp, 'Activity time', 128), action: plain(entry.action, 'Activity action', 1500) };
      // Retain old time-only entries as imported. New entries always include ISO timestamps.
      if (entry.timestamp != null) safe.timestamp = timestamp(entry.timestamp, 'Activity timestamp');
      return safe;
    });
    const title = plain(value.sessionTitle ?? value.title, 'Session title', 300);
    const result = {
      version: 2,
      sessionType: choice(value.sessionType, ['election', 'motion'], 'election', 'Session type'),
      sessionTitle: title,
      title,
      membersPresent: count(value.membersPresent, 'Members present'),
      thresholdPct: percent,
      candidateOrder: choice(value.candidateOrder, ['default', 'alpha', 'leading'], 'default', 'Candidate order'),
      churchName: plain(value.churchName, 'Church name', 300),
      candidates: safeCandidates,
      motionVotes: { For: count(motion.For, 'Votes for'), Against: count(motion.Against, 'Votes against'), Abstain: count(motion.Abstain, 'Abstentions') },
      wholePapers: count(value.wholePapers, 'Whole no-vote papers'),
      auditLog: safeLog,
      logoDataUrl: imageData(value.logoDataUrl, 'Presenter logo'),
      ballotLogoDataUrl: imageData(value.ballotLogoDataUrl, 'Ballot logo'),
      ballotLetterheadDataUrl: imageData(value.ballotLetterheadDataUrl, 'Ballot letterhead'),
      sessionStartTime: timestamp(value.sessionStartTime, 'Session start time'),
      ballotNameSize: choice(value.ballotNameSize, ['auto', 'large', 'medium', 'small'], 'auto', 'Ballot name size'),
      ballotCustomTitle: plain(value.ballotCustomTitle, 'Ballot title', 300),
      ballotCustomDate: plain(value.ballotCustomDate, 'Ballot date', 200),
      ballotCustomInstructions: plain(value.ballotCustomInstructions, 'Ballot instructions', 4000),
      ballotCustomFooter: plain(value.ballotCustomFooter, 'Ballot footer', 500),
      viewMode: choice(value.viewMode, ['list', 'grid'], 'list', 'Tally view'),
      resultsRevealed: false
    };
    return result;
  }

  function snapshot() {
    return {
      version: 2, sessionType, sessionTitle, title: sessionTitle, membersPresent, thresholdPct, candidateOrder, churchName,
      candidates: candidates.map(candidate => ({ id: candidate.id, name: candidate.name, role: candidate.role, votes: candidate.votes, noVotes: candidate.noVotes || 0 })),
      motionVotes: { For: motionVotes.For, Against: motionVotes.Against, Abstain: motionVotes.Abstain },
      wholePapers, auditLog: auditLog.map(entry => ({ ...entry })), logoDataUrl, ballotLogoDataUrl, ballotLetterheadDataUrl,
      sessionStartTime: sessionStartTime ? new Date(sessionStartTime).toISOString() : null,
      ballotCustomTitle: element('ballotCustomTitle').value,
      ballotCustomDate: element('ballotCustomDate').value,
      ballotCustomInstructions: element('ballotCustomInstructions').value,
      ballotCustomFooter: element('ballotCustomFooter').value,
      ballotNameSize, viewMode, resultsRevealed: false
    };
  }

  function showError(error) {
    const box = element('churchkitVoteError');
    box.textContent = error?.message || String(error);
    box.hidden = false;
    box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function clearError() { element('churchkitVoteError').hidden = true; }
  function guarded(action) {
    return (...args) => { try { clearError(); return action(...args); } catch (error) { showError(error); return false; } };
  }
  function changed() {
    if (restoring || window.parent === window) return;
    clearTimeout(changeTimer);
    window.parent.postMessage({ type: 'churchkit:election-change', session: snapshot() }, window.location.origin);
  }
  function audit(action) {
    if (auditLog.length >= MAX_AUDIT) fail('This session has reached its activity-log limit. Save it before starting another session.');
    const time = new Date().toISOString();
    if (!sessionStartTime) sessionStartTime = new Date(time);
    auditLog.push({ time, timestamp: time, action });
  }
  function logoUI(prefix, data) {
    const image = element(prefix + 'Img');
    const placeholder = element(prefix + 'Placeholder');
    if (data) image.src = data;
    else image.removeAttribute('src');
    image.style.display = data ? 'block' : 'none';
    placeholder.style.display = data ? 'none' : 'block';
  }
  function paint() {
    element('sessionDisplay').textContent = sessionTitle;
    element('typeElection').classList.toggle('active', sessionType === 'election');
    element('typeMotion').classList.toggle('active', sessionType === 'motion');
    element('orderField').style.display = sessionType === 'election' ? '' : 'none';
    element('electionPanel').style.display = sessionType === 'election' ? 'block' : 'none';
    element('motionPanel').style.display = sessionType === 'motion' ? 'block' : 'none';
    for (const [id, order] of [['orderDefault','default'], ['orderAlpha','alpha'], ['orderLeading','leading']]) element(id).classList.toggle('active', candidateOrder === order);
    element('viewList').classList.toggle('active', viewMode === 'list');
    element('viewGrid').classList.toggle('active', viewMode === 'grid');
    for (const size of ['Auto', 'Large', 'Medium', 'Small']) element('ballotSize' + size).classList.toggle('active', ballotNameSize === size.toLowerCase());
    renderCandidates(); renderMotion(); renderWholePapers(); updatePreview();
    logoUI('logo', logoDataUrl); logoUI('ballotLogo', ballotLogoDataUrl); logoUI('ballotLetterhead', ballotLetterheadDataUrl);
  }
  function restore(value) {
    const state = validate(value); // Validate completely before changing any current state.
    restoring = true;
    clearTimeout(changeTimer);
    try {
      sessionType = state.sessionType; sessionTitle = state.sessionTitle;
      membersPresent = state.membersPresent; thresholdPct = state.thresholdPct;
      candidateOrder = state.candidateOrder; churchName = state.churchName;
      candidates = state.candidates; motionVotes = state.motionVotes; wholePapers = state.wholePapers; auditLog = state.auditLog;
      logoDataUrl = state.logoDataUrl; ballotLogoDataUrl = state.ballotLogoDataUrl; ballotLetterheadDataUrl = state.ballotLetterheadDataUrl;
      sessionStartTime = state.sessionStartTime ? new Date(state.sessionStartTime) : null;
      ballotNameSize = state.ballotNameSize; viewMode = state.viewMode; resultsRevealed = false;
      element('sessionTitle').value = sessionTitle;
      element('membersPresent').value = membersPresent;
      element('thresholdPct').value = thresholdPct;
      element('churchName').value = churchName;
      for (const id of ballotFields) element(id).value = state[id];
      paint(); clearError();
    } finally { restoring = false; }
    return snapshot();
  }

  // All original broadcasts become a private state update to the unified shell.
  broadcast = function () { changed(); };
  toggleReveal = function () { resultsRevealed = false; };
  escHtml = function (value) { return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]); };

  applySetup = guarded(() => {
    const nextMembers = inputCount(element('membersPresent').value || '0', 'Members present');
    const rawPercent = element('thresholdPct').value.trim();
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(rawPercent)) fail('Enter a passing threshold greater than 0 and no more than 100 percent.');
    const nextPercent = Number(rawPercent);
    if (!Number.isFinite(nextPercent) || nextPercent <= 0 || nextPercent > 100) fail('Passing threshold must be greater than 0 and no more than 100 percent.');
    const nextTitle = plain(element('sessionTitle').value, 'Session title', 300).trim() || 'AGM Vote';
    audit(`${sessionStartTime ? 'Session setup updated' : 'Session started'}: ${nextTitle}; ${nextMembers} members present; threshold ${nextPercent}%.`);
    sessionTitle = nextTitle; membersPresent = nextMembers; thresholdPct = nextPercent;
    // Applying setup preserves existing candidates, motion counts, history and start time.
    paint(); broadcast('setup');
  });
  applyBranding = guarded(() => {
    const nextName = plain(element('churchName').value, 'Church name', 300).trim();
    if (nextName === churchName) return;
    audit('Church branding updated'); churchName = nextName; broadcast('branding');
  });
  setType = guarded(type => {
    choice(type, ['election', 'motion'], 'election', 'Session type');
    if (sessionType === type) return;
    audit(`Session type changed to ${type}`); sessionType = type; paint(); broadcast('setup');
  });
  setOrder = guarded(order => {
    choice(order, ['default', 'alpha', 'leading'], 'default', 'Candidate order');
    candidateOrder = order; paint(); broadcast('order');
  });
  setView = guarded(mode => {
    viewMode = choice(mode, ['list', 'grid'], 'list', 'Tally view'); paint(); broadcast('view');
  });
  addCandidate = guarded(() => {
    const name = plain(element('newName').value, 'Candidate name', 200).trim();
    if (!name) return;
    const role = plain(element('newRole').value, 'Candidate role', 200).trim();
    if (candidates.length >= 200) fail('A session can contain up to 200 candidates.');
    const used = new Set(candidates.map(candidate => candidate.id));
    let id = 1; while (used.has(id)) id++;
    audit(`Candidate added: ${name}`);
    candidates.push({ id, name, role, votes: 0, noVotes: 0 });
    element('newName').value = ''; element('newRole').value = '';
    renderCandidates(); broadcast('add', { name, role });
  });
  removeCandidate = guarded(id => {
    const candidate = candidates.find(item => item.id === id);
    if (!candidate) return;
    if (candidate.votes && !confirm(`Remove ${candidate.name} and their ${candidate.votes} recorded votes?`)) return;
    audit(`Candidate removed: ${candidate.name} (${candidate.votes} votes)`);
    candidates = candidates.filter(item => item.id !== id);
    renderCandidates(); broadcast('remove');
  });
  adjustVote = guarded((id, delta) => {
    if (!Number.isSafeInteger(delta)) fail('Vote adjustment must be a whole number.');
    const candidate = candidates.find(item => item.id === id); if (!candidate) return;
    const next = count(Math.max(0, candidate.votes + delta), 'Votes');
    if (next === candidate.votes) return;
    audit(`${candidate.name}: ${candidate.votes} → ${next} votes`);
    candidate.votes = next; renderCandidates(); broadcast('vote');
  });
  setVote = guarded((id, value) => {
    const candidate = candidates.find(item => item.id === id); if (!candidate) return;
    let next; try { next = inputCount(value, 'Votes'); } catch (error) { renderCandidates(); throw error; }
    if (next === candidate.votes) return;
    audit(`${candidate.name}: ${candidate.votes} → ${next} votes (exact count)`);
    candidate.votes = next; renderCandidates(); broadcast('vote');
  });
  adjustWholePapers = guarded(delta => {
    if (!Number.isSafeInteger(delta)) fail('Paper adjustment must be a whole number.');
    const next = count(Math.max(0, wholePapers + delta), 'Whole no-vote papers'); if (next === wholePapers) return;
    audit(`Whole no-vote papers: ${wholePapers} → ${next}`);
    wholePapers = next; renderWholePapers(); broadcast('vote');
  });
  setWholePapers = guarded(value => {
    let next; try { next = inputCount(value, 'Whole no-vote papers'); } catch (error) { renderWholePapers(); throw error; }
    if (next === wholePapers) return;
    audit(`Whole no-vote papers: ${wholePapers} → ${next} (exact count)`);
    wholePapers = next; renderWholePapers(); broadcast('vote');
  });
  adjustMotion = guarded((side, delta) => {
    if (!['For','Against','Abstain'].includes(side) || !Number.isSafeInteger(delta)) fail('Motion vote adjustment is invalid.');
    const next = count(Math.max(0, motionVotes[side] + delta), `${side} votes`); if (next === motionVotes[side]) return;
    audit(`${side}: ${motionVotes[side]} → ${next} votes`);
    motionVotes[side] = next; renderMotion(); broadcast('motion');
  });
  confirmReset = guarded(() => {
    if (!confirm('Reset the current vote counts to zero? The previous counts will remain in the activity log.')) return;
    audit(sessionType === 'election'
      ? `Election counts reset to zero: ${candidates.length} candidates; previous total candidate votes=${candidates.reduce((sum, candidate) => sum + candidate.votes, 0)}; no-vote papers=${wholePapers}. Individual changes remain in the preceding activity log.`
      : `Motion counts reset: For=${motionVotes.For}; Against=${motionVotes.Against}; Abstain=${motionVotes.Abstain}`);
    if (sessionType === 'election') { candidates.forEach(candidate => { candidate.votes = 0; candidate.noVotes = 0; }); wholePapers = 0; }
    else motionVotes = { For: 0, Against: 0, Abstain: 0 };
    paint(); broadcast('reset');
  });
  clearAll = guarded(() => {
    if (!confirm('Remove all candidates and clear vote counts? The activity log will be kept.')) return;
    audit(`Session cleared: ${candidates.length} candidates; For=${motionVotes.For}; Against=${motionVotes.Against}; Abstain=${motionVotes.Abstain}; no-vote papers=${wholePapers}`);
    candidates = []; motionVotes = { For: 0, Against: 0, Abstain: 0 }; wholePapers = 0;
    paint(); broadcast('clear');
  });
  updatePreview = function () {
    const number = Number(element('membersPresent').value);
    const percent = Number(element('thresholdPct').value);
    const preview = element('thresholdPreview');
    preview.textContent = Number.isSafeInteger(number) && number > 0 && percent > 0 && percent <= 100
      ? `${percent}% of ${number} members present = ${exactThreshold(number, percent)} votes required. Attendance is the denominator.`
      : 'Enter attendance to calculate the passing threshold. The percentage is based on members present.';
    preview.style.color = 'var(--text-muted)';
  };

  async function uploadImage(input, target, prefix, label) {
    const file = input.files?.[0]; if (!file) return;
    try {
      clearError();
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > MAX_IMAGE_BYTES) fail(`${label} must be a PNG, JPEG or WebP image under 3 MB.`);
      const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('Could not read the selected image.')); reader.readAsDataURL(file); });
      const safe = imageData(data, label);
      audit(`${label} updated`); target(safe); logoUI(prefix, safe); broadcast('branding');
    } catch (error) { showError(error); }
    finally { input.value = ''; }
  }
  handleLogo = input => uploadImage(input, data => { logoDataUrl = data; }, 'logo', 'Presenter logo');
  handleBallotLogo = input => uploadImage(input, data => { ballotLogoDataUrl = data; }, 'ballotLogo', 'Ballot logo');
  handleBallotLetterhead = input => uploadImage(input, data => { ballotLetterheadDataUrl = data; }, 'ballotLetterhead', 'Ballot letterhead');
  clearLogo = guarded(() => { if (!logoDataUrl) return; audit('Presenter logo removed'); logoDataUrl = ''; logoUI('logo', ''); broadcast('branding'); });
  clearBallotLogo = guarded(() => { if (!ballotLogoDataUrl) return; audit('Ballot logo removed'); ballotLogoDataUrl = ''; logoUI('ballotLogo', ''); broadcast('branding'); });
  clearBallotLetterhead = guarded(() => { if (!ballotLetterheadDataUrl) return; audit('Ballot letterhead removed'); ballotLetterheadDataUrl = ''; logoUI('ballotLetterhead', ''); broadcast('branding'); });
  setBallotSize = guarded(size => { ballotNameSize = choice(size, ['auto','large','medium','small'], 'auto', 'Ballot name size'); paint(); broadcast('ballot'); });

  saveSession = guarded(() => {
    const state = validate(snapshot());
    const blob = new Blob([JSON.stringify({ ...state, savedAt: new Date().toISOString() }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = (sessionTitle || 'agm-session').replace(/[^a-z0-9]/gi, '-').toLowerCase().slice(0, 80) + '-' + new Date().toISOString().slice(0,10) + '.json';
    document.body.append(anchor); anchor.click(); anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  });
  loadSession = async function (input) {
    const file = input.files?.[0]; if (!file) return;
    try {
      if (file.size > 16 * 1024 * 1024) fail('Session files must be under 16 MB.');
      const state = validate(JSON.parse(await file.text()));
      if (!confirm(`Import session "${state.sessionTitle || '(untitled)'}"? This replaces the current working session.`)) return;
      restore(state); if (auditLog.length < MAX_AUDIT) audit('Session imported from file'); broadcast('restore');
    } catch (error) { showError(error instanceof SyntaxError ? new Error('This file does not contain valid JSON.') : error); }
    finally { input.value = ''; }
  };

  window.churchkitPrint = async function (html) {
    try {
      if (window.parent !== window && window.parent.ChurchKitBridge?.printHTML) {
        await window.parent.ChurchKitBridge.printHTML(html); return;
      }
      const printWindow = window.open('', '_blank', 'width=1000,height=800');
      if (!printWindow) fail('Allow pop-up windows to print this document.');
      printWindow.document.open(); printWindow.document.write(html); printWindow.document.close();
      const print = async () => {
        await Promise.all(Array.from(printWindow.document.images).map(image => image.complete ? Promise.resolve() : new Promise(resolve => { image.onload = resolve; image.onerror = resolve; })));
        printWindow.focus(); printWindow.print();
      };
      if (printWindow.document.readyState === 'complete') print(); else printWindow.addEventListener('load', print, { once: true });
    } catch (error) { showError(error); }
  };

  for (const id of ballotFields) {
    element(id).maxLength = id === 'ballotCustomInstructions' ? 4000 : id === 'ballotCustomFooter' ? 500 : id === 'ballotCustomDate' ? 200 : 300;
    element(id).addEventListener('input', () => { clearTimeout(changeTimer); changeTimer = setTimeout(changed, 180); });
    element(id).addEventListener('change', changed);
  }
  for (const id of ['newName', 'newRole']) element(id).maxLength = 200;
  for (const id of ['churchName', 'sessionTitle']) element(id).maxLength = 300;
  element('membersPresent').inputMode = 'numeric'; element('thresholdPct').inputMode = 'decimal';
  window.ChurchKitVote = Object.freeze({ restore, snapshot, validate });
  paint();
  if (window.parent !== window) window.parent.postMessage({ type: 'churchkit:election-ready' }, window.location.origin);
})();
