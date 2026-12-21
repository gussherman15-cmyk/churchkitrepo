'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {chromium} = require('playwright-core');
const {createChurchKitServer} = require('../server/index.cjs');

const browserPath = [process.env.CHROME_PATH,
  ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).flatMap(p => [
    path.join(p,'Google','Chrome','Application','chrome.exe'), path.join(p,'Microsoft','Edge','Application','msedge.exe')
  ]), '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find(p => p && fs.existsSync(p));

test('Web UI shares the selected Windows input, finalises the last phrase and releases the device',
  {timeout:90000}, async t => {
    if (!browserPath) {
      assert.ok(!(process.platform === 'win32' && process.env.GITHUB_ACTIONS), 'Windows CI requires Chrome or Edge');
      return t.skip('Set CHROME_PATH for the Web UI test');
    }
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(),'ck-native-web-'));
    const entryPath = '/preview/' + 'b'.repeat(64);
    const writes = [];
    let browser, app, closed = false, opened = false;
    const capture = {
      devices: async () => [{id:'one',name:'Microphone'}, {id:'two',name:'Mixer',preferred:true}],
      close() {},
      streamToVerse(id, res) {
        writes.push(id);
        opened = true;
        res.writeHead(200, {'Content-Type':'application/octet-stream','X-ChurchKit-Format':'s16le-16000-mono'});
        const data = Buffer.alloc(16000);
        for (let i=0; i < data.length; i+=2) data.writeInt16LE(i%8 < 4 ? 14000 : -14000, i);
        res.write(data.subarray(0, 641));
        const timer = setTimeout(() => res.write(data.subarray(641)), 30);
        res.on('close', () => { clearTimeout(timer); closed = true; });
      }
    };
    try {
      app = createChurchKitServer({dataDir, nativePreview:{entryPath,capture}});
      const origin = await app.listen(0);
      browser = await chromium.launch({executablePath:browserPath,headless:true});
      const page = await browser.newPage({viewport:{width:1440,height:900}});
      page.setDefaultTimeout(30000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin+entryPath);
      await page.getByRole('button',{name:'Rust preview · Audio input'}).click();
      await page.waitForFunction(() => document.querySelector('#audio-input')?.value === 'two');
      assert.equal(await page.inputValue('#audio-engine'),'rust');
      assert.equal(opened,false,'Listing devices must not start the microphone');
      await page.locator('.nav-item[data-view="scripture"]').click();
      await page.waitForFunction(() => document.querySelector('#verse-frame')?.contentWindow?.BrowserAudioCapture?.name === 'SharedInput');
      await page.evaluate(async () => {
        const w = document.querySelector('#verse-frame').contentWindow;
        window.result = null;
        window.source = new w.BrowserAudioCapture({onFinal(samples) {
          window.result = {length:samples.length,first:samples[0],next:samples[2]};
        }});
        await window.source.start();
      });
      await page.waitForFunction(() => window.source.segmenter?.length === 8000);
      assert.deepEqual(writes, ['two']);
      assert.ok(await page.locator('#audio-engine').isDisabled());
      await page.evaluate(() => window.source.stop());
      assert.deepEqual(await page.evaluate(() => window.result), {length:8000,first:14000/32768,next:-14000/32768});
      assert.ok(await page.locator('#audio-engine').isEnabled());
      for (let i=0; i<100 && !closed; i++) await new Promise(resolve=>setTimeout(resolve,20));
      assert.ok(closed,'stopping VerseCue releases the stream');
      await page.locator('.nav-item[data-view="audio"]').click();
      await page.selectOption('#audio-engine', 'browser');
      await page.waitForFunction(() => document.getElementById('audio-input').options[0]?.text === 'Default microphone');
      assert.deepEqual(errors,[]);
    } finally {
      await browser?.close();
      await app?.close();
      fs.rmSync(dataDir,{recursive:true,force:true});
    }
  });

test('browser capture preserves order across a delayed request, bounds the queue and clears it on Stop', async () => {
  const vm = require('node:vm');
  const script = fs.readFileSync(path.join(__dirname,'..','public','audio-cue.js'),'utf8');
  const items = {};
  const $ = id => items[id] ||= {value:'', options:[], replaceChildren(...options) {
    this.options = options; this.value = options[0]?.value || '';
  }};
  let processor, resume, disconnected = false;
  const sent = [];
  class Context {
    constructor() { this.state='running'; this.sampleRate=16000; }
    async resume() {}
    createGain() { return {gain:{},connect(){}}; }
    createMediaStreamSource() { return {connect(){}}; }
    createScriptProcessor() { return processor = {connect(){}}; }
    async close() { this.state='closed'; }
  }
  const window = {addEventListener(){}};
  const track = {stop(){disconnected=true;},addEventListener(){}};
  const mediaDevices = {
    enumerateDevices:async()=>[],
    getUserMedia:async()=>({getTracks:()=>[track],getAudioTracks:()=>[track]})
  };
  async function fetch(route, options) {
    if (route.endsWith('/frame')) {
      const pcm = Buffer.from(JSON.parse(options.body).data,'base64');
      sent.push(pcm.readInt16LE());
      if (sent.length === 1 || sent.length === 7) await new Promise(resolve=>{resume=resolve;});
    }
    return {ok:true,json:async()=>({active:true,url:'http://test',frames:1,networks:[],addresses:[]})};
  }
  vm.runInNewContext(script, {
    window,document:{getElementById:$},navigator:{mediaDevices},fetch,AudioContext:Context,
    btoa,AbortController,setInterval(){},Option:class {constructor(text,value){Object.assign(this,{text,value});}}
  });
  $('audio-network').value='192.168.0.1';
  await $('audio-start').onclick();
  const send = n => processor.onaudioprocess({inputBuffer:{getChannelData:()=>[n/32767]}});
  for (let i=1; i<=8; i++) send(i);
  assert.deepEqual(sent,[1]);
  resume();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(sent,[1,4,5,6,7,8]);
  send(9); send(10);
  $('audio-stop').onclick();
  resume();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(disconnected);
  assert.deepEqual(sent,[1,4,5,6,7,8,9]);
});
