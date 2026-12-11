'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createChurchKitServer}=require('../server/index.cjs');
const {ChromeSpeechHelper}=require('../public/speech-helper.js');

async function fixture(t,options={}){
 const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'churchkit-speech-'));
 const calls=[],streams=[];let running=false;
 const launcher={
  status:async()=>({available:true,supported:true,running,chromeMajor:135}),
  launch:async({url})=>{calls.push(['launch',url]);running=true;},
  showSetup:async({url})=>{calls.push(['show',url]);running=true;},
  close:async()=>{calls.push(['close']);running=false;}
 };
 const app=createChurchKitServer({dataDir,chromeSpeechLauncher:launcher,chromeSpeechOptions:{stopTimeout:100,disconnectTimeout:60,operatorTimeout:500,heartbeatMs:20,...options},media:{list:()=>[],shutdown:async()=>{}}});
 await app.listen(0);let cookie='';
 const token=new URL(app.speech.helperUrl).hash.slice(1);
 async function request(route,{method='GET',data,operator=false,helper=false,headers={}}={}){
  const payload=data===undefined?undefined:JSON.stringify(data);
  return new Promise((resolve,reject)=>{
   const req=http.request(app.origin+route,{method,headers:{...(operator?{Cookie:cookie,Origin:app.origin,'X-ChurchKit-Client':'1'}:{}),...(helper?{Authorization:'Bearer '+token,Origin:app.origin}:{}),...(payload?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}:{}),...headers}},res=>{
    let text='';res.on('data',chunk=>text+=chunk);res.on('end',()=>{let json;try{json=JSON.parse(text);}catch{}resolve({status:res.statusCode,headers:res.headers,text,json});});res.on('error',reject);
   });req.on('error',reject);req.end(payload);
  });
 }
 const home=await request('/');cookie=home.headers['set-cookie'][0].split(';')[0];
 async function stream(route,kind){
  return new Promise((resolve,reject)=>{
   const headers=kind==='helper'?{Authorization:'Bearer '+token}:{Cookie:cookie};
   const req=http.get(app.origin+route,{headers},res=>{
    if(res.statusCode!==200){res.resume();reject(new Error('SSE status '+res.statusCode));return;}
    let pending='';const events=[],waiters=[];
    const s={events,req,res,ended:false,destroy(){req.destroy();res.destroy();},wait(predicate){const found=events.find(predicate);if(found)return Promise.resolve(found);return new Promise((yes,no)=>{const timer=setTimeout(()=>{no(new Error('Timed out waiting for SSE event: '+JSON.stringify(events)));},2000);waiters.push({predicate,yes:value=>{clearTimeout(timer);yes(value);}});});}};
    streams.push(s);res.on('data',chunk=>{pending+=chunk;let end;while((end=pending.indexOf('\n\n'))>=0){const block=pending.slice(0,end);pending=pending.slice(end+2);const line=block.split('\n').find(v=>v.startsWith('data: '));if(!line)continue;const value=JSON.parse(line.slice(6));events.push(value);for(let i=waiters.length-1;i>=0;i--)if(waiters[i].predicate(value)){const [w]=waiters.splice(i,1);w.yes(value);}}});res.on('end',()=>s.ended=true);res.on('error',()=>{});resolve(s);
   });req.on('error',reject);
  });
 }
 async function start(language='en-US'){
  const result=await request('/api/chrome-speech/start',{method:'POST',data:{language,localOnly:false},operator:true});assert.equal(result.status,200,result.text);return result.json.sessionId;
 }
 async function event(sessionId,sequence,type,details={}){return request('/api/chrome-speech/helper/event',{method:'POST',data:{sessionId,sequence,type,...details},helper:true});}
 t.after(async()=>{for(const s of streams)s.destroy();await app.close();fs.rmSync(dataDir,{recursive:true,force:true});});
 return {app,calls,request,stream,start,event,token,launcher};
}

