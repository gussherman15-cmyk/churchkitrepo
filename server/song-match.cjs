'use strict';

// Keep the real title for display. Compare folded text so punctuation,
// capitalization and both forms of Romanian diacritics don't matter.
function fold(value) {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}+/gu, '')
    .replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
function prepare(song) {
  return {...song, heading: fold(song.title), words: fold(song.lyrics || '')};
}
function oneEdit(a, b) {
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 6) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) ++i;
  if (a.length === b.length) {
    return a.slice(i + 1) === b.slice(i + 1) ||
      (a[i] === b[i + 1] && b[i] === a[i + 1] && a.slice(i + 2) === b.slice(i + 2));
  }
  return a.slice(i + Number(a.length > b.length)) === b.slice(i + Number(b.length > a.length));
}
function phrases(text) {
  const list = [];
  for (const input of text.split(/[\r\n]/)) {
    // Ignore chords, section labels and short verse markers.
    const line = fold(input.replace(/\[[A-G][^\]]{0,7}\]/g, ' ')).replace(/^\d{1,2} /, '');
    if (line.length < 4 || !/\p{L}/u.test(line) ||
        /^(verse|chorus|bridge|refren|strofa|intro|outro)( \d+)?$/.test(line) ||
        /^(?:[a-g](?:m|maj|min|sus|dim)?\d? *)+$/.test(line)) continue;
    list.push(line.slice(0, 160));
    if (list.length === 18) break;
  }
  return list;
}

function search(items, query, text, limit = 20) {
  const typed = fold(query);
  const tokens = typed.split(' ').filter(Boolean);
  const lines = phrases(text);
  if (!typed && !lines.length) return [];
  const evidence = new Set();
  for (const line of lines) {
    const words = line.split(' ');
    for (let i = 2; i < words.length; i++) {
      const part = words.slice(i - 2, i + 1).join(' ');
      if (part.length >= 11) evidence.add(part);
      if (evidence.size === 32) break;
    }
    if (evidence.size === 32) break;
  }

  const results = [];
  for (const item of items) {
    const name = item.heading, short = name.replace(/^\d+ /, ''), lyrics = item.words;
    let score = 0, reason = '';
    if (typed) {
      if (name === typed || short === typed) { score = 120; reason = 'Exact title'; }
      else if (name.startsWith(typed + ' ') || short.startsWith(typed + ' ')) { score = 94; reason = 'Title'; }
      else if (!/^\d+$/.test(typed) && (name.startsWith(typed) || name.includes(' ' + typed))) {
        score = 86; reason = 'Title';
      } else if (tokens.length > 1 && tokens.every(t => name.split(' ').includes(t))) {
        score = 77; reason = 'Title words';
      } else if (oneEdit(short, typed)) { score = 72; reason = 'Similar title'; }
      else if (typed.length >= 4 && lyrics.includes(typed)) { score = 65; reason = 'Lyrics'; }
    }
    if (lines.length) {
      let photo = 0, from = '';
      for (const line of lines) {
        const stripped = line.replace(/^\d+ /, '');
        if (line === name || stripped === short) { photo = 99; from = 'Photo title'; break; }
        if (oneEdit(stripped, short) && photo < 74) { photo = 74; from = 'Similar photo title'; }
        if (short.length >= 9 && (' ' + line + ' ').includes(' ' + short + ' ') && photo < 70) {
          photo = 70; from = 'Title in photo';
        }
      }
      let matched = 0;
      if (lyrics) {
        for (const phrase of evidence) {
          if (lyrics.includes(phrase) && ++matched === 6) break;
        }
      }
      const overlap = matched ? 46 + 7 * matched : 0;
      if (overlap > photo) { photo = overlap; from = 'Photo lyrics'; }
      if (photo > score) { score = photo; reason = from; }
      if (matched) score += matched;
    }
    if (score) {
      results.push({item, reason, score});
    }
  }
  results.sort((a,b) => b.score - a.score || a.item.title.localeCompare(b.item.title) ||
    a.item.library.localeCompare(b.item.library));
  return results.slice(0, limit).map(({item,reason}) => {
    const {id,title,library,lyrics} = item;
    const excerpt = (lyrics || '').split(/\r?\n/).find(line => {
      if (reason === 'Lyrics') return fold(line).includes(typed);
      if (reason === 'Photo lyrics') {
        const normal = fold(line);
        return Array.from(evidence).some(words => normal.includes(words));
      }
      return !!line.trim();
    });
    return {id,title,library,reason,excerpt:excerpt?.trim().slice(0,130) || ''};
  });
}
module.exports = {fold, prepare, search};
