'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createAudioCue,PORT}=require('../server/audio-cue.cjs');
const fs=require('node:fs');
const path=require('node:path');

test('AudioCue is reachable from the application navigation',()=>{
 const app=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
 const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
 assert.match(app,/if\(!\[.*'audio'.*\]\.includes\(view\)\)return/);
 assert.match(html,/data-view="audio"/);
 assert.match(html,/id="view-audio"/);
});

test('AudioCue defaults to off and rejects unapproved network addresses',async()=>{
 const audio=createAudioCue();
 assert.equal(audio.status().active,false);
 assert.equal(audio.status().url,'');
 await assert.rejects(audio.start('127.0.0.1'),/private network interface/);
 assert.throws(()=>audio.push('AAAA'),/Broadcast is off/);
 await audio.stop();
});

test('AudioCue serves token-protected browser audio and transfers PCM over SSE', {timeout:15000}, async t=>{
 const audio=createAudioCue();
 const ip=audio.status().addresses[0];
 if(!ip){t.skip('No private IPv4 interface on this runner');return;}
 let reader;
 try {
  const s=await audio.start(ip);
  const url=new URL(s.url);
  assert.equal(url.port,String(PORT));
  assert.match(url.pathname,/^\/[A-Za-z0-9_-]{8}$/);
  const get=(address,options={})=>fetch(address,{signal:AbortSignal.timeout(6000),...options});
  const page=await get(s.url);
  assert.equal(page.status,200);
  const html=await page.text();
  assert.match(html,/Tap Listen to hear live church audio/);
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(()=>new (require('node:vm').Script)(script));
  assert.equal((await get(url.origin+'/wrong-token')).status,404);
  assert.equal((await get(s.url,{method:'POST'})).status,403);
  const response=await get(s.url+'/events');
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/text\/event-stream/);
  reader=response.body.getReader();
  const decoder=new TextDecoder();
  assert.match(decoder.decode((await reader.read()).value),/ready/);
  assert.equal(audio.status().listeners,1);
  const frame=Buffer.from([0,0,255,127]).toString('base64');
  audio.push(frame);
  assert.equal(audio.status().frames,1);
  assert.equal(audio.status().peak,100);
  assert.ok(decoder.decode((await reader.read()).value).includes('data: '+frame));
  assert.throws(()=>audio.push('!'),/Invalid audio frame/);
 } finally {
  if(reader)await reader.cancel().catch(()=>{});
  await audio.stop();
 }
 assert.equal(audio.status().active,false);
 assert.equal(audio.status().listeners,0);
 assert.equal(audio.status().url,'');
});