test('Chrome speech separates the operator and helper capabilities, and opens setup without recording',async t=>{
 const f=await fixture(t);
 assert.equal((await f.request('/api/chrome-speech/status')).status,401);
 const status=await f.request('/api/chrome-speech/status',{operator:true});assert.equal(status.json.available,true);assert.equal(status.json.recording,false);assert.equal(f.calls.length,0);
 assert.equal(status.text.includes(f.token),false);
 assert.equal((await f.request('/api/chrome-speech/helper/ready',{method:'POST',operator:true,data:{supported:true,version:135,permission:'prompt'}})).status,401);
 assert.equal((await f.request('/api/chrome-speech/helper/ready',{method:'POST',helper:true,headers:{Origin:'https://example.com'},data:{supported:true,version:135,permission:'prompt'}})).status,403);
 assert.equal((await f.request('/api/chrome-speech/helper/ready',{method:'POST',headers:{Authorization:'Bearer '+('é'.repeat(64))},data:{}})).status,401);
 assert.equal((await f.request('/api/chrome-speech/start',{method:'POST',helper:true,data:{language:'en-US',localOnly:false}})).status,401);
 assert.equal((await f.request('/api/bootstrap',{helper:true})).status,401);
 const opened=await f.request('/api/chrome-speech/open',{operator:true,method:'POST',data:{}});assert.equal(opened.status,200);assert.equal(opened.json.recording,false);assert.deepEqual(f.calls.map(c=>c[0]),['show']);
 assert.doesNotThrow(()=>f.app.assertCanUpdate());
 assert.equal((await f.request('/api/chrome-speech/start',{method:'POST',operator:true,headers:{Origin:'https://example.com'},data:{language:'en-US',localOnly:false}})).status,403);
 assert.equal((await f.request('/api/chrome-speech/start',{method:'POST',operator:true,data:{language:'en-US',localOnly:true}})).status,400);
});

test('selected and custom locales travel through the real bridge and helper to recognition and back',async t=>{
 const f=await fixture(t),commands=await f.stream('/api/chrome-speech/helper/commands','helper');
 const catalog=await f.request('/speech-languages.js');assert.equal(catalog.status,200);assert.match(catalog.text,/ChurchKitSpeechLanguages/);
 const recognizers=[],tracks=[];
 class Recognition {
  constructor(){recognizers.push(this);this.processLocally=true;}
  start(track){this.track=track;this.onstart?.();}
  stop(){this.onend?.();}
  abort(){this.onend?.();}
  result(value){this.onresult({resultIndex:0,results:[Object.assign([{transcript:value}],{isFinal:true})]});}
 }
 const client=new ChromeSpeechHelper({window:{setTimeout,clearTimeout,addEventListener(){}},navigator:{mediaDevices:{
  getUserMedia:async()=>{const track={kind:'audio',readyState:'live',addEventListener(){},stop(){this.readyState='ended';}};tracks.push(track);return {getAudioTracks:()=>[track],getTracks:()=>[track]};},enumerateDevices:async()=>[]
 }},Recognition,token:f.token,fetch:async(route,init)=>{
  const response=await f.request(route,{method:'POST',data:JSON.parse(init.body),helper:true});
  return {ok:response.status===200,status:response.status,json:async()=>response.json};
 }});
 client.connected=true;client.permission='granted';
 for(const [requested,locale,words] of [['FR-fr','fr-FR','Dieu est amour.'],['ar-EG','ar-EG','الله محبة'],['ja-JP','ja-JP','神は愛です。'],['fr-CA','fr-CA','Bonjour à tous.']]){
  const id=await f.start(requested),command=await commands.wait(value=>value.type==='start'&&value.sessionId===id);
  assert.equal(command.language,locale);
  const operator=await f.stream('/api/chrome-speech/events?sessionId='+id,'operator');
  await client.handleCommand(command);const session=client.current;await session.capturePromise;await client.delivery;
  const recognition=recognizers.at(-1);assert.equal(recognition.lang,locale);assert.equal(recognition.processLocally,false);
  recognition.result(words);await client.delivery;
  const transcript=await operator.wait(value=>value.type==='final');assert.equal(transcript.language,locale);assert.equal(transcript.text,words);
  await client.finish(session);await operator.wait(value=>value.type==='end');assert.equal(f.app.speech.recording,false);
 }
 assert.ok(tracks.every(track=>track.readyState==='ended'));
});

