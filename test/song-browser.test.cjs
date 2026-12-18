'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const http = require('node:http');
const {chromium} = require('playwright-core');
const {createChurchKitServer} = require('../server/index.cjs');
const {createSongInbox} = require('../server/song-inbox.cjs');
const {privateNetworks} = require('../server/private-network.cjs');

const browserPath = [process.env.CHROME_PATH,
  ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).flatMap(p => [
    path.join(p,'Google','Chrome','Application','chrome.exe'), path.join(p,'Microsoft','Edge','Application','msedge.exe')
  ]), '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find(p => p && fs.existsSync(p));

test('operator reads an offline JPEG, finds a library song, previews and prepares without triggering slides',
  {timeout:170000}, async t => {
  if (!browserPath) {
    assert.ok(!(process.platform === 'win32' && process.env.GITHUB_ACTIONS), 'Windows CI needs Chrome or Edge');
    t.skip('Set CHROME_PATH for the browser recognition test');
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'ck-recognition-'));
  const routes = [], errors = [], external = [];
  const track = {uuid:'8de0cd5e-5874-4c10-8162-140954b49a31', name:'Morning Light'};
  const other = {uuid:'0fc0b41c-e772-4673-b79e-98499930b3be', name:'12 · Cântă inimă'};
  const pp = http.createServer((req,res) => {
    routes.push(req.url);
    const reply = body => {res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
    if (req.url === '/version') return reply({api_version:'1',host_description:'Test'});
    if (req.url === '/v1/libraries') return reply([{id:{name:'Choir Songs',index:0}}]);
    if (req.url === '/v1/library/Choir%20Songs') return reply({updateType:'all',items:[track,other]});
    if (req.url === '/v1/presentation/' + track.uuid + '/focus') {res.writeHead(204);return res.end();}
    for (const id of [track,other]) if (req.url === '/v1/presentation/' + id.uuid) {
      return reply({id,groups:[{slides:[{text:id === track ? 'The morning fills the quiet hall' : 'Pașii mei răsună în vale',enabled:true,notes:'PRIVATE NOTES'}]}]});
    }
    res.writeHead(404);res.end();
  });
  let browser, app;
  try {
    await new Promise(resolve=>pp.listen(0,'127.0.0.1',resolve));
    fs.writeFileSync(path.join(root,'settings.json'),JSON.stringify({propresenter:{host:'127.0.0.1',port:pp.address().port}}));
    browser = await chromium.launch({executablePath:browserPath,headless:true});
    const page = await browser.newPage({viewport:{width:1280,height:800}});
    page.setDefaultTimeout(15000);
    page.on('pageerror', e => {errors.push(e.message); t.diagnostic(e.message.slice(0,250));});
    const photo = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1480; canvas.height = 550;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'white'; ctx.fillRect(0,0,1480,550);
      ctx.fillStyle = '#141414'; ctx.font = 'bold 80px Arial';
      ctx.fillText('Morning Light',90,140);
      ctx.font = '58px Arial';
      ctx.fillText('The morning fills the quiet hall',90,270);
      ctx.fillText('We greet the day together',90,370);
      return canvas.toDataURL('image/jpeg',0.96).split(',')[1];
    });
    const record = createSongInbox(root).submit({requestId:'f'.repeat(32),group:'Youth choir',title:'',photo});
    app = createChurchKitServer({dataDir:root,songPort:0});
    const origin = await app.listen(0);
    page.on('request',r=>{if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== origin) external.push(r.url());});
    page.on('response',r=>{if(r.status()>=400)t.diagnostic('HTTP ' + r.status() + ' ' + new URL(r.url()).pathname);});
    page.on('console',m=>{if(m.type()==='error') t.diagnostic(m.text().slice(0,200));});
    await page.goto(origin+'/#songs');
    await page.waitForSelector('#song-list article');
    await page.waitForFunction(()=>/Possible match|Photo needs review|No text found|Photo text/.test(document.querySelector('.match-hint')?.textContent),null,{timeout:48000});
    await page.getByRole('button',{name:'Find song',exact:true}).click();
    // The dialog opens immediately. The saved reading arrives in a separate
    // operator request, so the initial empty state is not a completed result.
    await page.locator('#find-text').waitFor({state:'visible'});
    t.diagnostic('Offline reader · ' + await page.innerText('#find-progress'));
    assert.match(await page.textContent('#find-text'), /morning light/i);
    await page.waitForSelector('.find-result');
    assert.equal(await page.locator('.find-result strong').first().innerText(),track.name);
    await page.getByRole('button',{name:'Preview',exact:true}).first().click();
    await page.waitForSelector('.find-result pre:visible');
    assert.equal(await page.locator('.find-result pre').first().innerText(),'The morning fills the quiet hall');
    assert.equal(routes.some(p=>p.endsWith('/focus')),false);
    await page.getByRole('button',{name:'Prepare in ProPresenter'}).first().click();
    await page.waitForFunction(()=>document.querySelector('#find-action').textContent.includes('Selected in ProPresenter'));
    await page.selectOption('#find-retry-language','ron');
    await page.click('#find-read');
    await page.waitForFunction(async id => {
      const reading = await fetch('/api/songs/'+id+'/lyrics').then(r=>r.json());
      return reading.language === 'ron' && reading.text.length > 5 &&
        document.querySelector('#find-text').textContent === reading.text && !document.querySelector('#find-read').disabled;
    },record.id,{timeout:46000,polling:250});
    assert.ok((await page.textContent('#find-text')).length > 5);
    await page.click('#find-close');
    await page.waitForSelector('#find-dialog:not([open])',{state:'attached'});
    await page.waitForFunction(()=>document.querySelector('#find-state').textContent.includes('2 with slide text'));
    await page.click('#find-open');
    await page.fill('#find-input','canta inima');
    await page.waitForSelector('.find-result');
    assert.equal(await page.innerText('.find-result strong'),other.name);
    await page.fill('#find-input','pasii mei rasuna');
    await page.waitForSelector('.find-result');
    assert.equal(await page.innerText('.find-result strong'),other.name);
    await page.setViewportSize({width:1024,height:720});
    assert.ok(await page.evaluate(()=>document.querySelector('#find-dialog').scrollWidth<=document.querySelector('#find-dialog').clientWidth));
    await page.click('#find-close');
    const address = privateNetworks()[0]?.address;
    if (address) {
      const url = await page.evaluate(async address => (await window.ChurchKitBridge.request('/api/songs/start',{address})).url, address);
      await page.locator('.nav-item[data-view="media"]').click();
      await page.waitForSelector('#view-media.active');
      const black = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width=1420; canvas.height=460;
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='#0d0d0d';ctx.fillRect(0,0,1420,460);
        ctx.fillStyle='white';ctx.font='bold 62px Arial';
        ctx.fillText('The morning fills the quiet hall',80,180);
        ctx.fillText('We greet the day together',80,290);
        return canvas.toDataURL('image/jpeg',0.96).split(',')[1];
      });
      const response = await fetch(url,{method:'POST',signal:AbortSignal.timeout(12000),headers:{
        Origin:new URL(url).origin,'X-SongCue':'1','Content-Type':'application/json'
      },body:JSON.stringify({group:'New group',photo:black,requestId:'1'.repeat(32)})});
      assert.equal(response.status,201);
      await response.arrayBuffer();
      await page.waitForSelector('#song-alert:visible');
      await page.waitForFunction(async () => {
        const {songs} = await (await fetch('/api/songs')).json();
        return /morning fills/i.test(songs[0].reading?.sample);
      },null,{timeout:47000,polling:400});
      assert.ok(await page.isVisible('#view-media.active'));
      assert.ok((await page.innerText('#song-alert-detail')).includes('New group'));
      await page.click('#song-review');
      await page.waitForFunction(()=>document.querySelector('.match-hint')?.textContent.includes('Morning Light'));
      await page.locator('#song-list article').first().getByText('Find song',{exact:true}).click();
      await page.waitForSelector('.find-result');
      assert.match(await page.innerText('.find-result span'),/Photo lyrics/);
      await page.click('#find-close');
      await page.click('#song-stop');
      t.diagnostic('Incoming dark-background lyric photo matched while MediaCue remained active.');
    }
    assert.deepEqual(routes.filter(p=>p.includes('/focus')||p.includes('/trigger')),['/v1/presentation/'+track.uuid+'/focus']);
    assert.equal((await fetch(origin+'/api/output').then(r=>r.json())).mode,'blank');
    assert.deepEqual(errors,[]);
    assert.deepEqual(external,[]);
  } finally {
    await browser?.close();
    app?.server.closeAllConnections();
    await app?.close();
    pp.closeAllConnections();
    await new Promise(resolve=>pp.close(resolve));
    fs.rmSync(root,{recursive:true,force:true});
  }
});
