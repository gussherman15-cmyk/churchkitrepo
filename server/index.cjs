'use strict';
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {randomBytes}=require('node:crypto');
const {writeJSON,readJSON}=require('./storage.cjs');
const Election=require('./election.cjs');
const {createProPresenterLink}=require('./propresenter.cjs');
const {createMediaManager}=require('./media.cjs');
const APP_VERSION=require('../package.json').version;
const DEFAULT_SETTINGS={churchName:'',propresenter:{host:'127.0.0.1',port:1025,scriptureMessageId:'',electionMessageId:'',referenceToken:'Reference',verseToken:'Verse',titleToken:'Title',resultsToken:'Results'}};
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.json':'application/json','.mp4':'video/mp4','.mp3':'audio/mpeg'};
function createChurchKitServer(options={}){
 const dataDir=path.resolve(options.dataDir||process.env.CHURCHKIT_DATA_DIR||path.join(process.env.APPDATA||path.join(os.homedir(),'.config'),'ChurchKit'));
 const mediaDir=path.resolve(options.mediaDir||path.join(dataDir,'Media'));
 const toolsDir=path.resolve(options.toolsDir||path.join(__dirname,'..','tools'));
 const publicDir=path.join(__dirname,'..','public');
 fs.mkdirSync(dataDir,{recursive:true});fs.mkdirSync(mediaDir,{recursive:true});
 const settingsFile=path.join(dataDir,'settings.json'),electionFile=path.join(dataDir,'election.json');
 const savedSettings=readJSON(settingsFile,DEFAULT_SETTINGS);
 let settings={...DEFAULT_SETTINGS,...savedSettings,propresenter:{...DEFAULT_SETTINGS.propresenter,...savedSettings.propresenter}};
 const saved=readJSON(electionFile,{revision:0,session:Election.emptySession()});
 let election={revision:saved.revision||0,session:Election.validateSession(saved.session)};
 // Restarts never re-publish an election or replay a ProPresenter trigger.
 let output=Election.publicSnapshot(election.session,'blank');
 let origin='',serverPort=0,publishing=false,updateFrozen=false,activeWrites=0;
 const cookie=randomBytes(32).toString('hex');
 const eventClients=new Set();
 function emit(type,data){for(const res of eventClients) res.write('event: '+type+'\ndata: '+JSON.stringify(data)+'\n\n');}
 const pp=options.pp||createProPresenterLink({getConfig:()=>settings.propresenter});
 const media=options.media||createMediaManager({dataDir,mediaDir,toolsDir,onChange:jobs=>emit('media',jobs)});
 function json(res,value,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));}
 async function body(req){
  if(!(req.headers['content-type']||'').startsWith('application/json')) throw Object.assign(new Error('Use JSON for this request.'),{statusCode:415});
  const chunks=[];let bytes=0;
  for await(const chunk of req){bytes+=chunk.length;if(bytes>16*1024*1024)throw Object.assign(new Error('Request too large.'),{statusCode:413});chunks.push(chunk);}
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
   const isOutput=p==='/output'||p==='/output.html'||p==='/api/output';
   securityHeaders(res,isOutput);
   if(p==='/api/output'&&req.method==='GET')return json(res,output);
   if(p.startsWith('/api/')){
    authorize(req);
    if(!['GET','HEAD'].includes(req.method)){
     if(updateFrozen)return json(res,{error:'ChurchKit is saving and restarting for an update. Try again after it opens.'},503);
     activeWrites++;countedWrite=true;
    }
    if(p==='/api/bootstrap'&&req.method==='GET')return json(res,{version:APP_VERSION,settings,election,output,media:media.list(),paths:{dataDir,mediaDir,toolsDir},outputUrl:origin+'/output'});
    if(p==='/api/settings'&&req.method==='GET')return json(res,settings);
    if((p==='/api/settings'||p==='/api/pp/config')&&req.method==='POST'){
     const b=await body(req);const prop=b.propresenter||b;
     const old=settings;const next={...settings,churchName:typeof b.churchName==='string'?b.churchName.slice(0,200):settings.churchName,propresenter:{}};
     for(const [key,def] of Object.entries(DEFAULT_SETTINGS.propresenter))next.propresenter[key]=key==='port'?Number(prop[key]??settings.propresenter[key]):String(prop[key]??settings.propresenter[key]??def).slice(0,300);
     // Validate locally without requiring ProPresenter to be online.
     if(!Number.isInteger(next.propresenter.port)||next.propresenter.port<1||next.propresenter.port>65535)throw new Error('Enter a port between 1 and 65535.');
     if(!next.propresenter.host||/[\s/:?#@\\]/.test(next.propresenter.host))throw new Error('Enter a computer address, such as 127.0.0.1 or 192.168.1.20.');
     settings=next;try{writeJSON(settingsFile,settings);}catch(e){settings=old;throw e;}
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
     writeJSON(electionFile,next);election=next;emit('election',election);return json(res,election);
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
     output=next;emit('output',output);return json(res,{output,destination:b.destination});
     }finally{publishing=false;}
    }
    if(p==='/api/events'&&req.method==='GET'){
     res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive'});res.write(': ChurchKit connected\n\n');eventClients.add(res);
     const timer=setInterval(()=>res.write(': ping\n\n'),20000);req.on('close',()=>{eventClients.delete(res);clearInterval(timer);});return;
    }
    if(p==='/api/media/status'&&req.method==='GET')return json(res,await media.status({refresh:url.searchParams.get('refresh')==='1'}));
    if(p==='/api/media/jobs'&&req.method==='GET')return json(res,media.list());
    if(p==='/api/media/inspect'&&req.method==='POST')return json(res,await media.inspect(await body(req)));
    if(p==='/api/media/jobs'&&req.method==='POST'){
     const b=await body(req);if(b.authorized!==true)throw new Error('Confirm permission to download this media.');return json(res,await media.enqueue(b),201);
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
   let route=p==='/'?'/index.html':p==='/output'?'/output.html':p;
   let decoded;try{decoded=decodeURIComponent(route);}catch{return json(res,{error:'Invalid path.'},400);}
   const file=path.resolve(publicDir,'.'+decoded);
   if(!file.startsWith(publicDir+path.sep))return json(res,{error:'Not found.'},404);
   if(p==='/'||p==='/index.html')res.setHeader('Set-Cookie','churchkit='+cookie+'; HttpOnly; SameSite=Strict; Path=/');
   let stat;try{stat=fs.statSync(file);}catch{return json(res,{error:'Not found.'},404);}
   if(!stat.isFile())return json(res,{error:'Not found.'},404);
   res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Content-Length':stat.size,'Cache-Control':'no-cache'});
   if(req.method==='HEAD')res.end();else fs.createReadStream(file).pipe(res);
  }catch(error){
   if(!res.headersSent)json(res,{error:error.message||'The operation failed.',possiblyApplied:!!error.possiblyApplied},error.statusCode||400);else res.end();
  }finally{if(countedWrite)activeWrites--;}
 }
 const server=http.createServer(handler);server.requestTimeout=45000;server.headersTimeout=15000;
 function assertCanUpdate(){
  if(publishing||activeWrites)throw new Error('Wait for the current save, media check or ProPresenter operation to finish before updating.');
  if(media.list().some(job=>['queued','running','processing','downloading'].includes(job.status)))throw new Error('Finish or cancel the active MediaCue downloads before updating.');
 }
 return {dataDir,mediaDir,toolsDir,server,media,pp,get origin(){return origin;},
  assertCanUpdate,
  freezeForUpdate(){assertCanUpdate();updateFrozen=true;},
  cancelUpdate(){updateFrozen=false;},
  async listen(port=47821){await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});serverPort=server.address().port;origin='http://127.0.0.1:'+serverPort;return origin;},
  async close(){for(const res of eventClients)res.end();await media.shutdown();await new Promise(resolve=>server.close(resolve));}
 };
}
if(require.main===module){
 const app=createChurchKitServer();app.listen(Number(process.env.CHURCHKIT_PORT||47821)).then(url=>console.log('ChurchKit available at '+url)).catch(e=>{console.error(e.message);process.exitCode=1;});
 for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>app.close().then(()=>process.exit(0)));
}
module.exports={createChurchKitServer,DEFAULT_SETTINGS};
