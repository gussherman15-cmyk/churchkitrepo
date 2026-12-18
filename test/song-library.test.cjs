'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const {setTimeout:wait} = require('node:timers/promises');
const {prepare,search} = require('../server/song-match.cjs');
const {createProPresenterLink} = require('../server/propresenter.cjs');
const {createSongLibrary} = require('../server/song-library.cjs');
const {createChurchKitServer} = require('../server/index.cjs');

const A = 'd9c330e6-a9fa-4c47-a48c-080ef1865285';
const B = 'e0d8e7d2-0233-458f-b580-c37e532e7ae0';
const titles = [{uuid:A, name:'123. Cântă inimă'}, {uuid:B,name:'Morning Light'}];
const config = {host:'127.0.0.1',port:1025};
const data = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'churchkit-match-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
};

test('rank title, hymn number, spelling, Romanian accents and OCR lines without guessing from chords', () => {
  const songs = [
    prepare({id:A,title:titles[0].name,library:'Choir',lyrics:'Glasul meu răsună peste vale\nThe morning light'}),
    prepare({id:B,title:titles[1].name,library:'Songs',lyrics:'The morning fills the quiet hall'}),
    prepare({id:'third',title:'Morning Light Returns',lyrics:'Another song'})
  ];
  const find = (query='',text='') => search(songs,query,text);
  assert.equal(find('morning light')[0].id,B);
  assert.equal(find('MORNing Ligth')[0].id,B);
  assert.equal(find('canta INIMA')[0].id,A);
  assert.equal(find('123')[0].id,A);
  assert.deepEqual(find('12'),[]);
  assert.equal(find('glasul meu rasuna')[0].id,A);
  assert.equal(find('', 'G D Am G\n1. Glasul meu răsună peste vale')[0].id,A);
  assert.equal(find('', 'Another Heading\nCântă inimă')[0].id,A);
  assert.equal(find('', 'The morning fills the quiet hall')[0].reason,'Photo lyrics');
  assert.deepEqual(find('', 'Am G D C\nChorus\nVerse 1\n3'),[]);
  assert.deepEqual(find('---'),[]);
  assert.deepEqual(find('Totally unrelated phrase'),[]);
  assert.equal(find('Morning')[0].library,'Songs');
  assert.ok(!('lyrics' in find('Morning')[0]));
});

test('song adapter uses named libraries, filters out disabled slides and notes and isolates focus from the generic bridge', async () => {
  const calls = [];
  const link = createProPresenterLink({getConfig:()=>config,fetchImpl:async (url,opts)=>{
    assert.equal(opts.redirect,'error');
    assert.equal(opts.method,'GET');
    const p = new URL(url).pathname;
    calls.push(p);
    if (p==='/v1/libraries') return Response.json([{id:{name:'Songs & Choir',index:0}}]);
    if (p==='/v1/library/Songs%20%26%20Choir') return Response.json({updateType:'all',items:titles});
    if (p==='/v1/presentation/'+A) return Response.json({presentation:{id:{uuid:A},groups:[
      {slides:[{text:'First line',notes:'secret',enabled:true},{text:'Hidden',enabled:false}]},
      {slides:[{text:'Second line'}]}
    ]}});
    if (p==='/v1/presentation/'+A+'/focus') return new Response(null,{status:204});
    return new Response(null,{status:404});
  }});
  const pp = link.songSource(config);
  const libs = await pp.libraries();
  assert.deepEqual(await pp.items(libs[0]),titles);
  assert.equal(await pp.presentation(A.toUpperCase()),'First line\n\nSecond line');
  assert.equal(calls.length,3);
  for (const bad of ['active','next','..',A+'/trigger',A+'%2Ftrigger',A+'?x=1',B+'#',null]) {
    await assert.rejects(pp.focus(bad));
    await assert.rejects(pp.presentation(bad));
  }
  await assert.rejects(pp.items({name:'../foo'}));
  await assert.rejects(link.request({path:'/v1/presentation/'+A+'/focus'}));
  assert.throws(()=>link.songSource({host:'public.example'}));
  assert.equal(calls.length,3);
  await pp.focus(A.toUpperCase());
  assert.deepEqual(calls.slice(3),['/v1/presentation/'+A+'/focus']);
});

