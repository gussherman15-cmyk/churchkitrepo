'use strict';
(() => {
  const byId = id => document.getElementById(id);
  const form = byId('song'), group = byId('group'), title = byId('title'), file = byId('file');
  const preview = byId('preview'), error = byId('error'), submit = byId('submit');
  let photo = '', requestId = '', busy = false;

  function message(text) {
    error.textContent = text;
    error.hidden = !text;
  }
  function resetPhoto() {
    photo = '';
    file.value = '';
    preview.removeAttribute('src');
    byId('attachment').hidden = true;
    byId('upload').hidden = false;
  }
  function changed() {
    requestId = '';
    message('');
  }
  form.addEventListener('input', changed);
  byId('remove').onclick = () => { resetPhoto(); changed(); file.focus(); };

  // Camera originals stay on the phone. Flatten the orientation, downsize and
  // export fresh pixels so the uploaded file has no location or camera tags.
  async function preparePhoto(source) {
    if (source.size > 24 * 1024 * 1024) throw new Error('Choose a photo smaller than 24 MB.');
    const image = new Image(), url = URL.createObjectURL(source);
    try {
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 2400 / Math.max(image.naturalHeight, image.naturalWidth));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.88, 0.72, 0.55]) {
        const data = canvas.toDataURL('image/jpeg', quality);
        if (data.startsWith('data:image/jpeg;base64,') && data.length <= 2796224) return data;
      }
    } catch {
      throw new Error('This image could not be opened. Try a JPEG, PNG or screenshot.');
    } finally {
      URL.revokeObjectURL(url);
    }
    throw new Error('Try a smaller photo or enter the song title.');
  }

  file.onchange = async () => {
    const source = file.files[0];
    if (!source || busy) return;
    changed();
    busy = true;
    file.disabled = submit.disabled = true;
    byId('picker').textContent = 'Preparing photo…';
    try {
      const data = await preparePhoto(source);
      photo = data.split(',')[1];
      preview.src = data;
      byId('attachment').hidden = false;
      byId('upload').hidden = true;
    } catch (e) { resetPhoto(); message(e.message); }
    finally {
      byId('picker').textContent = 'Take or choose a photo';
      busy = false;
      file.disabled = submit.disabled = false;
    }
  };

  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const name = group.value.trim(), song = title.value.trim();
    if (!name) { message('Enter your group name.'); group.focus(); return; }
    if (!song && !photo) { message('Enter a song title or add a photo.'); title.focus(); return; }
    // getRandomValues works on the local HTTP page, including mobile browsers.
    if (!requestId) requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
    message('');
    busy = true;
    byId('fields').disabled = true;
    submit.firstChild.textContent = 'Sending…';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(location.pathname.replace(/\/$/, ''), {
        method: 'POST', headers: {'Content-Type': 'application/json', 'X-SongCue': '1'},
        body: JSON.stringify({requestId, group: name, title: song, photo}), signal: controller.signal
      });
      const result = await response.json();
      if (!response.ok || !result.ok) { message(result.error || 'Please try again.'); return; }
      byId('receipt').textContent = 'The team received ' + (song ? '“' + song + '”' : 'your photo') + ' from ' + name + '.';
      resetPhoto();
      title.value = '';
      requestId = '';
      form.hidden = true;
      byId('sent').hidden = false;
      document.querySelector('#sent h1').focus();
    } catch {
      message('We couldn’t confirm delivery. Check the church Wi-Fi and try again, or ask for the current QR code.');
    } finally {
      clearTimeout(timeout);
      busy = false;
      byId('fields').disabled = false;
      submit.firstChild.textContent = 'Send song ';
    }
  };
  byId('another').onclick = () => {
    byId('sent').hidden = true;
    form.hidden = false;
    title.focus();
  };
})();