test('invalid locale inputs are rejected before Chrome is opened',async t=>{
 const f=await fixture(t);
 for(const language of [undefined,null,{},'auto','und','English','en_US','fr-FR\n','<script>','a'.repeat(64),'en-US-x-private']){
  const response=await f.request('/api/chrome-speech/start',{method:'POST',operator:true,data:{language,localOnly:false}});
  assert.equal(response.status,400,JSON.stringify(language));assert.match(response.json.error,/valid language locale/);
 }
 assert.equal(f.calls.length,0);assert.equal(f.app.speech.recording,false);
});

test('Chrome speech replays ordered events, deduplicates helper retries and flushes final text before end',async t=>{
 const f=await fixture(t);
 await f.request('/api/chrome-speech/helper/ready',{method:'POST',helper:true,data:{supported:true,version:135,permission:'granted'}});
 const helper=await f.stream('/api/chrome-speech/helper/commands','helper');
 const id=await f.start('ro-RO');const command=await helper.wait(v=>v.type==='start');assert.equal(command.sessionId,id);assert.equal(command.language,'ro-RO');
 assert.throws(()=>f.app.freezeForUpdate(),/Stop Chrome speech/);
 await f.event(id,1,'status',{state:'listening'});await f.event(id,2,'interim',{text:'Bună'});await f.event(id,3,'final',{text:'Bună ziua'});
 const duplicate=await f.event(id,3,'final',{text:'Bună ziua'});assert.equal(duplicate.json.duplicate,true);
 const operator=await f.stream('/api/chrome-speech/events?sessionId='+id+'&after=0','operator');
 await operator.wait(v=>v.type==='final');assert.equal(operator.events.filter(v=>v.type==='final').length,1);
 const stopped=await f.request('/api/chrome-speech/stop',{method:'POST',operator:true,data:{sessionId:id}});assert.equal(stopped.status,200);assert.equal(stopped.json.stopping,true);
 await helper.wait(v=>v.type==='stop');assert.throws(()=>f.app.assertCanUpdate(),/Stop Chrome speech/);
 await f.event(id,4,'final',{text:'Pace tuturor'});await f.event(id,5,'end');await operator.wait(v=>v.type==='end');
 const types=operator.events.map(v=>v.type);assert.ok(types.lastIndexOf('final')<types.indexOf('end'));assert.equal(f.app.speech.recording,false);assert.doesNotThrow(()=>f.app.assertCanUpdate());
 const replay=await f.stream('/api/chrome-speech/events?sessionId='+id+'&after=2','operator');await replay.wait(v=>v.type==='end');assert.ok(replay.events.every(v=>v.sequence>2));assert.equal(replay.events.filter(v=>v.text==='Bună ziua').length,1);
 for(const route of ['/api/output','/api/bootstrap']){const r=await f.request(route,{operator:route==='/api/bootstrap'});assert.equal(r.text.includes('Pace tuturor'),false);assert.equal(r.text.includes(f.token),false);}
});

test('Chrome speech rejects missing sequences and unsafe payloads without consuming the next event',async t=>{
 const f=await fixture(t),id=await f.start();
 const operator=await f.stream('/api/chrome-speech/events?sessionId='+id,'operator');
 assert.equal((await f.event(id,2,'final',{text:'Skipped'})).status,409);
 assert.equal((await f.event(id,1,'final',{text:'bad\u0000text'})).status,400);
 assert.equal((await f.event(id,1,'final',{text:'x'.repeat(16001)})).status,400);
 assert.equal((await f.event(id,1,'status',{state:'made-up'})).status,400);
 assert.equal((await f.event(id,1,'final',{text:'Accepted'})).status,200);
 await operator.wait(v=>v.text==='Accepted');
 assert.equal((await f.request('/api/chrome-speech/start',{method:'POST',operator:true,data:{language:'en-US',localOnly:false}})).status,409);
 await f.event(id,2,'end');
});

test('Chrome speech stops an orphaned recording and holds the update guard until helper shutdown',async t=>{
 const f=await fixture(t,{operatorTimeout:50,stopTimeout:100});const id=await f.start();
 const operator=await f.stream('/api/chrome-speech/events?sessionId='+id,'operator');operator.destroy();
 await new Promise(resolve=>setTimeout(resolve,75));assert.equal(f.app.speech.recording,true);assert.throws(()=>f.app.assertCanUpdate(),/Stop Chrome speech/);
 await new Promise(resolve=>setTimeout(resolve,140));assert.equal(f.app.speech.recording,false);assert.ok(f.calls.some(c=>c[0]==='close'));assert.doesNotThrow(()=>f.app.assertCanUpdate());
 const replay=await f.stream('/api/chrome-speech/events?sessionId='+id,'operator');await replay.wait(v=>v.type==='end');assert.ok(replay.events.some(v=>v.code==='operator-disconnected'));
});