async function idle(index) {
  for (let i=0; i<200 && index.status().scanning; i++) await wait(10);
  assert.equal(index.status().scanning,false);
}
test('sync, restart, offline preview, refresh and clear keep the selected host and presentation isolated', async t=>{
  const dataDir = data(t);
  const calls = [];
  let offline = false, key = 'PC1', items = titles;
  const source = () => ({
    key, async libraries(){if(offline)throw new Error('offline');return [{name:'Songs'}];},
    async items(){return items;},
    async presentation(id){if(offline)throw new Error('offline');return id===A?'Some words from the photo':'Other words';},
    async focus(id){calls.push(id);}
  });
  const create = () => createSongLibrary({dataDir,source,delay:1});
  let index = create();
  t.after(()=>index.close());
  const started = await index.sync();
  assert.equal(started.total,2);
  assert.equal(started.indexed,0);
  const version = started.version;
  assert.equal(index.find({title:'Canta inima'}).matches[0].id,A);
  await idle(index);
  assert.equal(index.status().indexed,2);
  assert.equal(index.find({text:'Some words from the photo'}).matches[0].id,A);
  assert.deepEqual(calls,[]);
  assert.equal((await index.preview({id:A,version})).cached,false);
  await index.focus({id:A,version});
  assert.deepEqual(calls,[A]);
  index.close();
  offline = true;
  index = create();
  assert.equal((await index.sync()).error,'offline');
  const saved = index.find({query:'from the photo'});
  assert.equal(saved.matches[0].id,A);
  assert.equal((await index.preview({id:A,version:saved.version})).cached,true);
  await assert.rejects(index.focus({id:A,version}));
  await assert.rejects(index.focus({id:'next',version:saved.version}));
  offline = false;
  items = [titles[1]];
  await index.sync(true);
  await assert.rejects(index.focus({id:A,version:saved.version}));
  assert.equal(index.find({query:'Canta'}).matches.length,0);
  const selected = index.find({query:'Morning Light'});
  key = 'PC2';
  await assert.rejects(index.focus({id:B,version:selected.version}));
  assert.equal(index.status().total,0);
  assert.deepEqual(calls,[A]);
  await index.sync();
  index.clear();
  await wait(20);
  assert.equal(index.status().total,0);
  assert.ok(!fs.existsSync(path.join(dataDir,'SongCue','library.json')));
});

test('pause and cancellation discard late responses, failed refresh preserves older titles', {timeout:15000}, async t=>{
  const dataDir = data(t);
  let unlock, hit, fail=false;
  const called = new Promise(resolve=>{hit=resolve;});
  const api = {key:'local',libraries:async()=>[{name:'Songs'}],
    items:async()=>{if(fail)throw new Error('Unavailable');return titles;},
    presentation:async()=>{hit();return new Promise(resolve=>{unlock=resolve;});}
  };
  const index=createSongLibrary({dataDir,source:()=>api,delay:1});
  t.after(()=>index.close());
  await index.sync();
  await called;
  index.pause(true);
  unlock('ignore late response');
  await wait(10);
  assert.equal(index.status().indexed,0);
  assert.equal(index.status().paused,true);
  fail=true;
  assert.equal((await index.sync(true)).error,'Unavailable');
  assert.equal(index.status().total,2);
  api.presentation=async id=>{if(id===A)throw Object.assign(new Error('Removed'),{status:404});return 'Next song';};
  index.pause(false);
  await idle(index);
  assert.equal(index.status().failed,1);
  assert.equal(index.status().indexed,1);
});

test('operator authentication and updater guard also protect song lookup, OCR saves and focus',{timeout:20000},async t=>{
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(),'ck-song-access-'));
  const app = createChurchKitServer({dataDir,songPort:0});
  const origin = await app.listen(0);
  t.after(async()=>{
    // Shutdown persists the media queue in this same temporary directory.
    try { app.server.closeAllConnections(); await app.close(); }
    finally { fs.rmSync(dataDir,{recursive:true,force:true}); }
  });
  const page = await fetch(origin);
  const headers = {Connection:'close',Origin:origin,Cookie:page.headers.get('set-cookie').split(';')[0],
    'Content-Type':'application/json','X-ChurchKit-Client':'1'};
  await page.arrayBuffer();
  const post = (p,h) => fetch(origin+'/api/'+p,{method:'POST',headers:h,body:'{}'});
  assert.equal((await fetch(origin+'/api/song-library')).status,401);
  assert.equal((await fetch(origin+'/api/songs/'+A+'/lyrics')).status,401);
  const routes=['songs/recognition','song-library/prepare','song-library/search','song-library/sync','song-library/clear'];
  for (const route of routes) {
    assert.equal((await post(route,{})).status,401);
    assert.equal((await post(route,{...headers,Origin:'http://other.example'})).status,403);
  }
  assert.equal((await post('song-library/prepare',headers)).status,409);
  app.freezeForUpdate();
  for (const route of routes) assert.equal((await post(route,headers)).status,503);
});
