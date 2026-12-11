'use strict';

const {randomBytes,randomUUID,timingSafeEqual}=require('node:crypto');
const {normalizeLocale}=require('../public/speech-languages.js');
const EVENT_TYPES=new Set(['status','interim','final','gap','error','end']);
const STATES=new Set(['ready','waiting-permission','starting','listening','restarting','reconnecting','stopping','stopped','error']);
function failure(message,statusCode=400){return Object.assign(new Error(message),{statusCode});}
function text(value,max=16000){if(typeof value!=='string'||value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))throw failure('Invalid speech event text.');return value;}

function createChromeSpeechBridge({launcher=null,stopTimeout=3000,operatorTimeout=4500,heartbeatMs=2000}={}){
 const token=randomBytes(32).toString('hex'),sessions=new Map();
 let origin='',helper=null,helperReady=null,active=null,closing=false,lastError=null,closePromise=null,cleanupError=null;
 const helperURL=()=>origin+'/speech-helper#'+token;
 function lastSequence(session){return session?.sequence||0;}
 function send(res,event,value,id){
  if(res.destroyed||res.writableEnded)return;
  if(res.writableLength>2*1024*1024){res.destroy();return;}
  res.write((id===undefined?'':'id: '+id+'\n')+'event: '+event+'\ndata: '+JSON.stringify(value)+'\n\n');
 }
 function emit(session,type,details={}){
  const value={sessionId:session.id,sequence:++session.sequence,type,language:session.language,...details};
  const encoded=JSON.stringify(value);session.events.push({value,bytes:Buffer.byteLength(encoded)});session.bytes+=Buffer.byteLength(encoded);
  while(session.events.length>512||session.bytes>2*1024*1024)session.bytes-=session.events.shift().bytes;
  for(const res of session.clients)send(res,'speech',value,value.sequence);
  return value;
 }
 function command(value){if(helper)send(helper.res,'command',value);}
 function startCommand(session){return {type:'start',sessionId:session.id,language:session.language,localOnly:false};}
 function terminal(session){
  if(!session||session.ended)return;
  clearTimeout(session.stopTimer);clearTimeout(session.operatorTimer);session.ended=true;session.phase='stopped';
  emit(session,'end');if(active===session)active=null;session.resolveEnd();
  for(const res of session.clients)res.end();session.clients.clear();
 }
 function abort(session,code,message){
  if(!session||session.ended)return;
  lastError=message;stop({sessionId:session.id});
  if(session.interim){emit(session,'gap',{text:session.interim,message:'The last phrase was not confirmed by Chrome.'});session.interim='';}
  emit(session,'error',{code,message,fatal:true});
 }
 async function status(){
  const chrome=launcher?await launcher.status():{available:false,supported:false,running:false,error:'Chrome speech requires the Windows ChurchKit app.'};
  if(cleanupError&&chrome.running===false)cleanupError=null;
  return {available:chrome.available===true,connected:!!helper&&helperReady?.supported===true,recording:!!active||!!cleanupError,phase:active?.phase||(cleanupError?'error':helper?'ready':'disconnected'),error:lastError||chrome.error||null,sessionId:active?.id||null,chrome};
 }
 function prune(){for(const [id,s]of sessions){if(sessions.size<=8)break;if(s.ended)sessions.delete(id);}}
 async function start(input){
  if(closing)throw failure('ChurchKit is closing. Reopen it before starting speech.',503);
  if(active)throw failure('Stop the current Chrome recording before starting another.',409);
  if(cleanupError){await launcher.close();cleanupError=null;if(active)throw failure('A Chrome recording has already started.',409);if(closing)throw failure('ChurchKit is closing.',503);}
  const language=normalizeLocale(input?.language);
  if(!language||input?.localOnly!==false)throw failure('Choose online Chrome speech and a valid language locale, such as en-US or fr-FR.');
  if(!launcher)throw failure('Chrome speech requires Google Chrome in the Windows ChurchKit app.');
  const session={id:randomUUID(),language,sequence:0,helperSequence:0,phase:'starting',ended:false,stopping:false,clients:new Set(),events:[],bytes:0,interim:'',stopTimer:null,operatorTimer:null,resolveEnd:null,end:null};
  session.end=new Promise(resolve=>session.resolveEnd=resolve);sessions.set(session.id,session);active=session;lastError=null;prune();
  emit(session,'status',{state:'starting',message:'Opening the Chrome speech helper…'});
  try{
   await launcher.launch({url:helperURL()});
   if(session.ended)throw failure(lastError||'Chrome speech could not start.');
   if(session.stopping||closing)throw failure('Chrome speech stopped before it finished starting. Start a fresh recording when ready.',409);
   if(helperReady?.supported===false)throw failure(helperReady.message||'Update Google Chrome to version 135 or later.');
   if(helper)command(startCommand(session));
   // A lost start response must not leave a microphone running without an operator.
   session.operatorTimer=setTimeout(()=>{if(!session.clients.size)abort(session,'operator-disconnected','ChurchKit did not connect to the Chrome transcript. Start recording again.');},operatorTimeout);
   return {sessionId:session.id,phase:session.phase};
  }catch(error){abort(session,'chrome-launch',error.message);throw error;}
 }
 function getSession(id){const session=sessions.get(id);if(!session)throw failure('This Chrome speech session has ended. Start recording again.',410);return session;}
 function stop(input){
  const session=getSession(input?.sessionId);
  if(!session.ended&&!session.stopping){
   session.stopping=true;session.phase='stopping';emit(session,'status',{state:'stopping',message:'Saving the last Chrome phrase…'});command({type:'stop',sessionId:session.id});
   session.stopTimer=setTimeout(async()=>{
    if(session.interim){emit(session,'final',{text:session.interim,interimFallback:true});session.interim='';}
    emit(session,'error',{code:'stop-timeout',message:'Chrome did not confirm stopping. Its microphone helper is being closed.',fatal:true});
    try{await launcher?.close();cleanupError=null;}catch(error){cleanupError=error;lastError=error.message;emit(session,'error',{code:'helper-close-failed',message:error.message,fatal:true});}
    terminal(session);
   },stopTimeout);
  }
  return {sessionId:session.id,stopping:!session.ended,lastSequence:lastSequence(session)};
 }
 async function open(){
  if(closing)throw failure('ChurchKit is closing.',503);
  if(!launcher)throw failure('Open Chrome speech from the Windows ChurchKit app.');
  await (launcher.showSetup?launcher.showSetup({url:helperURL()}):launcher.launch({url:helperURL()}));return status();
 }
 function authorizeHelper(req){
  const supplied=Buffer.from(String(req.headers.authorization||'')),expected=Buffer.from('Bearer '+token);
  if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))throw failure('The Chrome speech helper is not connected to this ChurchKit session.',401);
  if(req.headers.origin&&req.headers.origin!==origin)throw failure('The speech helper request origin is not allowed.',403);
 }
 function ready(input){
  if(typeof input?.supported!=='boolean'||!Number.isInteger(input.version)||input.version<0||input.version>10000||!['granted','prompt','denied'].includes(input.permission))throw failure('Invalid Chrome speech capability response.');
  helperReady={supported:input.supported&&input.version>=135,version:input.version,permission:input.permission,message:input.message?text(input.message,1000):''};
  if(!helperReady.supported&&active)abort(active,'unsupported',helperReady.message||'Google Chrome 135 or later is required for speech recognition.');
  return {ok:true};
 }
 function helperEvent(input){
  const session=getSession(input?.sessionId);
  if(!Number.isSafeInteger(input.sequence)||input.sequence<1||!EVENT_TYPES.has(input.type))throw failure('Invalid Chrome speech event.');
  if(input.sequence<=session.helperSequence)return {accepted:true,duplicate:true,sequence:session.helperSequence};
  if(session.ended)return {accepted:false,ended:true,sequence:session.helperSequence};
  if(input.sequence!==session.helperSequence+1)throw failure('A Chrome speech event was missed. Stop and start recording again.',409);
  const details={};
  if(input.text!==undefined)details.text=text(input.text);
  if(input.message!==undefined)details.message=text(input.message,1500);
  if(input.code!==undefined)details.code=text(input.code,100);
  if(input.interimFallback!==undefined){if(typeof input.interimFallback!=='boolean')throw failure('Invalid speech confirmation flag.');details.interimFallback=input.interimFallback;}
  if(input.fatal!==undefined){if(typeof input.fatal!=='boolean')throw failure('Invalid speech error flag.');details.fatal=input.fatal;}
  if(input.type==='status'){
   if(!STATES.has(input.state))throw failure('Invalid Chrome speech state.');details.state=input.state==='restarting'?'reconnecting':input.state;
  }
  if(['interim','final','gap'].includes(input.type)&&details.text===undefined)throw failure('The speech event needs text.');
  session.helperSequence=input.sequence;
  if(input.type==='interim')session.interim=details.text;
  if(input.type==='final'||input.type==='gap')session.interim='';
  if(input.type==='status')session.phase=details.state;
  if(input.type==='error')lastError=details.message||'Chrome speech stopped.';
  if(input.type==='end')terminal(session);
  else{
   emit(session,input.type,details);
   if(input.type==='error'&&details.fatal){command({type:'stop',sessionId:session.id});terminal(session);}
  }
  return {accepted:true,sequence:session.helperSequence};
 }
 function connectHelper(req,res){
  if(helper&&!helper.res.destroyed&&!helper.res.writableEnded)throw failure('A Chrome speech helper is already connected. Use its existing window.',409);
  const client={res,timer:null};helper=client;
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive','X-Accel-Buffering':'no'});res.write(': Chrome speech connected\n\n');
  client.timer=setInterval(()=>{if(!res.destroyed)res.write(': heartbeat\n\n');},heartbeatMs);
  if(active)command(active.stopping?{type:'stop',sessionId:active.id}:startCommand(active));
  const close=()=>{
   clearInterval(client.timer);if(helper!==client)return;helper=null;helperReady=null;
   // A disconnected helper retires its session. A reconnect may acknowledge
   // stopping, but must never replay a start for that now-retired microphone.
   if(active&&!closing)abort(active,'helper-disconnected','The Chrome speech helper disconnected. Open it and start recording again.');
  };
  req.on('close',close);res.on('close',close);res.on('error',close);
 }
 function connectOperator(req,res,url){
  const session=getSession(url.searchParams.get('sessionId'));
  const raw=req.headers['last-event-id']||url.searchParams.get('after')||'0',after=Number(raw);
  if(!Number.isSafeInteger(after)||after<0||after>session.sequence)throw failure('Invalid speech event position.');
  if(session.events.length&&after<session.events[0].value.sequence-1){abort(session,'transcript-gap','The transcript connection lost too much history. Start recording again.');throw failure('The Chrome transcript connection was interrupted. Start recording again.',409);}
  clearTimeout(session.operatorTimer);session.operatorTimer=null;
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive','X-Accel-Buffering':'no'});res.write(': Transcript connected\n\n');
  for(const {value}of session.events)if(value.sequence>after)send(res,'speech',value,value.sequence);
  if(session.ended){res.end();return;}
  session.clients.add(res);const heartbeat=setInterval(()=>{if(!res.destroyed)res.write(': heartbeat\n\n');},heartbeatMs);
  const close=()=>{
   clearInterval(heartbeat);session.clients.delete(res);
   if(!session.clients.size&&!session.ended&&!closing){clearTimeout(session.operatorTimer);session.operatorTimer=setTimeout(()=>{if(!session.clients.size)abort(session,'operator-disconnected','ChurchKit disconnected from the Chrome transcript. Start recording again.');},operatorTimeout);}
  };
  req.on('close',close);res.on('close',close);res.on('error',close);
 }
 function close(){
  if(closePromise)return closePromise;
  closing=true;
  closePromise=(async()=>{
  const session=active;if(session&&!session.ended){stop({sessionId:session.id});await session.end;}
  command({type:'shutdown'});if(helper){clearInterval(helper.timer);helper.res.end();helper=null;}
  for(const s of sessions.values()){clearTimeout(s.operatorTimer);clearTimeout(s.stopTimer);for(const res of s.clients)res.end();s.clients.clear();}
  await launcher?.close();cleanupError=null;
  })().catch(error=>{closePromise=null;throw error;});return closePromise;
 }
 return {setOrigin(value){origin=value;},status,start,stop,open,ready,helperEvent,authorizeHelper,connectHelper,connectOperator,close,
  get recording(){return !!active||!!cleanupError;},get helperUrl(){return helperURL();}};
}

module.exports={createChromeSpeechBridge};
