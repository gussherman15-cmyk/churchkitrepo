'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {readJSON, writeJSON} = require('./storage.cjs');

const MAX_PHOTO = 2 * 1024 * 1024;
const MAX_BODY = 4 * Math.ceil(MAX_PHOTO / 3) + 4096;
const MAX_SONGS = 250;

function reject(status, message) {
  throw Object.assign(new Error(message), {songStatus: status});
}

function field(value, max, name) {
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value)) {
    reject(400, 'Enter a valid ' + name + ' of up to ' + max + ' characters.');
  }
  return value.trim();
}

// The form converts camera and library images to JPEG. Check the frame size
// before the operator ever decodes an image, without decompressing it in Node.
function isPhoto(bytes) {
  if (bytes.length < 32 || bytes[0] !== 255 || bytes[1] !== 216 ||
      bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return false;
  let frame = false;
  for (let i = 2; i + 4 <= bytes.length;) {
    if (bytes[i++] !== 255) return false;
    const marker = bytes[i++], size = bytes.readUInt16BE(i);
    if (size < 2 || i + size > bytes.length - 2) return false;
    if (marker === 0xc0 || marker === 0xc2) {
      if (frame || size < 11 || bytes[i + 2] !== 8) return false;
      const h = bytes.readUInt16BE(i + 3), w = bytes.readUInt16BE(i + 5);
      if (!h || !w || h > 2400 || w > 2400) return false;
      frame = true;
    } else if (marker === 0xda) {
      return frame && size >= 8 && i + size < bytes.length - 2;
    } else if (![0xc4, 0xdb, 0xdd, 0xfe].includes(marker) && (marker < 0xe0 || marker > 0xef)) {
      return false;
    }
    i += size;
  }
  return false;
}

function photoBytes(data) {
  if (data == null || data === '') return null;
  if (typeof data !== 'string' || data.length % 4 || /[^A-Za-z0-9+/=]/.test(data)) reject(400, 'Choose a valid photo.');
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > MAX_PHOTO) reject(413, 'Choose a smaller photo.');
  if (!isPhoto(bytes) || bytes.toString('base64') !== data) reject(400, 'Choose a readable photo and try again.');
  return bytes;
}

function createSongInbox(dataDir) {
  const directory = path.join(dataDir, 'SongCue');
  const file = path.join(directory, 'inbox.json');
  const photoPath = id => path.join(directory, id + '.jpg');
  let records;
  function load() {
    if (!records) {
      const saved = readJSON(file, []);
      if (!Array.isArray(saved) || saved.some(r => !/^[0-9a-f-]{36}$/.test(r?.id))) {
        throw new Error('SongCue could not read the saved inbox. The original file has been preserved.');
      }
      records = saved;
    }
    return records;
  }

  function save(next) {
    writeJSON(file, next);
    records = next;
  }

  function submit(body) {
    if (typeof body?.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(body.requestId)) reject(400, 'Reload the song form and try again.');
    const group = field(body.group, 100, 'group name');
    const title = field(body.title ?? '', 180, 'song title');
    if (!group) reject(400, 'Enter your group name.');
    if (!title && !body.photo) reject(400, 'Enter a song title or add a photo.');
    const previous = load();
    // A lost success response followed by a retry must only create one entry.
    if (previous.some(r => r.requestId === body.requestId)) return;
    if (previous.length >= MAX_SONGS) reject(409, 'The inbox is full. Please tell the ChurchKit operator.');
    const photo = photoBytes(body.photo);
    const record = {
      id: randomUUID(), requestId: body.requestId, group, title,
      createdAt: new Date().toISOString(), hasPhoto: !!photo, done: false
    };
    // No await between reading the current list and committing its replacement.
    if (photo) {
      fs.mkdirSync(directory, {recursive: true});
      fs.writeFileSync(photoPath(record.id), photo, {mode: 0o600, flag: 'wx'});
    }
    try {
      save([record, ...previous]);
    } catch (error) {
      if (photo) fs.rmSync(photoPath(record.id), {force: true});
      throw error;
    }
    return {id: record.id, group, title};
  }

  function lookup(id) {
    const record = load().find(row => row.id === id);
    if (!record) throw Object.assign(new Error('This song is no longer in the inbox.'), {statusCode: 404});
    return record;
  }
  function photo(id) {
    if (!lookup(id).hasPhoto) throw Object.assign(new Error('No photo attached.'), {statusCode: 404});
    return fs.readFileSync(photoPath(id));
  }
  function mark({id, done}) {
    const record = lookup(id);
    if (typeof done !== 'boolean') throw new Error('Choose a valid song status.');
    save(records.map(r => r === record ? {...record, done} : r));
  }
  function remove({id}) {
    const record = lookup(id);
    const before = records;
    save(records.filter(r => r !== record));
    try {
      if (record.hasPhoto) fs.rmSync(photoPath(record.id), {force: true});
    } catch (error) {
      save(before);
      throw error;
    }
  }
  // Transcriptions are private inbox data. Keep the singer's original title
  // and photo intact, and delete the transcription with its parent record.
  function recognise({id, language, text}) {
    const record = lookup(id);
    if (!record.hasPhoto || !['eng', 'ron'].includes(language) ||
        typeof text !== 'string' || text.length > 12000) throw new Error('Invalid photo transcription.');
    const clean = text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').trim();
    const recognition = {language, text:clean};
    save(records.map(r => r === record ? {...record, recognition} : r));
    return recognition;
  }
  function list() {
    return load().map(({requestId, recognition, ...metadata}) => {
      if (recognition) metadata.reading = {language:recognition.language, sample:recognition.text.slice(0, 150)};
      return metadata;
    });
  }
  function reading(id) {
    const row = lookup(id);
    return {title:row.title, text:row.recognition?.text || '', language:row.recognition?.language || ''};
  }
  return {submit, list, photo, mark, remove, recognise, reading, pending: () => load().filter(row => !row.done).length};
}

module.exports = {createSongInbox, reject, MAX_BODY};
