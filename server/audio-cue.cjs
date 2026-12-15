'use strict';
const http=require('node:http'),os=require('node:os'),{randomBytes}=require('node:crypto');
const privateIP=ip=>/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
function createAudioCue(){
 let server=null,token='',address='',last=0,timer=null,clients=new Set();
 const interfaces=()=>Object.values(os.networkInterfaces()).flat().filter(x=>x&&!x.internal&&(x.family==='IPv4'||x.family===4)&&privateIP(x.address)).map(x=>x.address);
 const status=()=>({active:!!server,url:server&&server.address()?'http://'+address+':'+server.address().port+'/'+token:'',listeners:clients.size,addresses:interfaces()});
 async function stop(){clearInterval(timer);const old=server;server=null;token='';for(const res of clients)res.end();clients.clear();if(old){old.closeAllConnections?.();await new Promise(resolve=>old.close(resolve));}}
 async function start(ip){if(server)throw Error('Stop the existing broadcast first.');if(!interfaces().includes(ip))throw Error('Choose a private network interface.');address=ip;token=randomBytes(16).toString('hex');
 const current=http.createServer((req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");
  if(req.method!=='GET'||req.headers.host!==address+':'+current.address()?.port||!privateIP(req.socket.remoteAddress||'')){res.writeHead(403);return res.end();}
  if(req.url==='/'+token){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(page);}
  if(req.url!=='/'+token+'/events'){res.writeHead(404);return res.end();}
  if(clients.size>=100){res.writeHead(503);return res.end();}
  res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});res.write(': ready\n\n');clients.add(res);res.on('close',()=>clients.delete(res));
 });
 server=current;try{await new Promise((resolve,reject)=>{current.once('error',reject);current.listen(0,ip,resolve);});}catch(e){server=null;throw e;}
 last=Date.now();timer=setInterval(()=>{if(Date.now()-last>10000)void stop();else for(const res of clients)res.write(': ping\n\n');},2000);timer.unref();return status();
 }
 function push(data){if(!server)throw Error('Broadcast is off.');if(typeof data!=='string'||data.length>40000||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))throw Error('Invalid audio frame.');const bytes=Buffer.from(data,'base64');if(!bytes.length||bytes.length%2)throw Error('Invalid PCM frame.');last=Date.now();for(const res of clients){if(res.writableLength>65536)res.destroy();else res.write('data: '+data+'\n\n');}}
 return {start,stop,status,push};
}
const page='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AudioCue</title><style>body{font:18px system-ui;background:#10141c;color:white;max-width:32rem;margin:12vh auto;padding:24px}button{font:inherit;padding:15px 25px}p{color:#cbd5e1}</style><h1>AudioCue</h1><p id="status">Tap Listen to hear live church audio.</p><button id="listen">Listen</button><script>'+function(){
 let ctx,events,next=0;const button=document.getElementById('listen'),status=document.getElementById('status');
 button.onclick=async()=>{if(events){events.close();events=null;await ctx.close();button.textContent='Listen';status.textContent='Stopped';return;}
 try{ctx=new (window.AudioContext||window.webkitAudioContext)();await ctx.resume();next=0;events=new EventSource(location.pathname+'/events');button.textContent='Stop';status.textContent='Connecting…';
 events.onmessage=e=>{const raw=atob(e.data),n=raw.length/2,b=ctx.createBuffer(1,n,16000),out=b.getChannelData(0);for(let i=0;i<n;i++){let v=raw.charCodeAt(i*2)|(raw.charCodeAt(i*2+1)<<8);out[i]=(v<<16>>16)/32768;}if(next<ctx.currentTime||next>ctx.currentTime+.65)next=ctx.currentTime+.12;const source=ctx.createBufferSource();source.buffer=b;source.connect(ctx.destination);source.start(next);next+=b.duration;status.textContent='Live audio';};
 events.onerror=()=>{status.textContent='Disconnected — waiting for stream';next=0;};}catch(e){status.textContent=e.message;}};
}.toString().replace(/^function\s*\(\)\s*\{/,'').replace(/\}$/,'')+'</script></html>';
module.exports={createAudioCue};
