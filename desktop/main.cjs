'use strict';
const {app,BrowserWindow,ipcMain,dialog,shell,session,Menu,Notification}=require('electron');
const {createSongAlert}=require('./song-alert.cjs');
const path=require('node:path');
const fs=require('node:fs');
const crypto=require('node:crypto');
const {createChurchKitServer}=require('../server/index.cjs');
const {createChromeSpeechLauncher}=require('./chrome-speech.cjs');
const Layouts=require('../public/screen-layouts.js');
const {createDesktopUpdates,registerUpdateIPC}=require('./updates.cjs');
const updateContext=globalThis.__CHURCHKIT_UPDATER||null;
let local,main,output,updates,chromeSpeechLauncher,quitting=false;
if(!updateContext?.ownsSingleInstanceLock&&!app.requestSingleInstanceLock())app.quit();
app.on('second-instance',()=>{if(main){if(main.isMinimized())main.restore();main.focus();}});
function options(extra={}){return {backgroundColor:'#101410',icon:app.isPackaged?path.join(process.resourcesPath,'icon.ico'):path.join(__dirname,'..','build','icon.ico'),autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,backgroundThrottling:false},...extra};}
function guard(win){
 win.webContents.on('will-navigate',(e,url)=>{if(!url.startsWith(local.origin+'/'))e.preventDefault();});
 win.webContents.setWindowOpenHandler(({url})=>{
  if(url.startsWith('blob:'+local.origin+'/')||url==='about:blank')return {action:'allow',overrideBrowserWindowOptions:options({width:1000,height:800})};
  if(url.startsWith(local.origin+'/output'))showOutput();
  return {action:'deny'};
 });
 win.webContents.on('did-create-window',child=>guard(child));
}
function validateSender(event){
 let url;try{url=new URL(event.senderFrame?.url);}catch{throw new Error('Invalid application window.');}
 if(!main||event.sender!==main.webContents||event.senderFrame!==main.webContents.mainFrame||url.origin!==local.origin||url.pathname!=='/')throw new Error('This action is available in the main ChurchKit window.');
}
function showOutput(){if(output&&!output.isDestroyed()){output.focus();return;}
 output=new BrowserWindow(options({width:1280,height:720,transparent:true,backgroundColor:'#00000000',title:'ChurchKit · Audience output'}));guard(output);output.loadURL(local.origin+'/output');output.on('closed',()=>output=null);
 output.webContents.on('before-input-event',(e,input)=>{if(input.key==='F11'&&input.type==='keyDown'){output.setFullScreen(!output.isFullScreen());e.preventDefault();}if(input.key==='Escape')output.setFullScreen(false);});
}
function createLocalServer(){return createChurchKitServer({dataDir:path.join(app.getPath('appData'),'ChurchKit'),mediaDir:path.join(app.getPath('videos'),'ChurchKit'),toolsDir:app.isPackaged?path.join(process.resourcesPath,'tools'):path.join(__dirname,'..','tools'),chromeSpeechLauncher,
 onSongSubmitted:createSongAlert({Notification,getWindow:()=>main})});}
