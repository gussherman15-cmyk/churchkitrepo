// Dedicated worker on the private operator origin. No network language packs,
// cloud OCR or untrusted image URLs. The parent terminates it after each job.
import {createOCREngine} from './song-ocr/engine.mjs';

self.onmessage = async ({data:{id, language}}) => {
  let engine, image;
  try {
    if (!/^[0-9a-f-]{36}$/.test(id) || !['eng','ron'].includes(language)) throw new Error();
    const [picture, model] = await Promise.all([
      fetch('/api/songs/' + id + '/photo', {cache:'no-store'}),
      fetch('/song-ocr/' + language + '.traineddata')
    ]);
    if (!picture.ok || !model.ok) throw new Error();
    image = await createImageBitmap(await picture.blob());
    const w = image.width, h = image.height;
    if (Math.max(w,h) > 2400) throw new Error();
    // Give small photos a little more resolution and a white margin. Invert
    // dark lyric screenshots before passing the pixels to the OCR engine.
    const scale = Math.min(2, Math.max(1, 1500 / Math.max(w,h)));
    const width = Math.round(w * scale), height = Math.round(h * scale);
    const canvas = new OffscreenCanvas(width + 48, height + 48);
    const ctx = canvas.getContext('2d', {willReadFrequently:true});
    ctx.fillStyle = 'white';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,24,24,width,height);
    const pixels = ctx.getImageData(0,0,canvas.width,canvas.height);
    const {data} = pixels;
    let total = 0, samples = 0;
    for (let i=0;i<data.length;i+=4*31) {
      total += data[i+1]; samples++;
    }
    const dark = total < samples*110;
    for (let y=24;y<height+24;y++) {
      let i = (y*canvas.width + 24)*4;
      for (let x=0;x<width;x++,i+=4) {
        const grey = (data[i]*3 + data[i+1]*6 + data[i+2])/10;
        data[i] = data[i+1] = data[i+2] = ((dark ? 255-grey : grey)-128)*1.18 + 128;
      }
    }
    engine = await createOCREngine();
    engine.loadModel(await model.arrayBuffer());
    engine.loadImage(pixels);
    self.postMessage({text:engine.getText().trim().slice(0,12000)});
  } catch {
    self.postMessage({error:'Could not read this photo. Try again or enter the song title.'});
  } finally {
    image?.close();
    engine?.destroy();
  }
};
