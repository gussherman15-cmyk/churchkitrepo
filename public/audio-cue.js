'use strict';
(()=>{
 const $=id=>document.getElementById(id),input=$('audio-input'),network=$('audio-network'),status=$('audio-status'),link=$('audio-link'),start=$('audio-start'),stop=$('audio-stop'),meter=$('audio-level');
 let stream,ctx,node,source,muted,active=false,pending=false,busy=false,ending=null;
 async function api(route,data){const r=await fetch('/api/audio/'+route,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-ChurchKit-Client':'1'},body:JSON.stringify(data)});const j=await r.json();if(!r.ok)throw Error(j.error||'AudioCue request failed.');return j;}
 function options(s){const old=network.value;network.replaceChildren(...s.networks.map(n=>new Option(n.name+' · '+n.address,n.address)));if(s.addresses.includes(old))network.value=old;}
 async function refresh(){
  const s=await api('status');if(!active&&!busy)options(s);
  if(s.active){link.value=s.url;meter.value=s.peak;status.textContent=s.frames?'Live · '+s.listeners+' listener(s) · '+(s.peak?'Audio input detected':'Input currently silent'):'Connected to network — waiting for microphone audio…';}
  else {link.value='';meter.value=0;if(active)await end(s.error||'Broadcast ended.');else if(s.error)status.textContent=s.error;else if(!s.addresses.length)status.textContent='No private Wi-Fi or Ethernet address found.';}
 }
 async function devices(){const old=input.value;const list=await navigator.mediaDevices.enumerateDevices();input.replaceChildren(new Option('Default microphone',''),...list.filter(d=>d.kind==='audioinput'&&d.deviceId&&d.deviceId!=='default').map((d,i)=>new Option(d.label||'Audio input '+(i+1),d.deviceId)));if([...input.options].some(o=>o.value===old))input.value=old;}
 async function prepare(){try{await refresh();}catch(e){status.textContent=e.message;}try{await devices();}catch(e){status.textContent='Could not list audio devices: '+e.message;}}
 async function end(message='Broadcast off'){
  if(ending)return ending;active=false;start.disabled=true;stop.disabled=true;
  ending=(async()=>{try{node?.disconnect();source?.disconnect();muted?.disconnect();stream?.getTracks().forEach(t=>t.stop());if(ctx&&ctx.state!=='closed')await ctx.close();}catch{}finally{node=source=stream=ctx=muted=null;pending=false;try{await api('stop',{});}catch{}network.disabled=input.disabled=false;start.disabled=false;link.value='';meter.value=0;status.textContent=message;}})();
  try{await ending;}finally{ending=null;}
 }
 start.onclick=async()=>{
  if(busy||active||ending)return;busy=true;start.disabled=true;
  try{
   if(!network.value)throw Error('Select your Wi-Fi or Ethernet network first.');
   network.disabled=input.disabled=true;
   stream=await navigator.mediaDevices.getUserMedia({audio:{...(input.value?{deviceId:{exact:input.value}}:{}),echoCancellation:false,noiseSuppression:false,autoGainControl:false},video:false});
   ctx=new AudioContext();await ctx.resume();if(ctx.state!=='running')throw Error('Microphone audio processing could not start.');
   source=ctx.createMediaStreamSource(stream);node=ctx.createScriptProcessor(4096,1,1);muted=ctx.createGain();muted.gain.value=0;
   const s=await api('start',{address:network.value});active=true;link.value=s.url;stop.disabled=false;status.textContent='Broadcast started — waiting for microphone audio…';let phase=0;
   node.onaudioprocess=e=>{
    if(!active||pending)return;const samples=e.inputBuffer.getChannelData(0),ratio=ctx.sampleRate/16000,bytes=[];
    for(;phase<samples.length;phase+=ratio){const v=Math.max(-1,Math.min(1,samples[Math.floor(phase)]))*32767|0;bytes.push(v&255,(v>>8)&255);}phase-=samples.length;if(!bytes.length)return;
    pending=true;api('frame',{data:btoa(String.fromCharCode(...bytes))}).catch(err=>end(err.message)).finally(()=>pending=false);
   };
   source.connect(node);node.connect(muted);muted.connect(ctx.destination);
   stream.getAudioTracks()[0].addEventListener('ended',()=>{if(active)void end('Audio input disconnected.');});void devices().catch(()=>{});
  }catch(e){await end(e.message||'Could not start audio broadcast.');}finally{busy=false;}
 };
 stop.onclick=()=>void end();
 $('audio-copy').onclick=async()=>{if(!link.value)return;try{await navigator.clipboard.writeText(link.value);}catch{link.select();document.execCommand('copy');}};
 $('audio-refresh').onclick=()=>void prepare();
 document.querySelector('[data-view="audio"]').addEventListener('click',()=>void prepare());
 if(location.hash==='#audio')void prepare();
 setInterval(()=>{if(active&&!busy&&!ending)void refresh().catch(e=>status.textContent=e.message);},2000);
 window.addEventListener('pagehide',()=>{stream?.getTracks().forEach(t=>t.stop());if(active)void fetch('/api/audio/stop',{method:'POST',headers:{'Content-Type':'application/json','X-ChurchKit-Client':'1'},body:'{}',keepalive:true});});
})();
