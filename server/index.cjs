'use strict';
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {randomBytes,randomUUID}=require('node:crypto');
const {writeJSON,readJSON}=require('./storage.cjs');
const Election=require('./election.cjs');
const Layouts=require('../public/screen-layouts.js');
const {createProPresenterLink}=require('./propresenter.cjs');
const {createMediaManager}=require('./media.cjs');
const {createChromeSpeechBridge}=require('./chrome-speech.cjs');
const {createAudioCue}=require('./audio-cue.cjs');
const {createSongCue}=require('./song-cue.cjs');
const {createSongLibrary}=require('./song-library.cjs');
const APP_VERSION=require('../package.json').version;
const DEFAULT_SETTINGS={churchName:'',propresenter:{host:'127.0.0.1',port:1025,scriptureMessageId:'',electionMessageId:'',referenceToken:'Reference',verseToken:'Verse',titleToken:'Title',resultsToken:'Results'}};
const mime={'.mjs':'text/javascript; charset=utf-8','.wasm':'application/wasm','.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.ttf':'font/ttf','.json':'application/json','.mp4':'video/mp4','.mp3':'audio/mpeg'};
function createChurchKitServer(options={}){
 const dataDir=path.resolve(options.dataDir||process.env.CHURCHKIT_DATA_DIR||path.join(process.env.APPDATA||path.join(os.homedir(),'.config'),'ChurchKit'));
 const mediaDir=path.resolve(options.mediaDir||path.join(dataDir,'Media'));
 const toolsDir=path.resolve(options.toolsDir||path.join(__dirname,'..','tools'));
 const publicDir=path.join(__dirname,'..','public');
 fs.mkdirSync(dataDir,{recursive:true});fs.mkdirSync(mediaDir,{recursive:true});
 const settingsFile=path.join(dataDir,'settings.json'),electionFile=path.join(dataDir,'election.json');
 const layoutsFile=path.join(dataDir,'screen-layouts.json'),draftFile=path.join(dataDir,'screen-layouts-draft.json');
 const savedLayouts=readJSON(layoutsFile,{revision:0,layouts:Layouts.defaultLayouts()});
 let designs={revision:savedLayouts.revision||0,layouts:Layouts.validateLayouts(savedLayouts.layouts)};
 let draft=readJSON(draftFile,null);
 const savedSettings=readJSON(settingsFile,DEFAULT_SETTINGS);
 let settings={...DEFAULT_SETTINGS,...savedSettings,propresenter:{...DEFAULT_SETTINGS.propresenter,...savedSettings.propresenter}};
 const saved=readJSON(electionFile,{revision:0,session:Election.emptySession()});
 let election={revision:saved.revision||0,session:Election.validateSession(saved.session)};
 // Restarts never re-publish an election or replay a ProPresenter trigger.
 let output=Election.publicSnapshot(election.session,'blank');
 let counting={visible:false,error:null};
 let origin='',serverPort=0,publishing=false,updateFrozen=false,activeWrites=0;
 const cookie=randomBytes(32).toString('hex');
 const eventClients=new Map(),outputClients=new Map();
 const layoutKey=snapshot=>snapshot.mode+':'+snapshot.layoutRevision;
 function transferOutput(previous,next){
  if(previous&&layoutKey(previous)===layoutKey(next)){const {layout,...small}=next;return small;}
  return next;
 }
 function writeEvent(res,type,data){
  if(res.destroyed||res.writableEnded)return;
  // A disconnected or stalled projector must not accumulate unlimited images.
  if(res.writableLength>16*1024*1024){res.destroy();return;}
  res.write('event: '+type+'\ndata: '+JSON.stringify(data)+'\n\n');
 }
 function sendOutput(clients,res){
  const previous=clients.get(res),key=layoutKey(output);
  const value=previous===key?transferOutput(output,output):output;
  writeEvent(res,'output',value);clients.set(res,key);
 }
 function emit(type,data){
  for(const res of eventClients.keys()){
   if(type==='output')sendOutput(eventClients,res);else writeEvent(res,type,data);
  }
  if(type==='output')for(const res of outputClients.keys())sendOutput(outputClients,res);
 }
 function setOutput(snapshot){
  output=snapshot.mode==='blank'?snapshot:{...snapshot,layoutRevision:designs.revision,layout:designs.layouts[snapshot.mode]};
  emit('output',output);return output;
 }
 function setCounting(visible,error=null){counting={visible,error};emit('counting',counting);}
 function refreshLiveCount(){
  if(counting.visible){
   try {
    setOutput({...Election.publicSnapshot(election.session,'results'),live:true});
    if(counting.error)setCounting(true);
   } catch(error) {
    // Keep the last valid audience frame and the operator's live-count setting.
    // A save/validation problem must not forcibly switch to a waiting screen.
    setCounting(true,'Live results were preserved, but could not refresh: '+error.message);
   }
  }else if(output.mode==='counting')setOutput(Election.publicSnapshot(election.session,'counting'));
 }
 function startEvents(req,res,clients,publicOnly=false){
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive','X-Accel-Buffering':'no'});
  res.write(': ChurchKit connected\n\n');clients.set(res,null);sendOutput(clients,res);
  if(!publicOnly)writeEvent(res,'counting',counting);
  if(!publicOnly){
   try{writeEvent(res,'songs',songs.summary());}
   catch{writeEvent(res,'songs',{error:'SongCue could not load the inbox. Open SongCue for details.'});}
  }
  const timer=setInterval(()=>{if(!res.destroyed&&!res.writableEnded)res.write(': ping\n\n');},20000);
  const cleanup=()=>{
   clearInterval(timer);
   if(!clients.delete(res))return;
   // Native capture runs outside the renderer. A crashed or reloaded operator
   // window must never leave it broadcasting unattended. Output viewers do
   // not own this lease. VerseCue has its own stream and close handler.
   if(native&&!publicOnly&&!clients.size&&audio.status().nativeActive){
    void audio.stop('Broadcast stopped because the operator window disconnected.');
   }
  };
  req.on('close',cleanup);res.on('close',cleanup);
 }
 function currentDraft(){return draft&&draft.baseRevision===designs.revision&&draft.layouts?draft:null;}
 function draftRevision(){return draft&&draft.baseRevision===designs.revision&&Number.isSafeInteger(draft.draftRevision)?draft.draftRevision:0;}
 function checkDraftRevision(value){
  if(value!==draftRevision())throw Object.assign(new Error('The layout draft changed in another window. Export your preview before choosing Reload saved layouts.'),{statusCode:409,draftConflict:true});
 }
 function assertOutputIdle(){if(publishing)throw Object.assign(new Error('An output change is already in progress. Wait for it to finish.'),{statusCode:409});}
 const pp=options.pp||createProPresenterLink({getConfig:()=>settings.propresenter});
 // Clear only the configured legacy scripture layer once per server run.
 // ProPresenter availability must not be required for local scripture output.
 const attemptedLegacyScripture=new Set();
 async function clearLegacyScripture(){
  const {host,port,scriptureMessageId:id,electionMessageId}=settings.propresenter;
  if(!id)return '';
  const key=JSON.stringify([host,port,id]);
  if(attemptedLegacyScripture.has(key))return '';
  attemptedLegacyScripture.add(key);
  if(id===electionMessageId)return 'The old scripture and election Message are the same. Clear the old scripture overlay manually in ProPresenter.';
  try{await pp.clear('scripture');return '';}
  catch{return 'Scripture is using your saved layout. Clear the old scripture Message in ProPresenter if it is still visible.';}
 }
 const media=options.media||createMediaManager({dataDir,mediaDir,toolsDir,onChange:jobs=>emit('media',jobs)});
 const native=options.nativePreview?.capture;
 let entryPath=options.nativePreview?.entryPath;
 const audio=createAudioCue({native});
 const songs=createSongCue({dataDir,port:options.songPort,onChange:state=>{
  emit('songs',state);
  if(state.received)options.onSongSubmitted?.(state.pending);
 }});
 const library=createSongLibrary({dataDir,source:()=>pp.songSource(settings.propresenter)});
 const speech=createChromeSpeechBridge({launcher:options.chromeSpeechLauncher,...options.chromeSpeechOptions});
 function json(res,value,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));}
 async function body(req,limit=16*1024*1024){
  if(!(req.headers['content-type']||'').startsWith('application/json')) throw Object.assign(new Error('Use JSON for this request.'),{statusCode:415});
  const chunks=[];let bytes=0;
  for await(const chunk of req){bytes+=chunk.length;if(bytes>limit)throw Object.assign(new Error('Request too large.'),{statusCode:413});chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');}catch{throw new Error('Invalid JSON.');}
 }
 function authorize(req){
  const cookies=String(req.headers.cookie||'').split(';').map(s=>s.trim());
  if(!cookies.includes('churchkit='+cookie)) throw Object.assign(new Error('Open the ChurchKit interface first.'),{statusCode:401});
  if(req.headers.origin&&req.headers.origin!==origin)throw Object.assign(new Error('Request origin is not allowed.'),{statusCode:403});
  if(req.method!=='GET'&&(req.headers['x-churchkit-client']!=='1'||req.headers.origin!==origin))throw Object.assign(new Error('Request must come from ChurchKit.'),{statusCode:403});
 }
 function securityHeaders(res,outputPage=false){
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
  res.setHeader('Cross-Origin-Resource-Policy',outputPage?'cross-origin':'same-origin');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https: blob:; worker-src 'self' blob:; media-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-src 'self' blob:; frame-ancestors "+(outputPage?'*':"'self'"));
 }
 async function handler(req,res){
  let countedWrite=false;
  try{
   if(req.headers.host!=='127.0.0.1:'+serverPort) return json(res,{error:'Use the local ChurchKit address.'},403);
   const url=new URL(req.url,origin),p=url.pathname;
   const isOutput=p==='/output'||p==='/output.html'||p==='/api/output'||p==='/api/output/events';
   securityHeaders(res,isOutput);
   // The preview's one-use entry URL is supplied to WebView2 through a private
   // pipe. Visiting the loopback homepage in another browser cannot grant
   // microphone access. Audience output stays read-only on its usual routes.
   if(native){
    if(entryPath && p===entryPath && req.method==='GET'){
     entryPath=null;
     res.writeHead(303,{'Location':'/','Cache-Control':'no-store','Set-Cookie':'churchkit='+cookie+'; HttpOnly; SameSite=Strict; Path=/'});
     return res.end();
    }
    if(!isOutput && (p==='/' || p==='/index.html' || p.startsWith('/preview/')))authorize(req);
   }
   if(p==='/api/output'&&req.method==='GET'){
    if(url.searchParams.get('since')===output.id){res.writeHead(304,{'Cache-Control':'no-store'});res.end();return;}
    return json(res,output);
   }
   if(p==='/api/output/events'&&req.method==='GET')return startEvents(req,res,outputClients,true);
   if(p.startsWith('/api/chrome-speech/helper/')){
    speech.authorizeHelper(req);
    if(p==='/api/chrome-speech/helper/commands'&&req.method==='GET')return speech.connectHelper(req,res);
    // Keep final speech delivery available during shutdown. These routes cannot
    // start recording or change any election, layout or application settings.
    if(p==='/api/chrome-speech/helper/ready'&&req.method==='POST')return json(res,speech.ready(await body(req,128*1024)));
    if(p==='/api/chrome-speech/helper/event'&&req.method==='POST')return json(res,speech.helperEvent(await body(req,128*1024)));
    return json(res,{error:'Unknown speech helper route.'},404);
   }
   if(p.startsWith('/api/')){
    authorize(req);
    if(!['GET','HEAD'].includes(req.method)){
     if(updateFrozen)return json(res,{error:'ChurchKit is saving and restarting for an update. Try again after it opens.'},503);
     activeWrites++;countedWrite=true;
    }
    if(p==='/api/songs'&&req.method==='GET')return json(res,songs.status());
    const lyricPath=p.match(/^\/api\/songs\/([a-f0-9-]{36})\/lyrics$/);
    if(lyricPath&&req.method==='GET')return json(res,songs.reading(lyricPath[1]));
    if(p==='/api/songs/recognition'&&req.method==='POST')return json(res,songs.recognise(await body(req,80000)));
    if(p==='/api/song-library'&&req.method==='GET')return json(res,library.status());
    if(p.startsWith('/api/song-library/')&&req.method==='POST'){
     const data=await body(req,4096);
     if(p==='/api/song-library/sync')return json(res,await library.sync(data.refresh===true));
     if(p==='/api/song-library/pause')return json(res,library.pause(data.paused));
     if(p==='/api/song-library/clear')return json(res,library.clear());
     if(p==='/api/song-library/search')return json(res,library.find(data.id?songs.reading(data.id):{query:data.query}));
     if(p==='/api/song-library/preview')return json(res,await library.preview(data));
     if(p==='/api/song-library/prepare')return json(res,await library.focus(data));
    }
    if(p==='/api/songs/qr.svg'&&req.method==='GET'){
     const image=songs.qr();
     if(!image)return json(res,{error:'Open the song form first.'},404);
     res.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'no-store'});return res.end(image);
    }
    const songPhoto=p.match(/^\/api\/songs\/([a-f0-9-]{36})\/photo$/);
    if(songPhoto&&req.method==='GET'){
     const image=songs.photo(songPhoto[1]);
     res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'no-store','Content-Disposition':'inline; filename="song.jpg"'});return res.end(image);
    }
    if(req.method==='POST'&&['/api/songs/start','/api/songs/stop','/api/songs/regenerate','/api/songs/mark','/api/songs/delete'].includes(p)){
     const action=await body(req,4096);
     if(p==='/api/songs/start')await songs.start(action.address,action.previousLink);
     if(p==='/api/songs/stop')await songs.stop();
     if(p==='/api/songs/regenerate')await songs.regenerate(action);
     if(p==='/api/songs/mark')songs.mark(action);
     if(p==='/api/songs/delete')songs.remove(action);
     return json(res,songs.status());
    }
    if(native&&p==='/api/native/ready'&&req.method==='POST'){
     await body(req,1024);json(res,{ok:true});options.nativePreview.onReady?.();return;
    }
    if(native&&p==='/api/native/inputs'&&req.method==='GET')return json(res,await native.devices());
    if(native&&p==='/api/native/verse'&&req.method==='POST'){
     const input=await body(req,4096);
     await native.streamToVerse(input.deviceId,res);
     return;
    }
    if(p==='/api/audio/status'&&req.method==='GET')return json(res,audio.status());
    if(p==='/api/audio/start'&&req.method==='POST'){
     const input=await body(req,4096);
     return json(res,await audio.start(input.address,input.deviceId));
    }
    if(p==='/api/audio/stop'&&req.method==='POST'){await body(req,4096);await audio.stop();return json(res,audio.status());}
    if(p==='/api/audio/frame'&&req.method==='POST'){audio.push((await body(req,50000)).data);return json(res,{ok:true});}
    if(p==='/api/chrome-speech/status'&&req.method==='GET')return json(res,await speech.status());
    if(p==='/api/chrome-speech/start'&&req.method==='POST')return json(res,await speech.start(await body(req,16384)));
    if(p==='/api/chrome-speech/stop'&&req.method==='POST')return json(res,speech.stop(await body(req,16384)));
    if(p==='/api/chrome-speech/open'&&req.method==='POST'){await body(req,16384);return json(res,await speech.open());}
    if(p==='/api/chrome-speech/events'&&req.method==='GET')return speech.connectOperator(req,res,url);
    if(p==='/api/bootstrap'&&req.method==='GET')return json(res,{version:APP_VERSION,...(native?{nativePreview:true}:{}),settings,election,output,counting,layoutRevision:designs.revision,media:media.list(),paths:{dataDir,mediaDir,toolsDir},outputUrl:origin+'/output'});
    if(p==='/api/layouts'&&req.method==='GET')return json(res,{...designs,draft:currentDraft(),draftRevision:draftRevision()});
    if(p==='/api/layouts'&&req.method==='POST'){
     const b=await body(req);assertOutputIdle();
     if(b.revision!==designs.revision)return json(res,{error:'The screen layouts changed in another window. Export your draft, then reload the saved layouts.',conflict:true,revision:designs.revision},409);
     checkDraftRevision(b.draftRevision);
     const next={revision:designs.revision+1,layouts:Layouts.validateLayouts(b.layouts)};
     writeJSON(layoutsFile,next);designs=next;
     // Older drafts are ignored by their base revision even if disk cleanup fails.
     draft=null;try{fs.rmSync(draftFile,{force:true});}catch{}
     if(output.mode!=='blank')setOutput({...output,id:randomUUID(),publishedAt:new Date().toISOString()});
     emit('layouts',{revision:designs.revision});
     return json(res,{...designs,draft:null,draftRevision:0,output,counting});
    }
    if(p==='/api/layouts/draft'&&req.method==='POST'){
     const b=await body(req);
     if(b.baseRevision!==designs.revision)return json(res,{error:'The saved layouts changed in another window. Export your draft before reloading.',conflict:true,revision:designs.revision},409);
     checkDraftRevision(b.draftRevision);
     const next={baseRevision:designs.revision,draftRevision:draftRevision()+1,layouts:b.layouts===null?null:Layouts.validateLayouts(b.layouts),savedAt:new Date().toISOString()};
     // Keep a deletion revision so a stale window cannot recreate a discarded draft.
     writeJSON(draftFile,next);draft=next;return json(res,{saved:true,baseRevision:next.baseRevision,draftRevision:next.draftRevision,savedAt:next.savedAt,...(next.layouts===null?{draft:null}:{})});
    }
    if(p==='/api/settings'&&req.method==='GET')return json(res,settings);
    if((p==='/api/settings'||p==='/api/pp/config')&&req.method==='POST'){
     const b=await body(req);const prop=b.propresenter||b;
     const old=settings;const next={...settings,churchName:typeof b.churchName==='string'?b.churchName.slice(0,200):settings.churchName,propresenter:{}};
     for(const [key,def] of Object.entries(DEFAULT_SETTINGS.propresenter))next.propresenter[key]=key==='port'?Number(prop[key]??settings.propresenter[key]):String(prop[key]??settings.propresenter[key]??def).slice(0,300);
     // Validate locally without requiring ProPresenter to be online.
     if(!Number.isInteger(next.propresenter.port)||next.propresenter.port<1||next.propresenter.port>65535)throw new Error('Enter a port between 1 and 65535.');
     if(!next.propresenter.host||/[\s/:?#@\\]/.test(next.propresenter.host))throw new Error('Enter a computer address, such as 127.0.0.1 or 192.168.1.20.');
     settings=next;try{writeJSON(settingsFile,settings);}catch(e){settings=old;throw e;}
     if(old.propresenter.host!==settings.propresenter.host||old.propresenter.port!==settings.propresenter.port)library.invalidate();
     emit('settings',settings);return json(res,settings);
    }
    if(p==='/api/pp/config'&&req.method==='GET')return json(res,settings.propresenter);
    if(p==='/api/pp/status'&&req.method==='GET')return json(res,await pp.status());
    if(p==='/api/pp/messages'&&req.method==='GET')return json(res,await pp.messages());
    if(p==='/api/pp/request'&&req.method==='POST')return json(res,await pp.request(await body(req)));
    if(p==='/api/pp/scripture'&&req.method==='POST')return json(res,await pp.showScripture(await body(req)));
    if(p==='/api/pp/clear'&&req.method==='POST')return json(res,await pp.clear((await body(req)).kind));
    if(p==='/api/election'&&req.method==='GET')return json(res,election);
    if(p==='/api/election'&&req.method==='POST'){
     const b=await body(req);
     if(b.revision!==election.revision) return json(res,{error:'This election changed in another window. Reload before editing.',conflict:true,revision:election.revision},409);
     const next={revision:election.revision+1,session:Election.validateSession(b.session)};
     writeJSON(electionFile,next);election=next;emit('election',{revision:election.revision});
     const previous=output;refreshLiveCount();
     return json(res,{...election,counting,...(previous!==output?{output:transferOutput(previous,output)}:{})});
    }
    if(p==='/api/election/counting'&&req.method==='POST'){
     const b=await body(req);assertOutputIdle();
     if(typeof b.show!=='boolean')throw new Error('Choose whether to show counting.');
     // Hiding must still work when another window has saved a newer count.
     if(b.show&&b.revision!==election.revision)return json(res,{error:'Save the latest count before showing counting.',conflict:true,revision:election.revision},409);
     const next=Election.publicSnapshot(election.session,b.show?'results':'counting');
     setCounting(b.show);setOutput({...next,...(b.show?{live:true}:{})});
     return json(res,{output,counting});
    }
    if(p==='/api/output/scripture'&&req.method==='POST'){
     const b=await body(req);assertOutputIdle();
     if(typeof b.reference!=='string'||!b.reference.trim()||b.reference.length>300||typeof b.text!=='string'||!b.text.trim()||b.text.length>20000)throw new Error('Choose a scripture reference and passage before showing it.');
     if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(b.reference+b.text))throw new Error('Scripture contains unsupported control characters.');
     publishing=true;
     try{
      const legacyWarning=await clearLegacyScripture();
      setCounting(false);setOutput({mode:'scripture',id:randomUUID(),reference:b.reference,text:b.text,churchName:settings.churchName,publishedAt:new Date().toISOString()});
      return json(res,{output,counting,...(legacyWarning?{legacyWarning}:{})});
     }finally{publishing=false;}
    }
    if(p==='/api/output/clear'&&req.method==='POST'){
     const b=await body(req);assertOutputIdle();
     if(!['scripture','election','all'].includes(b.kind))throw new Error('Choose the screen to hide.');
     const matches=b.kind==='all'||b.kind==='scripture'&&output.mode==='scripture'||b.kind==='election'&&['results','counting'].includes(output.mode);
     if(matches){setCounting(false);setOutput(Election.publicSnapshot(election.session,'blank'));}
     return json(res,{output,counting});
    }
    if(p==='/api/election/publish'&&req.method==='POST'){
     const b=await body(req);
     if(publishing)return json(res,{error:'An output change is already in progress. Wait for its result before publishing again.'},409);
     if(b.revision!==election.revision)return json(res,{error:'Save the latest count before publishing.'},409);
     const next=Election.publicSnapshot(election.session,b.mode||'results');
     publishing=true;
     try{
     if(b.destination==='propresenter'){
      if(next.mode==='blank')await pp.clear('election');
      else await pp.showElection({title:next.sessionTitle,results:Election.resultsText(next)});
     }else if(b.destination!=='web')throw new Error('Choose an output destination.');
     setCounting(false);setOutput(next);return json(res,{output,counting,destination:b.destination});
     }finally{publishing=false;}
    }
    if(p==='/api/events'&&req.method==='GET'){
     return startEvents(req,res,eventClients);
    }
    if(p==='/api/media/status'&&req.method==='GET')return json(res,await media.status({refresh:url.searchParams.get('refresh')==='1'}));
    if(p==='/api/media/jobs'&&req.method==='GET')return json(res,media.list());
    if(req.method==='POST'&&['/api/media/inspect','/api/media/jobs','/api/media/batch'].includes(p)){
     const b=await body(req,64*1024);
     if(b?.authorized!==true||b.authorization!=='youtube-permission-v1')throw new Error('Confirm YouTube authorisation and any required rights-holder permission for every video first.');
     if(p==='/api/media/inspect')return json(res,await media.inspect(b));
     if(p==='/api/media/batch')return json(res,await media.enqueueBatch(b),201);
     return json(res,await media.enqueue(b),201);
    }
    const cancel=p.match(/^\/api\/media\/jobs\/([a-zA-Z0-9-]+)\/cancel$/);
    if(cancel&&req.method==='POST'){await body(req);return json(res,await media.cancel(cancel[1]));}
    const download=p.match(/^\/api\/media\/jobs\/([a-zA-Z0-9-]+)\/file$/);
    if(download&&req.method==='GET'){
     const file=media.resolveFile(download[1]); const stat=fs.statSync(file);
     res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Content-Length':stat.size,'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(path.basename(file))});fs.createReadStream(file).pipe(res);return;
    }
    return json(res,{error:'Unknown API route.'},404);
   }
   if(req.method!=='GET'&&req.method!=='HEAD')return json(res,{error:'Method not allowed.'},405);
   let route=p==='/'?'/index.html':p==='/output'?'/output.html':p==='/speech-helper'?'/speech-helper.html':p;
   let decoded;try{decoded=decodeURIComponent(route);}catch{return json(res,{error:'Invalid path.'},400);}
   const file=path.resolve(publicDir,'.'+decoded);
   if(!file.startsWith(publicDir+path.sep))return json(res,{error:'Not found.'},404);
   if(!native&&(p==='/'||p==='/index.html'))res.setHeader('Set-Cookie','churchkit='+cookie+'; HttpOnly; SameSite=Strict; Path=/');
   let stat;try{stat=fs.statSync(file);}catch{return json(res,{error:'Not found.'},404);}
   if(!stat.isFile())return json(res,{error:'Not found.'},404);
   res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Content-Length':stat.size,'Cache-Control':'no-cache'});
   if(req.method==='HEAD')res.end();else fs.createReadStream(file).pipe(res);
  }catch(error){
   if(!res.headersSent)json(res,{error:error.message||'The operation failed.',possiblyApplied:!!error.possiblyApplied,...(error.draftConflict?{conflict:true,draftConflict:true,revision:designs.revision,draftRevision:draftRevision()}:{})},error.statusCode||400);else res.end();
  }finally{if(countedWrite)activeWrites--;}
 }
 const server=http.createServer(handler);server.requestTimeout=45000;server.headersTimeout=15000;
 function assertCanUpdate(){
  if(songs.running)throw new Error('Close the SongCue form before updating.');
  if(native?.active)throw new Error('Stop native audio before updating.');
  if(audio.status().active)throw new Error('Stop AudioCue broadcasting before updating.');
  if(speech.recording)throw new Error('Stop Chrome speech recording and let the last phrase save before updating.');
  if(publishing||activeWrites)throw new Error('Wait for the current save, media check or ProPresenter operation to finish before updating.');
  if(media.list().some(job=>['queued','running','processing','downloading'].includes(job.status)))throw new Error('Finish or cancel the active MediaCue downloads before updating.');
 }
 return {dataDir,mediaDir,toolsDir,server,media,pp,speech,get origin(){return origin;},
  assertCanUpdate,
  freezeForUpdate(){assertCanUpdate();updateFrozen=true;library.suspend();},
  cancelUpdate(){updateFrozen=false;library.resume();},
  async listen(port=47821){await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});serverPort=server.address().port;origin='http://127.0.0.1:'+serverPort;speech.setOrigin(origin);await songs.restore();return origin;},
  async close(){
   native?.close();library.close();await songs.shutdown();await audio.stop();await speech.close();
   // Media shutdown publishes a final change. Detach the event streams first
   // so it cannot write after end while the browser is still disconnecting.
   for(const clients of [eventClients,outputClients]){
    const streams=[...clients.keys()];clients.clear();
    for(const res of streams)if(!res.writableEnded&&!res.destroyed)res.end();
   }
   await media.shutdown();await new Promise(resolve=>server.close(resolve));
  }
 };
}
if(require.main===module){
 const app=createChurchKitServer();app.listen(Number(process.env.CHURCHKIT_PORT||47821)).then(url=>console.log('ChurchKit available at '+url)).catch(e=>{console.error(e.message);process.exitCode=1;});
 for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>app.close().then(()=>process.exit(0)));
}
module.exports={createChurchKitServer,DEFAULT_SETTINGS};
