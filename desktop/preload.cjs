'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('churchkitDesktop',Object.freeze({
 platform:'win32',
 openOutput:()=>ipcRenderer.invoke('churchkit:output'),
 openFolder:kind=>ipcRenderer.invoke('churchkit:folder',kind),
 showMedia:id=>ipcRenderer.invoke('churchkit:media',id),
 exportSlide:()=>ipcRenderer.invoke('churchkit:export-slide'),
 printHTML:html=>ipcRenderer.invoke('churchkit:print',html),
 openHelp:()=>ipcRenderer.invoke('churchkit:help'),
 selectChromeExecutable:()=>ipcRenderer.invoke('churchkit:chrome-speech-select'),
 getUpdateStatus:()=>ipcRenderer.invoke('churchkit:update-status'),
 chooseUpdate:()=>ipcRenderer.invoke('churchkit:update-choose'),
 installUpdate:id=>ipcRenderer.invoke('churchkit:update-install',id),
 discardUpdate:id=>ipcRenderer.invoke('churchkit:update-discard',id),
 rollbackUpdate:()=>ipcRenderer.invoke('churchkit:update-rollback'),
 configureUpdates:value=>ipcRenderer.invoke('churchkit:update-configure',value),
 checkForUpdates:()=>ipcRenderer.invoke('churchkit:update-check'),
 downloadUpdate:()=>ipcRenderer.invoke('churchkit:update-download'),
 reportReady:()=>ipcRenderer.invoke('churchkit:update-ready'),
 onOpenSongs:callback=>{
  if(typeof callback!=='function')throw new TypeError('An inbox callback is required.');
  const listener=()=>callback();
  ipcRenderer.on('churchkit:open-songs',listener);
  return ()=>ipcRenderer.removeListener('churchkit:open-songs',listener);
 },
 onUpdateStatus:callback=>{
  if(typeof callback!=='function')throw new TypeError('An update status callback is required.');
  const listener=(_event,value)=>callback(value);ipcRenderer.on('churchkit:update-status',listener);
  return ()=>ipcRenderer.removeListener('churchkit:update-status',listener);
 }
}));
