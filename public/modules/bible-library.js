/* User-installed Bible translations. All imported text stays in local IndexedDB. */
(function(root,factory){
 'use strict';
 const api=factory(typeof module==='object'&&module.exports?require('./bible-import.js'):root.BibleImport);
 if(typeof module==='object'&&module.exports)module.exports=api;
 else{root.BibleLibrary=api.BibleLibrary;root.BibleLibraryTools=api;}
})(typeof globalThis==='object'?globalThis:this,function(BibleImport){
 'use strict';
 const BUILTINS=Object.freeze([Object.freeze({id:'builtin-en-kjv',language:'en',name:'King James Version',abbreviation:'KJV',builtin:true})]);
 const own=(value,key)=>Object.prototype.hasOwnProperty.call(value||{},key);
 const text=(value,max)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max):'';
 function installedMetadata(row){
  if(!row||typeof row!=='object'||Array.isArray(row))return null;
  const id=text(row.id,160),language=BibleImport.language(row.language),name=text(row.name,160),abbreviation=text(row.abbreviation,24);
  if(!id||id!==row.id||id.startsWith('builtin-')||!language||!name||!abbreviation)return null;
  let aliases;try{aliases=BibleImport.aliases(row);}catch{return null;}
  const meta={id,language,name,abbreviation,builtin:false,...aliases};
  for(const field of ['copyright','attribution','source','sourceUrl','publisher'])if(row[field])meta[field]=text(row[field],2000);
  if(Number.isInteger(row.verseCount)&&row.verseCount>0&&row.verseCount<=50000)meta.verseCount=row.verseCount;
  if(typeof row.installedAt==='string')meta.installedAt=text(row.installedAt,60);
  meta.partial=!!row.partial;return meta;
 }
 function restoreInventory(saved,records=[],builtins=BUILTINS){
  const installed=builtins.map(row=>({...row})),seen=new Set(installed.map(row=>row.id));
  const stored=new Map(records.filter(row=>row&&typeof row.id==='string'&&row.metadata&&Array.isArray(row.verses)).map(row=>[row.id,row]));
  const candidates=[...(Array.isArray(saved?.installed)?saved.installed:[]),...Array.from(stored.values(),row=>({...row.metadata,id:row.id}))];
  for(const row of candidates){
   const record=stored.get(row?.id),meta=installedMetadata(record?{...row,...record.metadata,id:record.id}:row);
   if(meta&&!seen.has(meta.id)){installed.push(meta);seen.add(meta.id);}
  }
  const active={};
  for(const meta of builtins)if(!own(saved?.active,meta.language))active[meta.language]=meta.id;
  for(const [rawLanguage,id]of Object.entries(saved?.active||{})){
   const language=BibleImport.language(rawLanguage);if(!language)continue;
   // Retired bundled translations never seed an import or replace a user's choice.
   active[language]=installed.some(row=>row.id===id&&row.language===language)?id:null;
  }
  return {installed,active};
 }
 class BibleLibrary{
  constructor({store,books=[],onActivate=async()=>{},canActivate=()=>true,onMessage=()=>{},download=()=>{},document:doc=globalThis.document}){
   this.store=store;this.books=books;this.onActivate=onActivate;this.canActivate=canActivate;this.onMessage=onMessage;this.downloadFile=download;this.document=doc;
   Object.assign(this,restoreInventory(null));this.warning='';this.editing=false;this.installing=false;this.removingId=null;this.pendingImport=null;
   this.catalog=[];this.catalogToken=0;this.downloadProvider=null;this.downloaderLoader=null;this.downloadController=null;this.downloadPromise=null;
  }
  $(selector){return this.document?.querySelector(selector);}
  async init(){
   if(this.store){const [settings,records]=await Promise.all([this.store.get('settings','bible-library'),this.store.all('translations')]);Object.assign(this,restoreInventory(settings?.value,records));}
   this.bind();this.render();return this;
  }
  bind(){
   this.bindDownloads();
   const file=this.$('#bible-import-files');
   if(file)file.onchange=()=>{const files=Array.from(file.files||[]);file.value='';void this.readFiles(files);};
   const choose=this.$('#bible-import-button');if(choose)choose.onclick=()=>file?.click();
   const install=this.$('#bible-install-import');if(install)install.onclick=()=>this.installImport();
   const cancel=this.$('#bible-discard-import');if(cancel)cancel.onclick=()=>this.clearImport();
   const language=this.$('#bible-import-language');
   if(language){
    const choices=new Map([['en','English'],['ro','Romanian']]);
    for(const row of globalThis.ChurchKitSpeechLanguages?.locales||[])choices.set(row.language,BibleImport.languageName(row.language));
    language.replaceChildren();
    const add=(value,label)=>{const option=this.document.createElement('option');option.value=value;option.textContent=label;language.append(option);};
    add('','Use language from file');for(const [code,label]of [...choices].sort((a,b)=>a[1].localeCompare(b[1])))add(code,label+' ('+code+')');add('custom','Add another language…');
    language.onchange=()=>{const field=this.$('#bible-import-custom-language');if(field){field.hidden=language.value!=='custom';if(!field.hidden)field.focus();}this.clearImport();};
   }
   for(const selector of ['#bible-import-name','#bible-import-abbr','#bible-import-custom-language']){const field=this.$(selector);if(field)field.oninput=()=>this.clearImport();}
   const example=this.$('#bible-import-example');if(example)example.onclick=()=>this.downloadFile('ChurchKit-Bible-template.json',JSON.stringify({format:'versecue-bible',version:1,metadata:{name:'My authorised translation',abbreviation:'MYB',language:'en',bookNames:{'43':'John'},bookAliases:{'43':['John','Jn']},copyright:'Add the source attribution and permission notice here.'},verses:[{book:43,chapter:3,verse:16,text:'Replace this placeholder with verse text you are authorised to use.'}]},null,2));
  }
  metadata(id){return this.installed.find(row=>row.id===id);}
  languages(){return [...new Set(this.installed.map(row=>row.language))];}
  activeLanguages(){return this.languages().filter(language=>this.metadata(this.active[language]));}
  summary(language='all'){const names=(language==='all'?this.activeLanguages():[language]).map(code=>this.metadata(this.active[code])?.name).filter(Boolean);return names.join(' · ')||'No Bible selected. Install or select a translation to search and match verses.';}
  value(){return {schema:2,installed:this.installed.filter(row=>!row.builtin),active:{...this.active}};}
  async persist(){if(!this.store)throw new Error('Local storage is unavailable. Reopen ChurchKit before installing a Bible.');await this.store.put('settings',{id:'bible-library',value:this.value()});}
  async loadActive({repairMissing=false}={}){
   const result=[];this.warning='';
   for(const language of this.activeLanguages()){
    const meta=this.metadata(this.active[language]);if(meta.builtin){result.push({metadata:meta,builtin:true});continue;}
    try{
     const value=await this.store.get('translations',meta.id);if(!value||value.metadata?.language!==language)throw new Error('Missing or invalid text');
     const checked=BibleImport.validate(value,{books:this.books});result.push({id:meta.id,metadata:{...checked.metadata,...meta},verses:checked.verses});
    }catch(error){
     if(!repairMissing)throw new Error(meta.name+' could not be loaded. Select another Bible or import it again.');
     this.active[language]=null;this.warning+=(this.warning?' ':'')+meta.name+' could not be loaded and was deselected. Your saved verses and transcripts were kept.';
    }
   }
   if(this.warning){await this.persist().catch(()=>{});this.render();this.status(this.warning,true);}
   return result;
  }
  renderControls(){
   const busy=this.editing||this.installing||!!this.removingId||!!this.downloadController;
   for(const select of this.document?.querySelectorAll('[data-bible-language]')||[])select.disabled=busy||!this.canActivate();
   const note=this.$('#bible-active-note');if(note)note.textContent=!this.canActivate()?'Stop recording before changing the active translation.':this.activeLanguages().length?'Selected translations are available for search and matching. Local book names require imported bookNames or bookAliases; spoken-number and navigation commands support English and Romanian.':'No Bible is selected. Speech transcription still works. Install or select a Bible to search and match verses.';
   for(const id of ['bible-import-button','bible-install-import']){const button=this.$('#'+id);if(button)button.disabled=busy;}
   const browse=this.$('#bible-browse');if(browse)browse.disabled=!!this.downloadController;
   for(const button of this.document?.querySelectorAll('[data-catalog-download]')||[])button.disabled=busy||!this.$('#bible-download-permission')?.checked||button.dataset.installed==='true';
   for(const button of this.document?.querySelectorAll('[data-remove-bible]')||[]){const meta=this.metadata(button.dataset.removeBible);button.disabled=busy||!!(meta&&this.active[meta.language]===meta.id&&!this.canActivate());button.textContent=button.dataset.removeBible===this.removingId?'Removing…':'Remove';}
  }
  render(){
   const choices=this.$('#bible-active-list');if(choices){
    choices.replaceChildren();
    for(const language of this.languages()){
     const label=this.document.createElement('label');label.textContent=BibleImport.languageName(language);
     const select=this.document.createElement('select');select.dataset.bibleLanguage=language;select.setAttribute('aria-label',BibleImport.languageName(language)+' Bible translation');
     const none=this.document.createElement('option');none.value='';none.textContent='No Bible selected';select.append(none);
     for(const meta of this.installed.filter(row=>row.language===language)){const option=this.document.createElement('option');option.value=meta.id;option.textContent=meta.name+' ('+meta.abbreviation+')';select.append(option);}
     select.value=this.active[language]||'';select.onchange=()=>this.activate(language,select.value||null).catch(error=>this.error(error));label.append(select);choices.append(label);
    }
   }
   const list=this.$('#bible-installed');if(list){
    list.replaceChildren();
    for(const meta of this.installed){
     const row=this.document.createElement('article');row.className='bible-installed-row';
     const info=this.document.createElement('div'),title=this.document.createElement('h4'),details=this.document.createElement('p');title.textContent=meta.name;
     details.textContent=meta.abbreviation+' · '+BibleImport.languageName(meta.language)+(meta.verseCount?' · '+meta.verseCount.toLocaleString()+' verses':'')+(meta.builtin?' · Included':'')+(meta.partial?' · Partial Bible':'');info.append(title,details);
     for(const value of [meta.copyright,meta.attribution])if(value){const credits=this.document.createElement('p');credits.className='bible-copyright';credits.textContent=value;info.append(credits);}
     row.append(info);
     if(!meta.builtin){
      const exportButton=this.document.createElement('button');exportButton.type='button';exportButton.className='text-button';exportButton.textContent='Export';exportButton.onclick=()=>this.export(meta).catch(error=>this.error(error));row.append(exportButton);
      const remove=this.document.createElement('button');remove.type='button';remove.className='text-button bible-remove';remove.dataset.removeBible=meta.id;remove.textContent='Remove';remove.setAttribute('aria-label','Remove '+meta.name);remove.onclick=()=>this.remove(meta).catch(error=>this.error(error));row.append(remove);
     }
     list.append(row);
    }
    if(!this.installed.length){const empty=this.document.createElement('p');empty.className='results-note';empty.textContent='No Bibles installed. Choose your Bible files below to add a translation.';list.append(empty);}
   }
   const search=this.$('#search-language');if(search){const previous=search.value;search.replaceChildren();for(const [value,label]of [['all','All installed languages'],...this.activeLanguages().map(code=>[code,BibleImport.languageName(code)])]){const option=this.document.createElement('option');option.value=value;option.textContent=label;search.append(option);}search.value=[...search.options].some(option=>option.value===previous)?previous:'all';}
   const summary=this.$('#settings-bible-summary');if(summary)summary.textContent=this.summary();this.renderCatalog();this.renderControls();
  }
  status(message,error=false){const node=this.$('#bible-status');if(node){node.textContent=message;node.hidden=!message;node.classList.toggle('error',error);}}
  error(error){this.status(error?.message||String(error),true);this.render();}
  async activate(language,id){
   language=BibleImport.language(language);if(!language)throw new Error('Choose a valid Bible language.');
   if((this.active[language]||null)===(id||null))return;
   if(this.editing||!this.canActivate()){this.render();throw new Error('Stop recording before changing translations.');}
   if(id&&!this.installed.some(meta=>meta.id===id&&meta.language===language))throw new Error('Choose an installed translation.');
   const before={...this.active};this.editing=true;this.active[language]=id||null;this.renderControls();
   try{await this.persist();await this.onActivate(await this.loadActive());this.status(id?'Using '+this.metadata(id).name+'.':'Bible matching disabled for '+BibleImport.languageName(language)+'.');}
   catch(error){this.active=before;await this.persist().catch(()=>{});throw error;}
   finally{this.editing=false;this.render();}
  }
  async install(translation){
   if(!this.store)throw new Error('Local storage is unavailable. The translation was not installed.');
   const normalized=BibleImport.validate(translation,{books:this.books});
   const downloadedId=/^ao-[A-Za-z0-9_-]{1,64}$/.test(translation?.metadata?.id)&&translation.metadata.source==='AO Lab Free Use Bible API'?translation.metadata.id:null;
   const metadata={...normalized.metadata,id:downloadedId||'import-'+globalThis.crypto.randomUUID(),verseCount:normalized.verses.length,installedAt:new Date().toISOString(),partial:normalized.stats.partial};
   if(this.installed.some(row=>row.id===metadata.id))throw new Error(metadata.name+' is already installed.');
   const value={id:metadata.id,metadata,verses:normalized.verses};await this.store.put('translations',value);this.installed.push(metadata);
   try{await this.persist();}catch(error){this.installed=this.installed.filter(row=>row.id!==metadata.id);await this.store.delete('translations',metadata.id).catch(()=>{});throw error;}
   this.render();
   if(this.canActivate()){try{await this.activate(metadata.language,metadata.id);}catch(error){this.status(metadata.name+' was installed, but could not be selected: '+error.message,true);}}
   else this.status(metadata.name+' installed. Select it after stopping the recording.');
   this.onMessage(metadata.name+' installed');return value;
  }
  async export(meta){const value=await this.store.get('translations',meta.id);if(!value)throw new Error('The translation could not be found.');this.downloadFile('ChurchKit-'+meta.abbreviation.replace(/[^a-z0-9_-]/gi,'-')+'.json',BibleImport.exportJSON(value));}
  async remove(meta){
   meta=this.metadata(meta?.id);if(!meta)throw new Error('This Bible is no longer installed.');if(meta.builtin)throw new Error('The included English Bible stays available. Choose No Bible selected to disable matching for it.');
   if(this.editing||this.installing||this.removingId||this.downloadController)throw new Error('Wait for the current Bible operation to finish.');
   const before={...this.active},wasActive=this.active[meta.language]===meta.id;if(wasActive&&!this.canActivate())throw new Error('Stop recording before removing the active Bible.');
   this.removingId=meta.id;this.renderControls();
   try{
    if(wasActive){this.active[meta.language]=null;await this.onActivate(await this.loadActive());}
    const remaining=this.installed.filter(row=>row.id!==meta.id);
    await this.store.removeBible(meta.id,{schema:2,installed:remaining.filter(row=>!row.builtin),active:{...this.active}});this.installed=remaining;
    this.status(meta.name+' removed. Saved verses and transcripts were kept.');
   }catch(error){this.active=before;if(wasActive)await this.onActivate(await this.loadActive()).catch(()=>{});throw error;}
   finally{this.removingId=null;this.render();}
  }
  bindDownloads(){
   const host=this.$('#library-bibles'),anchor=this.$('#bible-status');
   if(!host||!anchor)return;
   const panel=this.document.createElement('section');panel.className='bible-add';panel.id='bible-download-panel';
   panel.innerHTML=[
    '<h3>Download a Bible translation</h3>',
    '<p class="results-note">Browse translations whose publisher metadata permits commercial use. Downloads come from the Free Use Bible API. Your installed Bible works offline and can be searched by text and book reference. Each translation has its own licence.</p>',
    '<div class="bible-browse"><select id="bible-catalog-language" aria-label="Bible download language"><option value="all">All languages</option></select><button class="small-button" id="bible-browse" type="button">Browse translations</button></div>',
    '<input id="bible-catalog-filter" type="search" aria-label="Find downloadable Bibles" placeholder="Search by translation or language…" hidden>',
    '<label class="results-note" style="display:flex;align-items:flex-start;gap:9px;margin-top:14px"><input id="bible-download-permission" type="checkbox" style="margin-top:4px">I have reviewed the translation licence and have permission to use and display its text.</label>',
    '<div id="bible-download-progress" hidden><div class="bible-progress-label"><span id="bible-progress-text" role="status"></span><button id="bible-cancel-download" class="text-button" type="button">Cancel</button></div><progress id="bible-progress" max="1" value="0"></progress></div>',
    '<div id="bible-catalog" class="bible-catalog"></div>',
    '<p id="bible-catalog-note" class="results-note"></p>'
   ].join('');
   host.insertBefore(panel,anchor);
   this.$('#bible-browse').onclick=()=>void this.browse().catch(error=>this.error(error));
   this.$('#bible-catalog-language').onchange=()=>this.renderCatalog();
   this.$('#bible-catalog-filter').oninput=()=>this.renderCatalog();
   this.$('#bible-download-permission').onchange=()=>this.renderControls();
   this.$('#bible-cancel-download').onclick=()=>{this.downloadController?.abort();this.$('#bible-cancel-download').disabled=true;};
  }
  async loadDownloader(){
   if(this.downloadProvider)return this.downloadProvider;
   if(typeof module==='object'&&module.exports)return this.downloadProvider=require('./bible-download.js');
   if(globalThis.ChurchKitBibleDownload)return this.downloadProvider=globalThis.ChurchKitBibleDownload;
   if(!this.document)throw new Error('The Bible downloader is unavailable in this window.');
   if(!this.downloaderLoader){
    this.downloaderLoader=new Promise((resolve,reject)=>{
     const script=this.document.createElement('script');script.src='/modules/bible-download.js';script.async=true;
     script.onload=()=>globalThis.ChurchKitBibleDownload?resolve(globalThis.ChurchKitBibleDownload):reject(new Error('The Bible downloader could not start.'));
     script.onerror=()=>reject(new Error('The Bible downloader could not load.'));
     this.document.head.append(script);
    }).catch(error=>{this.downloaderLoader=null;throw error;});
   }
   return this.downloadProvider=await this.downloaderLoader;
  }
  async browse(){
   const token=++this.catalogToken,button=this.$('#bible-browse');
   if(button)button.disabled=true;
   this.status('Loading translations available for commercial use…');
   try{
    const api=await this.loadDownloader(),items=await api.list();
    if(token!==this.catalogToken)return;
    this.catalog=items;
    const select=this.$('#bible-catalog-language'),filter=this.$('#bible-catalog-filter');
    if(select){
     const chosen=select.value,languages=[...new Set(items.map(item=>item.language))].sort((a,b)=>BibleImport.languageName(a).localeCompare(BibleImport.languageName(b)));
     select.replaceChildren();
     for(const code of ['all',...languages]){
      const option=this.document.createElement('option');option.value=code;option.textContent=code==='all'?'All languages':BibleImport.languageName(code)+' ('+code+')';select.append(option);
     }
     select.value=languages.includes(chosen)?chosen:'all';
    }
    if(filter){filter.hidden=false;filter.value='';}
    this.renderCatalog();this.status(items.length+' translations available to browse.');
   }finally{if(button)button.disabled=false;}
  }
  renderCatalog(){
   const list=this.$('#bible-catalog'),note=this.$('#bible-catalog-note');
   if(!list)return;
   list.replaceChildren();
   if(!this.catalog.length){if(note)note.textContent='Select Browse translations to load the online library.';return;}
   const code=this.$('#bible-catalog-language')?.value||'all',query=(this.$('#bible-catalog-filter')?.value||'').trim().toLocaleLowerCase();
   const filtered=this.catalog.filter(item=>(code==='all'||item.language===code)&&(!query||(item.name+' '+item.abbreviation+' '+BibleImport.languageName(item.language)).toLocaleLowerCase().includes(query)));
   for(const meta of filtered.slice(0,80)){
    const row=this.document.createElement('article');row.className='bible-catalog-row';
    const info=this.document.createElement('div'),title=this.document.createElement('h4'),details=this.document.createElement('p'),license=this.document.createElement('a');
    title.textContent=meta.name;details.textContent=meta.abbreviation+' · '+BibleImport.languageName(meta.language)+' · '+(meta.bookCount||'?')+' books';
    license.href=meta.licenseUrl;license.target='_blank';license.rel='noopener noreferrer';license.textContent='Read translation licence';
    info.append(title,details,license);
    if(meta.licenseNotice){const notice=this.document.createElement('p');notice.textContent=meta.licenseNotice;info.append(notice);}
    row.append(info);
    const installed=this.installed.some(item=>item.id===meta.id);
    const button=this.document.createElement('button');button.type='button';button.className='text-button';button.dataset.catalogDownload=meta.id;button.dataset.installed=String(installed);
    button.textContent=installed?'Installed':'Download';button.setAttribute('aria-label',button.textContent+' '+meta.name);
    button.onclick=()=>void this.downloadTranslation(meta);
    row.append(button);list.append(row);
   }
   if(note)note.textContent=filtered.length>80?'Showing 80 of '+filtered.length+' results. Narrow your search to see more.':filtered.length+' translations match your search.';
   this.renderControls();
  }
  async downloadTranslation(meta){
   if(this.downloadPromise)return this.downloadPromise;
   if(!this.$('#bible-download-permission')?.checked){this.status('Read the translation licence and confirm permission before downloading.',true);return;}
   if(!this.store){this.status('Local storage is unavailable. Reopen ChurchKit before downloading.',true);return;}
   if(this.editing||this.installing||this.removingId||!this.canActivate()){this.status('Stop recording and finish other Bible operations before installing a translation.',true);return;}
   if(this.installed.some(row=>row.id===meta.id)){this.status('This translation is already installed.');return;}
   const controller=this.downloadController=new AbortController(),progress=this.$('#bible-download-progress'),bar=this.$('#bible-progress'),label=this.$('#bible-progress-text');
   if(progress)progress.hidden=false;if(bar){bar.max=1;bar.value=0;}
   this.$('#bible-cancel-download').disabled=false;this.renderControls();
   const task=(async()=>{
    try{
     const api=await this.loadDownloader();
     if(controller.signal.aborted)throw Object.assign(new Error('Download cancelled.'),{name:'AbortError'});
     const translation=await api.download(meta,{signal:controller.signal,onProgress:({received,total})=>{
      if(bar){bar.max=total||Math.max(received,1);bar.value=received;}
      if(label)label.textContent=meta.abbreviation+' · '+(received/1048576).toFixed(1)+' MB'+(total?' of '+(total/1048576).toFixed(1)+' MB':'');
     }});
     if(controller.signal.aborted)throw Object.assign(new Error('Download cancelled.'),{name:'AbortError'});
     if(label)label.textContent='Indexing '+translation.verses.length.toLocaleString()+' verses…';
     await this.install(translation);
     this.status(meta.name+' installed. It is now available offline for text and reference matching.');
    }catch(error){
     this.status(error?.name==='AbortError'?'Download cancelled. Choose Download to retry.':error.message,true);
    }finally{
     this.downloadController=null;this.downloadPromise=null;if(progress)progress.hidden=true;
     this.renderCatalog();this.renderControls();
    }
   })();
   this.downloadPromise=task;return task;
  }
  async pause(){this.downloadController?.abort();if(this.downloadPromise)await this.downloadPromise;}
  clearImport(){this.pendingImport=null;const preview=this.$('#bible-import-preview');if(preview)preview.hidden=true;this.$('#bible-import-sample')?.replaceChildren();}
  async readFiles(files){
   if(!files.length)return;
   try{
    this.clearImport();this.status('Reading Bible files…');if(files.length>200||files.reduce((sum,file)=>sum+file.size,0)>32*1024*1024)throw new Error('Select up to 200 Bible files totalling no more than 32 MB.');
    const data=[];for(const file of files)data.push({name:file.name,text:await file.text()});
    const selection=this.$('#bible-import-language')?.value,chosen=selection==='custom'?this.$('#bible-import-custom-language')?.value:selection,options={books:this.books};if(chosen)options.language=chosen;
    if(selection==='custom'&&!BibleImport.language(chosen))throw new Error('Enter a language code such as es, fr, ar, or zh-Hant.');
    const name=this.$('#bible-import-name')?.value.trim(),abbreviation=this.$('#bible-import-abbr')?.value.trim();if(name)options.name=name;if(abbreviation)options.abbreviation=abbreviation;
    const parsed=BibleImport.parseFiles(data,options);this.pendingImport=parsed;
    this.$('#bible-import-summary').textContent=parsed.metadata.name+' · '+BibleImport.languageName(parsed.metadata.language)+' · '+parsed.stats.books+' books · '+parsed.verses.length.toLocaleString()+' verses'+(parsed.warnings.length?' · '+parsed.warnings.join(' '):'');
    this.$('#bible-import-sample').textContent=parsed.verses[0].text;this.$('#bible-import-preview').hidden=false;this.status('Review the import, then choose Install translation.');
   }catch(error){this.error(error);}
  }
  async installImport(){if(!this.pendingImport||this.editing||this.installing)return;this.installing=true;this.renderControls();try{await this.install(this.pendingImport);this.clearImport();}catch(error){this.error(error);}finally{this.installing=false;this.renderControls();}}
 }
 return Object.freeze({BibleLibrary,restoreInventory,builtins:BUILTINS});
});