async function restartForUpdate(){
 quitting=true;
 try{
  await local.close();
  app.relaunch();
  // Let the invoking renderer receive its restart acknowledgment before exiting.
  setTimeout(()=>app.exit(0),50);
 }catch(error){
  quitting=false;
  // A failed shutdown must not leave a seemingly usable window on a dead server.
  try{
   local.server.closeAllConnections();
   await new Promise(resolve=>local.server.close(resolve));
   local=createLocalServer();await local.listen(47821);
   if(main&&!main.isDestroyed())await main.loadURL(local.origin+'/');
  }catch(recoveryError){dialog.showErrorBox('ChurchKit needs to reopen','The update was not started. Close and reopen ChurchKit to continue.\n\n'+recoveryError.message);}
  throw error;
 }
}
app.whenReady().then(async()=>{
 try{
  app.setAppUserModelId('app.churchkit.desktop');
  chromeSpeechLauncher=createChromeSpeechLauncher({dataDir:path.join(app.getPath('appData'),'ChurchKit'),trustedOrigin:'http://127.0.0.1:47821'});
  local=createLocalServer();
  await local.listen(47821);
  session.defaultSession.setPermissionRequestHandler((wc,permission,callback,details)=>{
   let trusted=false;try{trusted=new URL(details.requestingUrl||wc.getURL()).origin===local.origin;}catch{}
   callback(trusted&&['media','clipboard-sanitized-write','fullscreen','wakeLockScreen'].includes(permission));
  });
  session.defaultSession.setPermissionCheckHandler((wc,permission,requestingOrigin)=>requestingOrigin===local.origin&&['media','clipboard-sanitized-write','fullscreen','wakeLockScreen'].includes(permission));
  ipcMain.handle('churchkit:output',event=>{validateSender(event);showOutput();return true;});
  ipcMain.handle('churchkit:folder',async(event,kind)=>{validateSender(event);const dirs={media:local.mediaDir,data:local.dataDir,tools:local.toolsDir};if(!dirs[kind])throw new Error('Unknown folder.');const error=await shell.openPath(dirs[kind]);if(error)throw new Error(error);return true;});
  ipcMain.handle('churchkit:media',(event,id)=>{validateSender(event);shell.showItemInFolder(local.media.resolveFile(String(id)));return true;});
  ipcMain.handle('churchkit:chrome-speech-select',async event=>{
   validateSender(event);
   if(local.speech.recording)throw new Error('Stop Chrome recording before selecting another Chrome installation.');
   const picked=await dialog.showOpenDialog(main,{title:'Select Google Chrome',properties:['openFile'],filters:[{name:'Google Chrome executable',extensions:['exe']}]});
   if(picked.canceled||!picked.filePaths[0])return {cancelled:true};
   return chromeSpeechLauncher.selectExecutable(picked.filePaths[0]);
  });
  ipcMain.handle('churchkit:export-slide',async event=>{
   validateSender(event);const snapshot=await (await fetch(local.origin+'/api/output')).json();if(snapshot.mode==='blank')throw new Error('Show counting, the waiting screen or scripture before exporting.');
   const pages=Layouts.pageCount(snapshot,snapshot.layout);let files=[];
   if(pages===1){const picked=await dialog.showSaveDialog(main,{title:'Export audience slide',defaultPath:'ChurchKit-'+(snapshot.mode==='scripture'?'scripture':'results')+'.png',filters:[{name:'PNG slide',extensions:['png']}]});if(picked.canceled)return {cancelled:true};files=[picked.filePath];}
   else{const picked=await dialog.showOpenDialog(main,{title:'Choose a folder for '+pages+' result slides',properties:['openDirectory','createDirectory']});if(picked.canceled)return {cancelled:true};const dir=path.join(picked.filePaths[0],'ChurchKit-results-'+Date.now());fs.mkdirSync(dir);files=Array.from({length:pages},(_,i)=>path.join(dir,'Results-'+String(i+1).padStart(2,'0')+'.png'));}
   const capture=new BrowserWindow(options({show:false,width:1920,height:1080,useContentSize:true,transparent:true,backgroundColor:'#00000000'}));
   try{await capture.loadURL(local.origin+'/output?export=1');await capture.webContents.executeJavaScript('Promise.race([window.ChurchKitOutputReady,new Promise((_,reject)=>setTimeout(()=>reject(new Error("Output did not load in time.")),10000))])');for(let i=0;i<pages;i++){await capture.webContents.executeJavaScript('window.ChurchKitRenderExport('+JSON.stringify(snapshot)+','+i+')');const image=await capture.webContents.capturePage();fs.writeFileSync(files[i],image.resize({width:1920,height:1080,quality:'best'}).toPNG());}return {file:pages===1?files[0]:path.dirname(files[0]),files};}finally{capture.destroy();}
  });
  ipcMain.handle('churchkit:print',async(event,html)=>{
   validateSender(event);if(typeof html!=='string'||html.length>16000000)throw new Error('Invalid print document.');
   // Preview the same printable HTML in the user's default browser (Chrome when
   // configured as their Windows default). Keep files outside the app's web
   // server and use unpredictable names so no public URL exposes ballots.
   const directory=path.join(app.getPath('userData'),'Print Previews');
   fs.mkdirSync(directory,{recursive:true,mode:0o700});
   const file=path.join(directory,'ChurchKit-'+crypto.randomUUID()+'.html');
   // Documents are generated by VoteCue with escaped user content. Refuse
   // executable HTML rather than executing scripts from a local preview file.
   const lower=html.toLowerCase();
   if(lower.includes('<script')||lower.includes('javascript:')||lower.includes('<iframe'))throw new Error('The print preview includes unsupported active content.');
   fs.writeFileSync(file,html,{encoding:'utf8',flag:'wx',mode:0o600});
   const error=await shell.openPath(file);
   if(error)throw new Error('Could not open the print preview in your default browser: '+error);
   return true;
  });
  ipcMain.handle('churchkit:help',event=>{
   validateSender(event);
   if(!app.isPackaged)return shell.openPath(path.join(__dirname,'..','README.md'));
   const helpDir=path.join(local.dataDir,'Help');fs.mkdirSync(helpDir,{recursive:true});
   const file=path.join(helpDir,'ChurchKit-'+require('../package.json').version+'-Help.md');
   fs.writeFileSync(file,fs.readFileSync(path.join(__dirname,'..','README.md')));
   for(const name of ['UPDATE-GUIDE.md','VALIDATION.md'])fs.writeFileSync(path.join(helpDir,name),fs.readFileSync(path.join(__dirname,'..',name)));
   return shell.openPath(file);
  });
  updates=createDesktopUpdates({
   context:updateContext,settingsFile:path.join(local.dataDir,'update-settings.json'),
   downloadDir:path.join(app.getPath('temp'),'ChurchKit-updates'),
   pickFile:async()=>{const selected=await dialog.showOpenDialog(main,{title:'Choose a ChurchKit update',properties:['openFile'],filters:[{name:'ChurchKit update',extensions:['churchkit-update']}]});return selected.canceled?null:selected.filePaths[0];},
   prepare:async()=>{if(!main||main.isDestroyed())throw new Error('Open the main ChurchKit window before updating.');return main.webContents.executeJavaScript('window.ChurchKitPrepareUpdate ? window.ChurchKitPrepareUpdate() : Promise.reject(new Error("Wait for ChurchKit to finish loading before updating."))');},
   cancelPreparation:async()=>{if(main&&!main.isDestroyed())await main.webContents.executeJavaScript('window.ChurchKitCancelUpdate?.()');},
   assertIdle:()=>local.assertCanUpdate(),freeze:()=>local.freezeForUpdate(),unfreeze:()=>local.cancelUpdate(),
   restart:restartForUpdate,onStatus:value=>{if(main&&!main.isDestroyed())main.webContents.send('churchkit:update-status',value);}
  });
  registerUpdateIPC({ipcMain,validateSender,updates});
  main=new BrowserWindow(options({width:1520,height:980,minWidth:1080,minHeight:700,title:'ChurchKit'}));guard(main);await main.loadURL(local.origin+'/');
  Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'ChurchKit',submenu:[{label:'Audience output',click:showOutput},{type:'separator'},{role:'quit'}]},{label:'View',submenu:[{role:'togglefullscreen'},{role:'resetzoom'},{role:'zoomin'},{role:'zoomout'},...(!app.isPackaged?[{role:'toggleDevTools'}]:[])]},{label:'Edit',submenu:[{role:'undo'},{role:'redo'},{type:'separator'},{role:'cut'},{role:'copy'},{role:'paste'},{role:'selectAll'}]}]));
  main.on('close',event=>{if(!quitting){event.preventDefault();app.quit();}});
  main.on('focus',()=>main.flashFrame(false));
  main.on('closed',()=>{main=null;});
 }catch(e){try{updateContext?.manager.recordLoadFailure(e);}catch{}dialog.showErrorBox('ChurchKit could not start',e.code==='EADDRINUSE'?'Port 47821 is already in use. Close the other ChurchKit window or local server, then try again.':e.message);app.quit();}
});
app.on('will-quit',()=>updates?.dispose());
app.on('before-quit',event=>{
 if(!local||quitting)return;
 event.preventDefault();quitting=true;
 (async()=>{
  if(main&&!main.isDestroyed()){
   try{await main.webContents.executeJavaScript('window.ChurchKitPrepareClose ? window.ChurchKitPrepareClose() : Promise.resolve(true)');}
   catch(error){const answer=await dialog.showMessageBox(main,{type:'warning',title:'Changes are not saved',message:'ChurchKit could not save the latest changes.',detail:error.message,buttons:['Stay open','Quit without saving'],defaultId:0,cancelId:0});if(answer.response===0){quitting=false;return;}}
  }
  await local.close();app.quit();
 })().catch(error=>{quitting=false;dialog.showErrorBox('ChurchKit could not close',error.message);});
});
