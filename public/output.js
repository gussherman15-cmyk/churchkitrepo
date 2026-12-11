'use strict';
let lastId=null,resolveReady,latest=null,pageStarted=Date.now(),paintedPage=-1;
const pageSize=12;
window.ChurchKitOutputReady=new Promise(resolve=>resolveReady=resolve);
const query=new URLSearchParams(location.search),exporting=query.has('export'),preview=query.has('preview')&&window.parent!==window;if(exporting)document.documentElement.classList.add('export');
let previewActive=false,previewTimer=null;
const $=id=>document.getElementById(id);
function paint(s,page=0){
 $('output').dataset.mode=s.mode;$('results').hidden=s.mode!=='results';$('counting').hidden=s.mode!=='counting';$('church').textContent=s.churchName||'';$('logo').hidden=!s.logoDataUrl;if(s.logoDataUrl)$('logo').src=s.logoDataUrl;
 if(s.mode==='blank'){$('bars').replaceChildren();$('title').textContent='';$('footer').textContent='';return;}
 if(s.mode==='counting'){$('counting-title').textContent=s.sessionTitle||'Counting in progress';$('footer').textContent='';$('bars').replaceChildren();return;}
 $('title').textContent=s.sessionTitle;$('category').textContent=s.sessionType==='motion'?'MOTION RESULTS':'ELECTION RESULTS';
 const visible=s.candidates.slice(page*pageSize,(page+1)*pageSize),pages=Math.ceil(s.candidates.length/pageSize);
 $('results').classList.toggle('compact',visible.length>8);
 const bars=$('bars');bars.replaceChildren();bars.classList.toggle('split',visible.length>5);const max=Math.max(1,...s.candidates.map(c=>c.votes));
 for(const c of visible){const row=document.createElement('div');row.className='bar-row'+(s.sessionType==='election'&&c.votes>=s.threshold?' reached':'');const labels=document.createElement('div');labels.className='labels';const name=document.createElement('span');name.className='name';name.textContent=c.name;const count=document.createElement('strong');count.textContent=c.votes;const pct=document.createElement('small');pct.textContent=(c.votes/s.membersPresent*100).toFixed(1)+'%';count.append(pct);labels.append(name,count);row.append(labels);if(c.role){const role=document.createElement('div');role.className='role';role.textContent=c.role;row.append(role);}const track=document.createElement('div');track.className='track';const fill=document.createElement('div');fill.className='fill';fill.style.width=exporting?c.votes/max*100+'%':'0%';track.append(fill);row.append(track);bars.append(row);if(!exporting)requestAnimationFrame(()=>requestAnimationFrame(()=>fill.style.width=c.votes/max*100+'%'));}
 $('threshold').className='threshold';$('threshold').textContent=s.sessionType==='election'?s.thresholdPct+'% of '+s.membersPresent+' members present · '+s.threshold+' votes required to meet the threshold':s.membersPresent+' members present · percentages use members present';
 $('footer').textContent=(s.sessionType==='election'?'Whole no-vote papers: '+s.wholePapers+' · Results as published by the operator':'Results as published by the operator')+(pages>1?' · Page '+(page+1)+' of '+pages:'');
}
async function rendered(){await document.fonts.ready;if($('logo').src&&!$('logo').hidden)await $('logo').decode().catch(()=>{});await new Promise(requestAnimationFrame);return true;}
window.ChurchKitRenderExport=async(s,page=0)=>{paint(s,page);return rendered();};
function acceptSnapshot(s){latest=s;if(lastId!==s.id){lastId=s.id;pageStarted=Date.now();paintedPage=-1;}}
function paintCurrent(){if(!latest)return;const pages=Math.max(1,Math.ceil((latest.candidates?.length||0)/pageSize));const page=exporting?0:Math.floor((Date.now()-pageStarted)/10000)%pages;if(paintedPage!==page){paint(latest,page);paintedPage=page;}}
async function refresh(){try{const response=await fetch('/api/output',{cache:'no-store'});if(!response.ok)throw new Error('Output unavailable');acceptSnapshot(await response.json());paintCurrent();await rendered();resolveReady(true);}catch{ /* Keep last deliberately published frame during a transient connection loss. */ }finally{if(!exporting)setTimeout(refresh,500);}}
function updatePreview(){
 clearTimeout(previewTimer);previewTimer=null;
 if(!previewActive||document.hidden||!latest)return;
 paintCurrent();rendered().then(()=>resolveReady(true));
 if((latest.candidates?.length||0)>pageSize)previewTimer=setTimeout(updatePreview,1000);
}
if(preview){
 window.addEventListener('message',event=>{
  if(event.source!==window.parent||event.origin!==location.origin||event.data?.type!=='churchkit:preview-state')return;
  const {active,output}=event.data;previewActive=active===true;
  if(output&&['blank','counting','results'].includes(output.mode))acceptSnapshot(output);
  updatePreview();
 });
 document.addEventListener('visibilitychange',updatePreview);
}else refresh();
