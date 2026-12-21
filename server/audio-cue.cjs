'use strict';
const http=require('node:http'),{randomBytes}=require('node:crypto');
const {privateIP,privateNetworks}=require('./private-network.cjs');
const PORT=47822;
function createAudioCue({port=PORT,native}={}){
 let lease=null;
 let server=null,token='',address='',last=0,timer=null,clients=new Set(),frames=0,peak=0,error='';
 function networks(){
  return privateNetworks().map(({name,address})=>({name,address}));
 }
 function status(){const n=networks();return {active:!!server?.listening,url:server?.listening?'http://'+address+':'+server.address().port+'/'+token:'',listeners:clients.size,addresses:n.map(x=>x.address),networks:n,port:server?.listening?server.address().port:port,frames,peak,error,...(native?{nativeAvailable:true,nativeActive:!!lease,dropped:lease?.dropped||0}:{})};}
 async function stop(reason=''){
  clearInterval(timer);timer=null;lease?.release();lease=null;const old=server;server=null;token='';error=reason;frames=0;peak=0;
  for(const res of clients)res.end();clients.clear();
  if(old){old.closeAllConnections?.();await new Promise(resolve=>old.close(()=>resolve()));}
 }
 async function start(ip,deviceId){
  if(deviceId!==undefined&&!native)throw Error('Windows audio needs the native preview.');
  if(server)throw Error('Stop the existing broadcast first.');
  if(!networks().some(n=>n.address===ip))throw Error('Choose the private network interface (Wi-Fi or Ethernet) used by your listeners.');
  address=ip;token=randomBytes(6).toString('base64url');error='';frames=0;peak=0;
  const current=http.createServer((req,res)=>{
   res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');
   res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");
   if(req.method!=='GET'||req.headers.host!==address+':'+current.address()?.port||!privateIP(req.socket.remoteAddress||'')){res.writeHead(403);return res.end();}
   if(req.url==='/'+token){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(page);}
   if(req.url!=='/'+token+'/events'){res.writeHead(404);return res.end('This listening link is invalid or expired. Ask the operator for the current link.');}
   if(clients.size>=100){res.writeHead(503);return res.end();}
   req.socket.setNoDelay(true);res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Connection':'keep-alive','X-Accel-Buffering':'no'});res.flushHeaders();res.write(': ready\n\n');clients.add(res);res.on('close',()=>clients.delete(res));
  });
  server=current;
  try{await new Promise((resolve,reject)=>{current.once('error',reject);current.listen(port,ip,()=>{current.removeListener('error',reject);resolve();});});}
  catch(e){server=null;token='';error=e.code==='EADDRINUSE'?'AudioCue port '+port+' is already in use. Close the other application and retry.':e.message;throw Error(error);}
  current.on('error',e=>{if(server===current)void stop(e.message);});
  last=Date.now();timer=setInterval(()=>{
   if(Date.now()-last>20000){void stop('No microphone audio received. Check your input device and start again.');return;}
   for(const res of clients){if(res.writableLength>65536)res.destroy();else res.write(': ping\n\n');}
  },2000);timer.unref();
  if(deviceId!==undefined){
   try{
    lease=native.subscribe(deviceId,bytes=>{
     if(server===current)publish(bytes,bytes.toString('base64'));
    },err=>{if(server===current)void stop(err.message);});
    await lease.ready;
    if(server!==current)throw Error('Broadcast cancelled.');
   }catch(err){
    if(server===current)await stop(err.message);
    throw err;
   }
  }
  return status();
 }
 function push(data){
  if(!server?.listening)throw Error(error||'Broadcast is off.');
  if(lease)throw Error('The Windows input is already supplying audio.');
  if(typeof data!=='string'||data.length>40000||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))throw Error('Invalid audio frame.');
  const bytes=Buffer.from(data,'base64');if(!bytes.length||bytes.length%2)throw Error('Invalid PCM frame.');
  publish(bytes,data);
 }
 function publish(bytes,data){
  last=Date.now();frames++;let max=0;for(let i=0;i<bytes.length;i+=2)max=Math.max(max,Math.abs(bytes.readInt16LE(i)));peak=Math.min(100,Math.round(max/32768*100));
  for(const res of clients){if(res.writableLength>65536)res.destroy();else res.write('data: '+data+'\n\n');}
 }
 return {start,stop,status,push};
}
function listener(){
 let ctx=null,events=null,next=0,generation=0,lastFrame=0,connected=false;const sources=new Set();
 const button=document.getElementById('listen'),status=document.getElementById('status');
 function flush(){for(const source of sources){try{source.stop();}catch{}}sources.clear();next=0;}
 async function stop(){generation++;events?.close();events=null;connected=false;flush();const old=ctx;ctx=null;if(old&&old.state!=='closed')await old.close().catch(()=>{});button.textContent='Listen';status.textContent='Stopped';}
 button.onclick=async()=>{
  if(events||ctx){await stop();return;}
  const id=++generation;
  try{
   const Context=window.AudioContext||window.webkitAudioContext;
   if(!Context||!window.EventSource)throw Error('This browser does not support live audio.');
   ctx=new Context();await ctx.resume();if(id!==generation||!ctx)return;
   next=0;lastFrame=0;events=new EventSource(location.pathname+'/events');button.textContent='Stop';status.textContent='Connecting…';
   events.onopen=()=>{if(id!==generation)return;connected=true;lastFrame=0;status.textContent='Connected — waiting for live audio…';};
   events.onmessage=e=>{
    if(id!==generation||!ctx)return;
    if(ctx.state!=='running'){status.textContent='Playback paused by your browser. Tap Stop, then Listen.';return;}
    try{const raw=atob(e.data),n=raw.length/2,b=ctx.createBuffer(1,n,16000),out=b.getChannelData(0);
     for(let i=0;i<n;i++){let v=raw.charCodeAt(i*2)|(raw.charCodeAt(i*2+1)<<8);out[i]=(v<<16>>16)/32768;}
     if(next<ctx.currentTime||next>ctx.currentTime+.65){flush();next=ctx.currentTime+.12;}
     const source=ctx.createBufferSource();source.buffer=b;source.connect(ctx.destination);sources.add(source);source.onended=()=>sources.delete(source);source.start(next);next+=b.duration;lastFrame=Date.now();status.textContent='Live audio';
    }catch(err){status.textContent='Audio playback error: '+err.message;}
   };
   events.onerror=()=>{if(id!==generation)return;connected=false;flush();status.textContent='Disconnected — check the Wi-Fi and ask the operator if the broadcast is still live.';};
  }catch(e){await stop();status.textContent=e.message||'Could not play audio.';}
 };
 setInterval(()=>{if(connected&&lastFrame&&Date.now()-lastFrame>5000)status.textContent='Connected — waiting for audio from ChurchKit…';},2000);
 window.addEventListener('pagehide',()=>{void stop();});
}
const page='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AudioCue</title><style>body{font:18px system-ui;background:#10141c;color:white;max-width:32rem;margin:12vh auto;padding:24px}button{font:inherit;padding:15px 25px}p{color:#cbd5e1}</style><h1>AudioCue</h1><p id="status">Tap Listen to hear live church audio.</p><button id="listen">Listen</button><script>('+listener.toString()+')();</script></html>';
module.exports={createAudioCue,PORT};
