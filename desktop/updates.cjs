'use strict';

// Electron integration deliberately lives outside the verifier and the renderer.
// Only the native file picker and the pinned GitHub transport can supply a file.
const fs=require('node:fs');
const path=require('node:path');
const {createGitHubClient,parseRepository}=require('../updater/github.cjs');
const {writeJSON}=require('../server/storage.cjs');
const DEFAULT_CONFIG=require('../updater/config.json');
const VERSION=require('../package.json').version;
const CHECK_INTERVAL=6*60*60*1000;
const STARTUP_DELAY=30*1000;

function createDesktopUpdates({context=null,settingsFile,downloadDir,pickFile,prepare,cancelPreparation,
  assertIdle=()=>{},freeze=()=>{},unfreeze=()=>{},restart,onStatus=()=>{},
  client=createGitHubClient(),config=DEFAULT_CONFIG,now=()=>Date.now(),
  schedule=setTimeout,unschedule=clearTimeout}={}) {
  const manager=context?.manager;
  let busy=false,ready=false,disposed=false,timer=null,release=null;
  const defaultRepository=parseRepository(config.repository);
  // Migration instructions are part of the signed app, never downloaded from
  // the release feed. Custom sources and an explicitly disabled source survive.
  const previousRepositories=Array.isArray(config.previousRepositories)?config.previousRepositories.map(parseRepository).filter(Boolean):[];
  let prefs={repository:defaultRepository,autoCheck:true,lastCheckedAt:0,lastResult:null,pendingAction:null};
  let preferenceWarning='';
  try {
    if(settingsFile&&fs.existsSync(settingsFile)) {
      if(fs.statSync(settingsFile).size>32768)throw new Error('Update preferences are too large.');
      const saved=JSON.parse(fs.readFileSync(settingsFile,'utf8'));
      prefs={...prefs,repository:parseRepository(saved.repository),autoCheck:saved.autoCheck===true,
        lastCheckedAt:Number.isFinite(saved.lastCheckedAt)&&saved.lastCheckedAt>=0&&saved.lastCheckedAt<=now()+CHECK_INTERVAL?saved.lastCheckedAt:0,
        lastResult:saved.lastResult&&typeof saved.lastResult.message==='string'?saved.lastResult:null,
        pendingAction:['installed','rolledBack'].includes(saved.pendingAction?.action)?saved.pendingAction:null};
      if(defaultRepository&&prefs.repository&&prefs.repository.toLowerCase()!==defaultRepository.toLowerCase()&&previousRepositories.some(value=>value.toLowerCase()===prefs.repository.toLowerCase())) {
        const migrated={...prefs,repository:defaultRepository,lastCheckedAt:0};
        writeJSON(settingsFile,{schema:1,...migrated});prefs=migrated;
        preferenceWarning='The publisher moved updates to '+defaultRepository+'. Your automatic-check preference has been kept.';
      }
    }
  }catch {preferenceWarning='The saved update preferences could not be read. The default release source is in use.';}
  let online={status:prefs.repository?'idle':'not-configured',lastChecked:prefs.lastCheckedAt?new Date(prefs.lastCheckedAt).toISOString():null};

  function savePreferences(next=prefs) {
    if(!settingsFile)throw new Error('The update settings location is unavailable.');
    writeJSON(settingsFile,{schema:1,...next});prefs=next;
  }
  function status() {
    const core=manager?.status();
    return {
      supported:!!manager,currentVersion:core?.currentVersion||context?.selection?.version||VERSION,
      unavailableReason:manager?'':'Automatic updates are available in the Windows 0.4.0 application or later. Install the one-time upgrade first.',
      prepared:core?.staged||null,
      rollback:{available:core?.canRollback===true,version:core?.previousVersion||null,
        unavailableReason:core?.trial?'The current version must finish starting first.':'No previous app version is available yet.'},
      lastResult:core?.notice?{action:'notice',version:core.currentVersion,message:core.notice}:prefs.lastResult||
        (preferenceWarning?{action:'notice',message:preferenceWarning}:null),
      settings:{repository:prefs.repository,autoCheck:prefs.autoCheck},online:{...online}
    };
  }
  function emit(){const value=status();try{onStatus(value);}catch{}return value;}
  function requireManager(){if(!manager)throw new Error(status().unavailableReason);if(disposed)throw new Error('ChurchKit is closing.');}
  async function exclusive(operation) {
    requireManager();if(busy)throw new Error('Another update operation is in progress. Wait for it to finish.');
    busy=true;try{return await operation();}finally{busy=false;}
  }
  function clearTimer(){if(timer!==null){unschedule(timer);timer=null;}}
  function scheduleCheck() {
    clearTimer();
    if(!ready||disposed||!manager||!prefs.autoCheck||!prefs.repository)return;
    const remaining=prefs.lastCheckedAt+CHECK_INTERVAL-now();
    timer=schedule(async()=>{
      timer=null;
      try {if(!busy)await checkForUpdates();}
      catch{}
      finally {scheduleCheck();}
    },Math.max(STARTUP_DELAY,remaining));
    timer?.unref?.();
  }

  async function configureUpdates(value) {
    return exclusive(async()=>{
      if(!value||typeof value.repository!=='string'||typeof value.autoCheck!=='boolean')throw new Error('Choose a public GitHub repository and automatic-check preference.');
      const repository=parseRepository(value.repository),changed=repository!==prefs.repository;
      savePreferences({...prefs,repository,autoCheck:!!repository&&value.autoCheck,lastCheckedAt:changed?0:prefs.lastCheckedAt});
      if(changed){release=null;online={status:repository?'idle':'not-configured',lastChecked:null};}
      preferenceWarning='';scheduleCheck();return emit();
    });
  }
  async function checkForUpdates() {
    return exclusive(async()=>{
      online={...online,status:'checking',error:null};emit();
      try {
        release=await client.check(prefs.repository,status().currentVersion);
        const {asset,repository,...publicRelease}=release;online=publicRelease;
      }catch(error){release=null;online={status:'error',error:error.message,lastChecked:new Date(now()).toISOString()};}
      try {savePreferences({...prefs,lastCheckedAt:now()});}
      catch(error){online={...online,status:'error',error:'The check finished, but its preferences could not be saved: '+error.message};}
      scheduleCheck();return emit();
    });
  }
  async function downloadUpdate() {
    return exclusive(async()=>{
      if(!release||release.status!=='available')throw new Error('Check for an available update first.');
      let temporary;
      try {
        const received=await client.download(release);
        if(received.filename!=='ChurchKit-'+release.version+'.churchkit-update')throw new Error('The update filename does not match the selected release.');
        fs.mkdirSync(downloadDir,{recursive:true,mode:0o700});
        temporary=fs.mkdtempSync(path.join(downloadDir,'download-'));
        const file=path.join(temporary,received.filename);fs.writeFileSync(file,received.buffer,{flag:'wx',mode:0o600});
        const review=await manager.stageFile(file);
        if(review.version!==release.version){manager.discard(review.id);throw new Error('The signed update version does not match its GitHub release.');}
        online={...online,error:null};return emit();
      }catch(error){online={...online,status:'error',error:error.message};emit();throw error;}
      finally{if(temporary)try{fs.rmSync(temporary,{recursive:true,force:true});}catch{}}
    });
  }
  async function chooseUpdate() {
    return exclusive(async()=>{
      const file=await pickFile();if(!file)return {cancelled:true};
      if(typeof file!=='string'||!path.isAbsolute(file))throw new Error('Choose a local ChurchKit update file.');
      await manager.stageFile(file);return emit();
    });
  }
  async function discardUpdate(id){return exclusive(async()=>{manager.discard(id);return emit();});}

  async function performRestart(action,id) {
    return exclusive(async()=>{
      let prepared=false,activated=false,frozen=false;
      try {
        assertIdle();
        await prepare();prepared=true;
        assertIdle();freeze();frozen=true;
        const before=manager.status();
        const target=action==='rolledBack'?before.previousVersion:before.staged?.version;
        if(!target)throw new Error(action==='rolledBack'?'No previous app version is available.':'Choose and verify an update before installing.');
        savePreferences({...prefs,pendingAction:{action,version:target,previousVersion:before.currentVersion,requestedAt:new Date(now()).toISOString()}});
        if(action==='rolledBack')manager.rollback();else manager.activate(id);
        activated=true;
        await restart();
        clearTimer();return {restarting:true};
      }catch(error) {
        if(activated) {
          try{manager.cancelPending();}catch(cancelError){error=new Error(error.message+' The saved restart could not be cancelled: '+cancelError.message);}
        }
        try{savePreferences({...prefs,pendingAction:null});}catch{}
        if(frozen)try{unfreeze();}catch{}
        if(prepared)try{await cancelPreparation();}catch{}
        emit();throw error;
      }
    });
  }
  async function reportReady() {
    if(ready||disposed)return status();
    if(manager) {
      const before=manager.status();
      manager.markHealthy(context.selection?.bootId);
      if(before.trial) {
        const action=prefs.pendingAction?.action||'installed',version=manager.status().currentVersion;
        const message=(action==='rolledBack'?'Restored ChurchKit ':'Installed ChurchKit ')+version+'.';
        savePreferences({...prefs,pendingAction:null,lastResult:{action,version,previousVersion:prefs.pendingAction?.previousVersion||null,completedAt:new Date(now()).toISOString(),message}});
      }else if(prefs.pendingAction)savePreferences({...prefs,pendingAction:null});
    }
    ready=true;scheduleCheck();return emit();
  }
  function dispose(){disposed=true;clearTimer();}
  return {status,configureUpdates,checkForUpdates,downloadUpdate,chooseUpdate,discardUpdate,
    installUpdate:id=>performRestart('installed',id),rollbackUpdate:()=>performRestart('rolledBack'),reportReady,dispose};
}

function registerUpdateIPC({ipcMain,validateSender,updates}) {
  const handlers={
    'status':()=>updates.status(),'choose':()=>updates.chooseUpdate(),'install':id=>updates.installUpdate(id),
    'discard':id=>updates.discardUpdate(id),'rollback':()=>updates.rollbackUpdate(),
    'configure':value=>updates.configureUpdates(value),'check':()=>updates.checkForUpdates(),
    'download':()=>updates.downloadUpdate(),'ready':()=>updates.reportReady()
  };
  for(const [name,handler]of Object.entries(handlers))ipcMain.handle('churchkit:update-'+name,(event,...args)=>{validateSender(event);return handler(...args);});
}

module.exports={createDesktopUpdates,registerUpdateIPC,CHECK_INTERVAL,STARTUP_DELAY};
