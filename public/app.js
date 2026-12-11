'use strict';
const $=selector=>document.querySelector(selector), $$=selector=>[...document.querySelectorAll(selector)];
let settings={},session=null,electionRevision=0,sessionLoaded=false,pendingSession=null,savingPromise=null,saveTimer=null,lastSaveError=null;
let bootstrapData=null,mediaJobs=[],mediaInfo=null,ppMessages=[],currentView='overview',verseLoaded=false,ppHasBeenTested=false,outputState={mode:'blank'},voteUI=null,publicationBusy=false;
let mediaToolsRequest=null,mediaToolsChecked=false;
function escapeHTML(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function thresholdFor(members,percentage){const[m,e='0']=String(percentage).toLowerCase().split('e');const scale=(m.split('.')[1]||'').length-Number(e)+2;const n=BigInt(members)*BigInt(m.replace('.',''))*(scale<0?10n**BigInt(-scale):1n);const d=scale>0?10n**BigInt(scale):1n;return Number((n+d-1n)/d);}
let toastTimer;
function toast(message,error=false){const t=$('#toast');t.textContent=message;t.classList.toggle('error',error);t.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.hidden=true,error?10000:5000);}
async function request(path,body,method){
 const response=await fetch(path,{method:method||(body===undefined?'GET':'POST'),headers:{'X-ChurchKit-Client':'1',...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),cache:'no-store'});
 let value;try{value=await response.json();}catch{throw new Error('ChurchKit returned an unreadable response.');}
 if(!response.ok){const e=new Error(value.error||'The operation failed.');Object.assign(e,value);e.status=response.status;throw e;}return value;
}
window.ChurchKitBridge={request,getSettings:async()=>settings,notify:toast,printHTML:async html=>{
 if(window.churchkitDesktop)return window.churchkitDesktop.printHTML(html);
 const frame=document.createElement('iframe');frame.style.display='none';document.body.append(frame);frame.srcdoc=html;await new Promise(resolve=>frame.onload=resolve);frame.contentWindow.print();setTimeout(()=>frame.remove(),60000);return true;
}};
function go(view){
 if(!['overview','scripture','election','media','presenter','settings'].includes(view))return;
 currentView=view;$$('.view').forEach(el=>el.classList.toggle('active',el.id==='view-'+view));$$('.nav-item[data-view]').forEach(el=>el.classList.toggle('active',el.dataset.view===view));
 $('#view-name').textContent={overview:'Overview',scripture:'VerseCue',election:'VoteCue',media:'MediaCue',presenter:'PresenterLink',settings:'Settings & setup'}[view];
 if(view==='scripture'&&!verseLoaded){verseLoaded=true;$('#verse-frame').src='/modules/versecue.html';}
 $('main').scrollTop=0;
 history.replaceState(null,'','#'+view);
 syncPreviews();
 if(view==='overview'||view==='election')requestAnimationFrame(scalePreviews);
 if(view==='media')checkTools().catch(()=>{});
 if(view==='settings')void window.ChurchKitUpdates?.open();
}
$$('[data-view]').forEach(button=>button.addEventListener('click',()=>go(button.dataset.view)));
$('.brand').addEventListener('click',event=>{event.preventDefault();go('overview');});
const previewFrames=$$('.output-preview iframe'),previewStates=new WeakMap();
function syncPreviews(){
 const viewport=$('main').getBoundingClientRect();
 for(const frame of previewFrames){
  const box=frame.parentElement.getBoundingClientRect();
  const active=!document.hidden&&box.width>0&&box.height>0&&box.bottom>viewport.top&&box.top<viewport.bottom;
  if(active&&outputState.mode!=='blank'&&!frame.getAttribute('src'))frame.src=frame.dataset.previewSrc;
  if(!frame.getAttribute('src'))continue;
  const previous=previewStates.get(frame),id=outputState.id||outputState.mode;
  if(previous?.active===active&&(!active||previous.id===id))continue;
  frame.contentWindow?.postMessage({type:'churchkit:preview-state',active,...(active?{output:outputState}:{})},location.origin);
  previewStates.set(frame,{active,id});
 }
}
for(const frame of previewFrames)frame.addEventListener('load',()=>{if(!frame.getAttribute('src'))return;frame.hidden=false;previewStates.delete(frame);syncPreviews();});
document.addEventListener('visibilitychange',syncPreviews);
$('main').addEventListener('scroll',syncPreviews,{passive:true});
function scalePreviews(){$$('.output-preview').forEach(el=>el.querySelector('iframe').style.transform='scale('+el.clientWidth/1920+')');syncPreviews();}
const previewObserver=new ResizeObserver(scalePreviews);$$('.output-preview').forEach(el=>previewObserver.observe(el));
function setStatus(id,message,error=false){const el=$(id);el.textContent=message;el.classList.toggle('error',error);}
async function busy(button,fn){button.disabled=true;try{return await fn();}catch(e){toast(e.message,true);throw e;}finally{button.disabled=false;if(['publish-results','publish-counting','clear-output'].includes(button.id))updatePublishControls();}}
function run(button,fn){button.addEventListener('click',()=>busy(button,fn).catch(()=>{}));}
function openOutput(){if(window.churchkitDesktop)return window.churchkitDesktop.openOutput();window.open('/output','churchkit-output','width=1280,height=720');}
run($('#open-output-nav'),openOutput);run($('#open-output-top'),openOutput);
async function openFolder(kind){if(window.churchkitDesktop)return window.churchkitDesktop.openFolder(kind);toast('Folder: '+bootstrapData.paths[{media:'mediaDir',data:'dataDir',tools:'toolsDir'}[kind]]);}
run($('#open-media-folder'),()=>openFolder('media'));$$('[data-folder]').forEach(el=>run(el,()=>openFolder(el.dataset.folder)));
function updateWorkspace(){const el=$('#workspace-name');el.replaceChildren(document.createTextNode(settings.churchName||'Church workspace'));const small=document.createElement('small');small.textContent='Saved on this computer';el.append(small);$('#church-name').value=settings.churchName||'';}
function notifyVerseSettings(){$('#verse-frame').contentWindow?.postMessage({type:'churchkit:settings-changed'},location.origin);}
function fillSettings(){const p=settings.propresenter||{};for(const [id,key]of Object.entries({'pp-host':'host','pp-port':'port','pp-reference-token':'referenceToken','pp-verse-token':'verseToken','pp-title-token':'titleToken','pp-results-token':'resultsToken'}))$('#'+id).value=p[key]??'';renderMessageOptions();updateWorkspace();}
function readSettings(){return {...settings,propresenter:{host:$('#pp-host').value.trim(),port:Number($('#pp-port').value),scriptureMessageId:$('#pp-scripture-message').value,electionMessageId:$('#pp-election-message').value,referenceToken:$('#pp-reference-token').value.trim(),verseToken:$('#pp-verse-token').value.trim(),titleToken:$('#pp-title-token').value.trim(),resultsToken:$('#pp-results-token').value.trim()}};}
async function savePresenter(){const next=readSettings();if(next.propresenter.scriptureMessageId&&next.propresenter.scriptureMessageId===next.propresenter.electionMessageId)throw new Error('Choose different Messages for scripture and elections.');settings=await request('/api/settings',next);notifyVerseSettings();setStatus('#pp-save-status','Configuration saved.');return settings;}
function messageIdentity(m){return m.id?.uuid||m.uuid||m.id?.name||m.name||String(m.id||'');}
function renderMessageOptions(){for(const [id,key]of [['pp-scripture-message','scriptureMessageId'],['pp-election-message','electionMessageId']]){const select=$('#'+id);const chosen=settings.propresenter?.[key]||'';select.innerHTML='<option value="">Choose a Message</option>';for(const m of ppMessages){const option=document.createElement('option');option.value=messageIdentity(m);option.textContent=m.id?.name||m.name||option.value;select.append(option);}if(chosen&&![...select.options].some(o=>o.value===chosen)){const option=document.createElement('option');option.value=chosen;option.textContent='Saved Message · '+chosen;select.append(option);}select.value=chosen;}}
function ppBadge(connected,text){const badge=$('#pp-badge');badge.className='badge '+(connected?'connected':'');badge.replaceChildren(document.createElement('i'),document.createTextNode(text));$('#ready-pp').textContent=text;}
async function checkPP(){ppHasBeenTested=true;try{const status=await request('/api/pp/status');ppBadge(true,'ProPresenter connected');setStatus('#pp-status','Connected to '+(status.name||'ProPresenter')+' '+(status.version||'')+' at '+status.host+':'+status.port+'.');return status;}catch(e){ppBadge(false,'ProPresenter not connected');setStatus('#pp-status',e.message,true);throw e;}}
async function loadMessages(){ppMessages=await request('/api/pp/messages');if(!Array.isArray(ppMessages))throw new Error('ProPresenter returned an invalid Message list.');renderMessageOptions();setStatus('#pp-save-status',ppMessages.length+' Messages found. Choose the two templates, then save.');}
run($('#pp-connect'),async()=>{await savePresenter();await checkPP();await loadMessages();});run($('#pp-refresh-messages'),async()=>{await savePresenter();await checkPP();await loadMessages();});
$('#presenter-form').addEventListener('submit',event=>{event.preventDefault();busy(event.submitter,async()=>{await savePresenter();toast('ProPresenter configuration saved.');}).catch(()=>{});});
$('#workspace-form').addEventListener('submit',event=>{event.preventDefault();busy(event.submitter,async()=>{settings=await request('/api/settings',{...settings,churchName:$('#church-name').value.trim()});updateWorkspace();toast('Workspace name saved.');}).catch(()=>{});});
function updatePublishControls(){for(const id of ['publish-results','publish-counting'])$('#'+id).disabled=!sessionLoaded||!!lastSaveError||publicationBusy;$('#clear-output').disabled=publicationBusy;}
function setSaveStatus(text,error=false){$('#save-status').textContent=text;$('#save-status').dataset.state=error?'error':'ok';$('#status-election').textContent=error?'Election changes not saved':text==='Saving…'?'Saving election…':'Election saved';updatePublishControls();}
function updatePrivatePreview(){if(session)$('#election-card-state').textContent=session.sessionTitle||'Open elections';}
function showSaveError(error){lastSaveError=error;setSaveStatus('Not saved',true);$('#election-error-text').textContent=(error.conflict?'This election changed in another ChurchKit window. Download your current copy before loading the saved session.':('Your changes are still visible here, but could not be saved. '+error.message));$('#election-error').hidden=false;}
function hideSaveError(){lastSaveError=null;$('#election-error').hidden=true;updatePublishControls();}
function confirmAction(title,message,label){return new Promise(resolve=>{const dialog=document.createElement('dialog');dialog.className='app-dialog';const h=document.createElement('h2');h.textContent=title;const p=document.createElement('p');p.textContent=message;const actions=document.createElement('div');actions.className='dialog-actions';const cancel=document.createElement('button');cancel.className='button';cancel.textContent='Cancel';const accept=document.createElement('button');accept.className='button primary';accept.textContent=label;actions.append(cancel,accept);dialog.append(h,p,actions);document.body.append(dialog);let done=false;const finish=value=>{if(done)return;done=true;dialog.close();dialog.remove();resolve(value);};cancel.onclick=()=>finish(false);accept.onclick=()=>finish(true);dialog.addEventListener('cancel',event=>{event.preventDefault();finish(false);});dialog.showModal();cancel.focus();});}
function downloadSession(value){const blob=new Blob([JSON.stringify(value,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=(value.sessionTitle||'ChurchKit-session').replace(/[^a-zA-Z0-9_-]/g,'-')+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);}
function queueSave(value){if(!sessionLoaded)return;session=value;pendingSession=structuredClone(value);setSaveStatus('Saving…');updatePrivatePreview();clearTimeout(saveTimer);saveTimer=setTimeout(()=>flushElection().catch(showSaveError),160);}
async function flushElection(){
 clearTimeout(saveTimer);
 if(savingPromise){await savingPromise;if(pendingSession)return flushElection();if(lastSaveError)throw lastSaveError;return;}
 if(!pendingSession){if(lastSaveError)throw lastSaveError;return;}
 savingPromise=(async()=>{
  while(pendingSession){const value=pendingSession;pendingSession=null;try{const result=await request('/api/election',{revision:electionRevision,session:value});electionRevision=result.revision;hideSaveError();}catch(e){if(!pendingSession)pendingSession=value;showSaveError(e);throw e;}}
  setSaveStatus('Saved');
 })();
 try{await savingPromise;}finally{savingPromise=null;}
}
function restoreVote(){
 if(!bootstrapData)return;sessionLoaded=false;
 try{
  if(!window.ChurchKitVoteUI)throw new Error('VoteCue could not load. Reopen the app.');
  if(!voteUI)voteUI=window.ChurchKitVoteUI.create($('#vote-workspace'),{onChange:queueSave,onError:message=>toast(message,true),onPrint:html=>window.ChurchKitBridge.printHTML(html)});
  voteUI.restore(session);sessionLoaded=true;$('#vote-workspace').setAttribute('aria-busy','false');hideSaveError();setSaveStatus('Saved');updatePrivatePreview();
 }catch(e){showSaveError(e);setSaveStatus('Could not load',true);}
}
async function commitElectionInputs(){if(voteUI?.commitPending)await voteUI.commitPending();}
run($('#export-session'),async()=>{await commitElectionInputs();await flushElection();downloadSession(session);});
run($('#backup-unsaved'),async()=>{if(!session)throw new Error('No election is loaded yet.');downloadSession(voteUI?.snapshot()||session);});
run($('#retry-election-save'),async()=>{await commitElectionInputs();await flushElection();toast('Election saved.');});
run($('#reload-election'),async()=>{if(!await confirmAction('Load the saved election?','This replaces the counts currently on this screen. Download your current copy first if you need to keep it.','Load saved election'))return;clearTimeout(saveTimer);if(savingPromise)await savingPromise.catch(()=>{});const saved=await request('/api/election');session=saved.session;electionRevision=saved.revision;pendingSession=null;lastSaveError=null;restoreVote();});
function displayOutputStatus(){const mode=outputState.mode;const label=mode==='results'?'Results shown':mode==='counting'?'Counting':'Blank';for(const selector of ['#overview-output-state','#election-output-state']){const badge=$(selector);badge.replaceChildren(document.createElement('i'),document.createTextNode(label));badge.classList.toggle('connected',mode!=='blank');}syncPreviews();}
async function publish(mode){
 if(publicationBusy)return;publicationBusy=true;updatePublishControls();
 try{
  let revision=electionRevision;
  if(mode==='blank'){revision=(await request('/api/election')).revision;}
  else{await commitElectionInputs();await flushElection();revision=electionRevision;}
  const destination=$('#output-destination').value;const response=await request('/api/election/publish',{revision,mode,destination});outputState=response.output;displayOutputStatus();const time=new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});const label=mode==='results'?'Results published':mode==='counting'?'Counting screen shown':'Screen cleared';setStatus('#publish-status',label+' at '+time+(destination==='propresenter'?' · ProPresenter acknowledged.':'.'));toast(label+'.');
 }catch(error){if(error.possiblyApplied)error.message+=' ProPresenter may already have applied this change. Check its output before trying again.';setStatus('#publish-status',error.message,true);throw error;}
 finally{publicationBusy=false;updatePublishControls();}
}
run($('#publish-results'),()=>publish('results'));run($('#publish-counting'),()=>publish('counting'));run($('#clear-output'),()=>publish('blank'));
$('#output-destination').addEventListener('change',()=>{const pp=$('#output-destination').value==='propresenter';$('#clear-output').textContent=pp?'Clear ProPresenter':'Clear screen';$('#destination-help').textContent=pp?'Uses the configured VoteCue Message. Verify the audience screen is enabled in ProPresenter.':'Use the local output window or add its URL as a Web page fill in ProPresenter.';});
run($('#copy-output'),async()=>{await navigator.clipboard.writeText(bootstrapData.outputUrl);toast('Audience output address copied.');});
run($('#export-slide'),async()=>{if(!window.churchkitDesktop)throw new Error('PNG slide export is available in the Windows desktop app.');if(outputState.mode==='blank')throw new Error('Publish a result or counting screen before exporting a slide.');const result=await window.churchkitDesktop.exportSlide();if(!result.cancelled)toast('Slide exported: '+result.file);});
async function checkTools(force=false){
 if(mediaToolsRequest)return mediaToolsRequest;
 if(!mediaToolsChecked||force)$('#media-tools-summary').textContent='Checking download tools…';
 mediaToolsRequest=(async()=>{
 try{const status=await request('/api/media/status'+(force?'?refresh=1':''));const names={ytDlp:'yt-dlp',ffmpeg:'FFmpeg',ffprobe:'FFprobe',javascript:'JavaScript runtime'};
 $('#dependency-list').innerHTML=Object.entries(status.dependencies).map(([key,dep])=>'<div class="dependency '+(dep.available?'':'missing')+'"><span>'+escapeHTML(names[key]||key)+'</span><small>'+escapeHTML(dep.available?(dep.version||'Ready'):'Not found')+'</small></div>').join('');
 $('#media-tools-summary').textContent=status.ready?'Ready to download.':'Some tools are unavailable. Open the details below.';
 $('#ready-media').textContent=status.ready?'Media tools are ready on this computer':'Some media tools are missing. Open MediaCue to check.';$('#media-card-state').textContent=status.ready?'Media engine ready':'Media tools need attention';
 if(!status.ready){const p=document.createElement('p');p.className='status-text';p.textContent='Use the complete Windows package, or place the missing executable in the tools folder and check again.';$('#dependency-list').append(p);}mediaToolsChecked=true;return status;
 }catch(e){$('#dependency-list').textContent=e.message;$('#media-tools-summary').textContent='Could not check download tools. Try Check again.';$('#media-card-state').textContent='Tools could not be checked';$('#ready-media').textContent='Open MediaCue to check download tools.';throw e;}
 })();
 try{return await mediaToolsRequest;}finally{mediaToolsRequest=null;}
}
run($('#refresh-tools'),()=>checkTools(true));
$('#media-format').addEventListener('change',()=>{$('#media-quality').disabled=$('#media-format').value==='mp3';});
run($('#inspect-media'),async()=>{mediaInfo=null;setStatus('#media-metadata','Checking the video…');try{mediaInfo=await request('/api/media/inspect',{url:$('#media-url').value.trim()});const mins=mediaInfo.duration?Math.round(mediaInfo.duration/60)+' min · ':'';setStatus('#media-metadata',mediaInfo.title+' · '+mins+(mediaInfo.channel||'YouTube'));}catch(e){setStatus('#media-metadata',e.message,true);throw e;}});
$('#media-url').addEventListener('input',()=>mediaInfo=null);
$('#download-form').addEventListener('submit',event=>{event.preventDefault();busy(event.submitter,async()=>{const job=await request('/api/media/jobs',{url:$('#media-url').value.trim(),format:$('#media-format').value,quality:$('#media-quality').value,title:mediaInfo?.title,authorized:$('#media-authorized').checked});mediaJobs=[job,...mediaJobs.filter(j=>j.id!==job.id)];renderJobs();toast('Media added to the queue.');}).catch(()=>{});});
function renderJobs(){
 const active=mediaJobs.filter(j=>['queued','running','downloading','processing'].includes(j.status)).length;$('#queue-count').hidden=active===0;$('#queue-count').textContent=active;$('#jobs-summary').textContent=mediaJobs.length?(active+' active · '+mediaJobs.length+' total'):'No downloads yet';
 if(!mediaJobs.length)return;
 $('#media-jobs').innerHTML=mediaJobs.map(j=>{const done=j.status==='completed',canCancel=['queued','running','downloading','processing'].includes(j.status);const progress=typeof j.progress==='number'?j.progress:Number(j.progress?.percent||0);return '<div class="job"><div class="job-top"><div><div class="job-title">'+escapeHTML(j.title||j.url)+'</div><div class="job-meta">'+escapeHTML(j.format.toUpperCase())+' · '+escapeHTML(j.status)+(j.format==='mp4'?' · up to '+j.quality+'p':'')+'</div></div><div class="job-actions">'+(canCancel?'<button class="text-button" data-cancel="'+escapeHTML(j.id)+'">Cancel</button>':'')+(done?'<button class="text-button" data-file="'+escapeHTML(j.id)+'">Show file ↗</button>':'')+(['failed','cancelled','interrupted'].includes(j.status)?'<button class="text-button" data-retry="'+escapeHTML(j.id)+'">Retry</button>':'')+'</div></div>'+(canCancel?'<div class="progress-track"><span style="width:'+Math.min(100,Math.max(0,progress))+'%"></span></div>':'')+(j.error?'<p class="job-error">'+escapeHTML(j.error)+'</p>':'')+'</div>';}).join('');
 $$('[data-cancel]').forEach(el=>run(el,async()=>{await request('/api/media/jobs/'+encodeURIComponent(el.dataset.cancel)+'/cancel',{});mediaJobs=await request('/api/media/jobs');renderJobs();}));
 $$('[data-file]').forEach(el=>run(el,async()=>{if(window.churchkitDesktop)await window.churchkitDesktop.showMedia(el.dataset.file);else{const a=document.createElement('a');a.href='/api/media/jobs/'+encodeURIComponent(el.dataset.file)+'/file';a.click();}}));
 $$('[data-retry]').forEach(el=>run(el,async()=>{const j=mediaJobs.find(j=>j.id===el.dataset.retry);await request('/api/media/jobs',{url:j.url,title:j.title,format:j.format,quality:j.quality,authorized:true});mediaJobs=await request('/api/media/jobs');renderJobs();}));
}
window.addEventListener('message',event=>{
 if(event.origin!==location.origin)return;const d=event.data||{};
 if(event.source===$('#verse-frame').contentWindow){
  if(d.type==='churchkit:navigate')go(d.view);
  if(d.type==='churchkit:verse-status'){$('#status-recording').textContent=d.recording?'Transcription recording':'Transcription idle';$('#verse-indicator').classList.toggle('recording',!!d.recording);$('#verse-card-state').textContent=d.recording?'Transcription in progress':d.indexReady?'Bible search ready':'Open your scripture workspace';}
  if(d.type==='churchkit:verse-output')toast('Sent '+d.reference+' to ProPresenter.');
 }
});
async function init(){
 try{performance.mark('churchkit:bootstrap-start');bootstrapData=await request('/api/bootstrap');performance.mark('churchkit:bootstrap-ready');settings=bootstrapData.settings;session=bootstrapData.election.session;electionRevision=bootstrapData.election.revision;outputState=bootstrapData.output;mediaJobs=bootstrapData.media;fillSettings();restoreVote();updatePrivatePreview();displayOutputStatus();renderJobs();window.ChurchKitUpdates?.setVersion(bootstrapData.version);
 $('#output-address').textContent=bootstrapData.outputUrl;$('#data-path').textContent=bootstrapData.paths.dataDir;$('#media-path').textContent=bootstrapData.paths.mediaDir;$('#tools-path').textContent=bootstrapData.paths.toolsDir;
 $('#today').textContent=new Date().toLocaleDateString('en-AU',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
 go(location.hash.slice(1)||'overview');
 if(settings.propresenter?.scriptureMessageId||settings.propresenter?.electionMessageId)checkPP().catch(()=>{});
 setInterval(()=>{if(ppHasBeenTested)checkPP().catch(()=>{});},15000);
 const events=new EventSource('/api/events');events.addEventListener('media',e=>{mediaJobs=JSON.parse(e.data);renderJobs();});events.addEventListener('output',e=>{outputState=JSON.parse(e.data);displayOutputStatus();});
 events.addEventListener('settings',e=>{settings=JSON.parse(e.data);notifyVerseSettings();});
 events.onerror=()=>{$('#status-election').textContent='Local connection interrupted — checking…';};events.onopen=()=>{$('#status-election').textContent=lastSaveError?'Election changes not saved':'Election auto-save ready';};
 performance.mark('churchkit:ready');
 if(sessionLoaded&&typeof window.churchkitDesktop?.reportReady==='function')Promise.resolve().then(()=>window.churchkitDesktop.reportReady()).catch(error=>toast('ChurchKit started, but update recovery could not be confirmed. '+error.message,true));
 }catch(e){toast('ChurchKit could not load: '+e.message,true);setSaveStatus('Not connected',true);}
}
init();
window.ChurchKitPrepareClose=async()=>{await commitElectionInputs();await flushElection();return true;};
let updateFence=null;
window.ChurchKitCancelUpdate=()=>{
 if(!updateFence)return;
 for(const {element,inert}of updateFence)element.inert=inert;
 updateFence=null;
};
window.ChurchKitPrepareUpdate=async()=>{
 if(updateFence)throw new Error('An update is already being prepared.');
 if(!sessionLoaded)throw new Error('Wait for the election session to finish loading before updating.');
 if(publicationBusy)throw new Error('Wait for the current audience publication to finish before updating.');
 const verseWindow=$('#verse-frame').contentWindow,verse=verseWindow?.VerseCue,state=verse?.state;
 if(verseLoaded&&(!state?.indexReady||!state?.storageReady))throw new Error('Wait for VerseCue to finish loading before updating.');
 if(state?.recording||state?.stopping||state?.mediaTools?.recorder?.active)throw new Error('Stop recording in VerseCue before installing an update.');
 if(state?.nativeOperation||state?.rebuilding||state?.correctionPending||state?.mediaTools?.picking||state?.mediaTools?.exporting)throw new Error('Finish the current VerseCue operation before installing an update.');
 updateFence=[$('.sidebar'),$('.shell')].map(element=>({element,inert:element.inert}));
 for(const {element}of updateFence)element.inert=true;
 try{
  await commitElectionInputs();await flushElection();
  if(verse){
   if(typeof verse.prepareToClose!=='function'||!state?.storageReady||!state.store?.put||!state.session)throw new Error('VerseCue could not confirm that your transcript can be saved.');
   await verse.prepareToClose();await state.finalChain;
   if(state.mediaTools?.exportError)throw new Error(state.mediaTools.exportError);
   verseWindow.clearTimeout(state.saveTimer);
   await state.store.put('sessions',structuredClone(state.session));
  }
  return true;
 }catch(error){window.ChurchKitCancelUpdate();throw error;}
};