test('ChurchKit shutdown accepts the last Chrome final result before closing the helper',async t=>{
 const f=await fixture(t,{stopTimeout:1000});const helper=await f.stream('/api/chrome-speech/helper/commands','helper');const id=await f.start();
 const operator=await f.stream('/api/chrome-speech/events?sessionId='+id,'operator');
 const closing=f.app.close();await helper.wait(v=>v.type==='stop');
 assert.equal((await f.event(id,1,'final',{text:'Last saved phrase'})).status,200);
 assert.equal((await f.event(id,2,'end')).status,200);
 await operator.wait(v=>v.type==='end');await closing;
 assert.equal(operator.events.at(-2).text,'Last saved phrase');assert.equal(operator.events.at(-1).type,'end');assert.ok(f.calls.some(c=>c[0]==='close'));
});

test('A reconnected helper receives stop for a retired session, never a replayed start',async t=>{
 const f=await fixture(t,{stopTimeout:1000});const helper=await f.stream('/api/chrome-speech/helper/commands','helper');const id=await f.start();
 const operator=await f.stream('/api/chrome-speech/events?sessionId='+id,'operator');helper.destroy();
 await operator.wait(v=>v.code==='helper-disconnected');
 const reconnect=await f.stream('/api/chrome-speech/helper/commands','helper');await reconnect.wait(v=>v.type==='stop');
 assert.equal(reconnect.events.some(v=>v.type==='start'),false);assert.equal(f.app.speech.recording,true);
 await f.event(id,1,'end');await operator.wait(v=>v.type==='end');assert.equal(f.app.speech.recording,false);
});

test('Stop timeout preserves an explicit interim fallback and refuses updates if owned Chrome cannot close',async t=>{
 const f=await fixture(t,{stopTimeout:35});const normalClose=f.launcher.close;
 f.launcher.close=async()=>{throw new Error('Close the Chrome speech window and try again.');};
 const id=await f.start(),operator=await f.stream('/api/chrome-speech/events?sessionId='+id,'operator');
 await f.event(id,1,'interim',{text:'Unconfirmed last phrase'});
 await f.request('/api/chrome-speech/stop',{method:'POST',operator:true,data:{sessionId:id}});
 await operator.wait(v=>v.type==='end');
 const fallback=operator.events.find(v=>v.type==='final');assert.equal(fallback.text,'Unconfirmed last phrase');assert.equal(fallback.interimFallback,true);
 assert.ok(operator.events.some(v=>v.code==='helper-close-failed'));assert.throws(()=>f.app.assertCanUpdate(),/Stop Chrome speech/);
 f.launcher.close=normalClose;await f.app.speech.close();assert.doesNotThrow(()=>f.app.assertCanUpdate());
});

test('A slow Chrome launch cannot restart a session retired while launch was pending',async t=>{
 const f=await fixture(t,{stopTimeout:1000});let launched,release;
 const entered=new Promise(resolve=>launched=resolve),pending=new Promise(resolve=>release=resolve);
 f.launcher.launch=async()=>{launched();await pending;};
 const starting=f.request('/api/chrome-speech/start',{method:'POST',operator:true,data:{language:'en-US',localOnly:false}});
 await entered;const helper=await f.stream('/api/chrome-speech/helper/commands','helper');const first=await helper.wait(v=>v.type==='start');
 const operator=await f.stream('/api/chrome-speech/events?sessionId='+first.sessionId,'operator');helper.destroy();await operator.wait(v=>v.code==='helper-disconnected');
 const reconnect=await f.stream('/api/chrome-speech/helper/commands','helper');await reconnect.wait(v=>v.type==='stop');release();
 assert.equal((await starting).status,409);assert.equal(reconnect.events.some(v=>v.type==='start'),false);
 await f.event(first.sessionId,1,'end');
});
