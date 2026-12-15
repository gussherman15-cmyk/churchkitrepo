(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ChurchKitLayouts = api;
})(typeof window === 'object' ? window : null, function () {
  'use strict';
  const WIDTH = 1920, HEIGHT = 1080;
  const FONT_FAMILIES = Object.freeze(['Kumbh Sans', 'Segoe UI', 'Arial', 'Verdana', 'Georgia', 'Trebuchet MS', 'Times New Roman', 'Calibri', 'Aptos', 'Tahoma', 'Cambria', 'Consolas', 'Bahnschrift', 'Impact']);
  const BINDINGS = Object.freeze(['sessionTitle', 'churchName', 'category', 'threshold', 'footer', 'reference', 'verse', 'countingMessage']);
  const MODES = Object.freeze(['results', 'counting', 'scripture']);
  const MAX_CANDIDATES_PER_PAGE = 14;
  const MAX_IMAGE_BYTES = 3 * 1024 * 1024, MAX_LIBRARY_BYTES = 12 * 1024 * 1024;
  const clone = value => JSON.parse(JSON.stringify(value));
  const fail = message => { throw new Error(message); };
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  function number(value, fallback, min, max, name) {
    if (value === undefined) value = fallback;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(name + ' must be a number between ' + min + ' and ' + max + '.');
    return Math.round(value * 100) / 100;
  }
  function choice(value, fallback, choices, name) {
    if (value === undefined) return fallback;
    if (!choices.includes(value)) fail(name + ' is not supported.');
    return value;
  }
  function bool(value, fallback, name) {
    if (value === undefined) return fallback;
    if (typeof value !== 'boolean') fail(name + ' must be on or off.');
    return value;
  }
  function text(value, fallback, max, name) {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) fail(name + ' must be plain text of at most ' + max + ' characters.');
    return value;
  }
  function color(value, fallback, name) {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^#(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(value)) fail(name + ' must be a hex colour, such as #b8d3a6.');
    value = value.toLowerCase();
    return value.length === 4 ? '#' + [...value.slice(1)].map(char => char + char).join('') : value;
  }
  function imageData(value, name) {
    if (value === undefined || value === '') return '';
    if (typeof value !== 'string' || value.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 32) fail(name + ' must be a PNG, JPEG or WebP image no larger than 3 MB.');
    const match = /^data:image\/(png|jpeg|webp);base64,((?:[A-Za-z\d+/]{4})*(?:[A-Za-z\d+/]{2}==|[A-Za-z\d+/]{3}=)?)$/.exec(value);
    if (!match || !match[2]) fail(name + ' must be an embedded PNG, JPEG or WebP image.');
    const body = match[2], padding = body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0;
    if (body.length / 4 * 3 - padding > MAX_IMAGE_BYTES) fail(name + ' must be no larger than 3 MB.');
    const prefix = typeof Buffer === 'function' ? Buffer.from(body.slice(0, 24), 'base64') : Uint8Array.from(atob(body.slice(0, 24)), char => char.charCodeAt(0));
    const matches = bytes => bytes.every((byte, index) => prefix[index] === byte);
    const valid = match[1] === 'png' ? matches([137, 80, 78, 71, 13, 10, 26, 10]) : match[1] === 'jpeg' ? matches([255, 216, 255]) : matches([82, 73, 70, 70]) && [87, 69, 66, 80].every((byte, index) => prefix[index + 8] === byte);
    if (!valid) fail(name + ' does not contain the stated image format.');
    return value;
  }
  function validateElement(input, index, used) {
    const label = 'Object ' + (index + 1);
    if (!object(input)) fail(label + ' is not a screen object.');
    if (typeof input.id !== 'string' || !/^[A-Za-z][A-Za-z\d_-]{0,63}$/.test(input.id) || used.has(input.id)) fail(label + ' needs a unique ID using letters, numbers, hyphens or underscores.');
    used.add(input.id);
    const type = choice(input.type, '', ['text', 'image', 'shape', 'bars'], label + ' type');
    if (!type) fail(label + ' needs a supported object type.');
    const value = {id: input.id, type,
      x: number(input.x, 0, 0, WIDTH - 1, label + ' left position'), y: number(input.y, 0, 0, HEIGHT - 1, label + ' top position'),
      width: number(input.width, undefined, 1, WIDTH, label + ' width'), height: number(input.height, undefined, 1, HEIGHT, label + ' height'),
      opacity: number(input.opacity, 1, 0, 1, label + ' opacity'), hidden: bool(input.hidden, false, label + ' visibility')};
    if (value.x + value.width > WIDTH + 0.001 || value.y + value.height > HEIGHT + 0.001) fail(label + ' must fit inside the 1920 × 1080 screen.');
    if (type === 'text') {
      Object.assign(value, {text: text(input.text, '', 12000, label + ' text'),
        fontFamily: choice(input.fontFamily, 'Kumbh Sans', FONT_FAMILIES, label + ' font'),
        fontSize: number(input.fontSize, 36, 8, 240, label + ' font size'),
        fontWeight: choice(input.fontWeight, '400', ['400', '600', '700'], label + ' font weight'),
        color: color(input.color, '#f0f2f4', label + ' text colour'),
        align: choice(input.align, 'left', ['left', 'center', 'right'], label + ' text alignment'),
        verticalAlign: choice(input.verticalAlign, 'top', ['top', 'middle', 'bottom'], label + ' vertical alignment')});
      if (input.binding !== undefined && input.binding !== '') value.binding = choice(input.binding, undefined, BINDINGS, label + ' text binding');
    } else if (type === 'image') {
      Object.assign(value, {src: imageData(input.src, label + ' image'), fit: choice(input.fit, 'contain', ['contain', 'cover'], label + ' image fit')});
      if (input.binding !== undefined && input.binding !== '') value.binding = choice(input.binding, undefined, ['logoDataUrl'], label + ' image binding');
    } else if (type === 'shape') {
      Object.assign(value, {fill: color(input.fill, '#b8d3a6', label + ' fill'), radius: number(input.radius, 0, 0, 540, label + ' corner radius')});
    } else {
      Object.assign(value, {fontFamily: choice(input.fontFamily, 'Kumbh Sans', FONT_FAMILIES, label + ' font'),
        fontSize: number(input.fontSize, 30, 12, 96, label + ' font size'),
        color: color(input.color, '#f0f2f4', label + ' name colour'), countColor: color(input.countColor, '#f0f2f4', label + ' vote colour'),
        mutedColor: color(input.mutedColor, '#b5bdc7', label + ' secondary colour'), barColor: color(input.barColor, '#738b6b', label + ' bar colour'),
        reachedColor: color(input.reachedColor, '#b8d3a6', label + ' threshold colour'),
        leaderColor: color(input.leaderColor, input.reachedColor || '#b8d3a6', label + ' leading bar colour'),
        trackColor: color(input.trackColor, '#2a3034', label + ' track colour'),
        columns: choice(input.columns, 2, [1, 2], label + ' columns'),
        scaleMode: choice(input.scaleMode, 'leader', ['leader', 'turnout'], label + ' bar scaling'),
        pageSize: number(input.pageSize, MAX_CANDIDATES_PER_PAGE, 1, MAX_CANDIDATES_PER_PAGE, label + ' candidates per page'),
        showPercent: bool(input.showPercent, true, label + ' percentages'), showRoles: bool(input.showRoles, true, label + ' roles')});
      if (!Number.isInteger(value.pageSize)) fail(label + ' candidates per page must be a whole number.');
    }
    return value;
  }
  function validateLayouts(input) {
    if (!object(input) || input.version !== 1) fail('Use a ChurchKit screen layout library with version 1.');
    const result = {version: 1};
    for (const mode of MODES) {
      const layout = input[mode];
      if (!object(layout) || !Array.isArray(layout.elements) || layout.elements.length > 40) fail('The ' + mode + ' screen must contain no more than 40 objects.');
      const used = new Set();
      result[mode] = {background: layout.background === 'transparent' ? 'transparent' : color(layout.background, '#101214', mode + ' background'), elements: layout.elements.map((element, index) => validateElement(element, index, used))};
    }
    if (new TextEncoder().encode(JSON.stringify(result)).length > MAX_LIBRARY_BYTES) fail('The screen layout library must be no larger than 12 MB. Use smaller images.');
    return result;
  }
  const label = (id, x, y, width, height, textValue, binding, fontSize, colorValue, fontWeight = '400', align = 'left') => ({
    id, type: 'text', x, y, width, height, text: textValue, ...(binding ? {binding} : {}), fontFamily: 'Kumbh Sans', fontSize, color: colorValue, fontWeight, align, verticalAlign: 'middle'
  });
  const logo = () => ({id: 'logo', type: 'image', x: 1684, y: 64, width: 140, height: 100, src: '', binding: 'logoDataUrl', fit: 'contain'});
  const DEFAULTS = validateLayouts({version: 1,
    results: {background: '#000000', elements: [
      {id: 'accent', type: 'shape', x: 96, y: 80, width: 72, height: 8, fill: '#b8d3a6', radius: 4},
      label('church', 96, 104, 1510, 44, '', 'churchName', 24, '#b5bdc7'), logo(),
      label('title', 96, 168, 1728, 108, 'Election results', 'sessionTitle', 62, '#f0f2f4', '600'),
      label('category', 96, 292, 1728, 40, 'ELECTION RESULTS', 'category', 22, '#b8d3a6', '600'),
      {id: 'bars', type: 'bars', x: 96, y: 356, width: 1728, height: 548, fontSize: 30, columns: 2, scaleMode: 'leader', pageSize: MAX_CANDIDATES_PER_PAGE, showPercent: true, showRoles: true},
      label('threshold', 96, 936, 1728, 42, '', 'threshold', 25, '#d2d8df'),
      label('footer', 96, 1004, 1728, 32, '', 'footer', 20, '#9da7b2')
    ]},
    counting: {background: '#000000', elements: [
      label('church', 96, 84, 1500, 52, '', 'churchName', 26, '#b5bdc7'), logo(),
      {id: 'accent', type: 'shape', x: 900, y: 356, width: 120, height: 8, fill: '#b8d3a6', radius: 4},
      label('label', 260, 416, 1400, 50, 'COUNTING IN PROGRESS', '', 25, '#b8d3a6', '600', 'center'),
      label('title', 240, 490, 1440, 132, 'Annual general meeting', 'sessionTitle', 68, '#f0f2f4', '600', 'center'),
      label('message', 300, 654, 1320, 136, 'Votes are being counted.\nResults will be announced shortly.', 'countingMessage', 34, '#b5bdc7', '400', 'center')
    ]},
    scripture: {background: '#000000', elements: [
      label('church', 96, 84, 1500, 52, '', 'churchName', 26, '#b5bdc7'), logo(),
      {id: 'accent', type: 'shape', x: 144, y: 210, width: 72, height: 8, fill: '#b8d3a6', radius: 4},
      label('reference', 144, 252, 1632, 76, 'John 3:16', 'reference', 46, '#b8d3a6', '600'),
      label('verse', 144, 374, 1632, 486, 'Scripture text', 'verse', 64, '#f0f2f4'),
      label('footer', 144, 978, 1632, 46, '', 'footer', 22, '#9da7b2')
    ]}
  });
  function defaultLayouts() { return clone(DEFAULTS); }
  function barScaleMaximum(votes, membersPresent, scaleMode = 'leader') {
    const highest = Math.max(0, ...(Array.isArray(votes) ? votes.slice(0, 200).map(value => Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0) : []));
    if (scaleMode === 'turnout' && typeof membersPresent === 'number' && Number.isFinite(membersPresent) && membersPresent > 0) return membersPresent;
    return Math.max(1, highest);
  }
  function pageSizeForLayout(layout) {
    const sizes = (layout?.elements || []).filter(element => element.type === 'bars' && !element.hidden && element.opacity !== 0).map(element => element.pageSize || MAX_CANDIDATES_PER_PAGE);
    return sizes.length ? Math.max(1, Math.min(MAX_CANDIDATES_PER_PAGE, ...sizes)) : 0;
  }
  function pageCount(snapshot, layout) {
    if (snapshot?.mode !== 'results') return 1;
    const size = pageSizeForLayout(layout || DEFAULTS.results);
    const count = snapshot.sessionType === 'motion' && !snapshot.candidates?.length ? 3 : snapshot.candidates?.length || 0;
    return size ? Math.max(1, Math.ceil(count / size)) : 1;
  }
  function sampleSnapshot(mode = 'results') {
    if (mode === 'blank') return {mode: 'blank', id: 'sample-blank'};
    if (!MODES.includes(mode)) fail('Choose results, counting or scripture for the sample screen.');
    const common = {mode, id: 'sample-' + mode, sessionTitle: 'Church council election', churchName: 'Grace Community Church', logoDataUrl: ''};
    if (mode === 'counting') return {...common, countingMessage: 'Votes are being counted.\nResults will be announced shortly.'};
    if (mode === 'scripture') return {...common, reference: 'Psalm 100:4–5', text: 'Enter into his gates with thanksgiving, and into his courts with praise: be thankful unto him, and bless his name.\n\nFor the LORD is good; his mercy is everlasting; and his truth endureth to all generations.'};
    return {...common, sessionType: 'election', membersPresent: 120, thresholdPct: 67, threshold: 81, wholePapers: 2,
      candidates: [
        {id: 1, name: 'Anna Wilson', role: 'Secretary', votes: 86}, {id: 2, name: 'Daniel Lee', role: 'Treasurer', votes: 79},
        {id: 3, name: 'Grace Brown', role: 'Council member', votes: 68}, {id: 4, name: 'James Taylor', role: 'Council member', votes: 62},
        {id: 5, name: 'Sarah Thomas', role: 'Council member', votes: 53}, {id: 6, name: 'Michael Clarke', role: 'Council member', votes: 41}
      ]};
  }
  return Object.freeze({WIDTH, HEIGHT, FONT_FAMILIES, BINDINGS, MODES, MAX_CANDIDATES_PER_PAGE, MAX_IMAGE_BYTES, MAX_LIBRARY_BYTES, defaultLayouts, validateLayouts, barScaleMaximum, pageSizeForLayout, pageCount, sampleSnapshot});
});
