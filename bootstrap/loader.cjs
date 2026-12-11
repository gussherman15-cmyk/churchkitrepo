'use strict';

// This small entry point stays installed while signed application payloads change.
// It never downloads anything and never changes the election or transcript data.
const path=require('node:path');

async function launchBootstrap(dependencies={}) {
  const {app,dialog}=dependencies.electron||require('electron');
  const config=dependencies.config||require('../updater/config.json');
  const trust=dependencies.trust||require('../updater/trust.json');
  const createUpdateManager=dependencies.createUpdateManager||require('../updater/core.cjs').createUpdateManager;
  const resourcesPath=dependencies.resourcesPath||process.resourcesPath;
  const environment=dependencies.env||process.env;
  const platform=dependencies.platform||process.platform;
  const arch=dependencies.arch||process.arch;
  const loadPayload=dependencies.loadPayload||require;

  // Preserve the profile name used by 0.3.0. Acquire the process lock before a
  // second launch can inspect or change the pending-update journal.
  app.setName('churchkit');
  if(!app.requestSingleInstanceLock()) {
    app.quit();
    return {secondaryInstance:true};
  }

  let manager,selection;
  try {
    if(platform!==config.platform||arch!==config.arch)throw new Error('This ChurchKit package is for '+config.platform+' '+config.arch+'.');
    const updateDir=path.join(environment.LOCALAPPDATA||app.getPath('appData'),'ChurchKit','Updates',config.baseRuntimeId);
    manager=createUpdateManager({
      updateDir,
      basePayloadPath:path.join(resourcesPath,'churchkit-base.asar'),
      baseEnvelopePath:path.join(resourcesPath,'churchkit-base.json'),
      trust,platform,arch,
      baseRuntimeId:config.baseRuntimeId,
      bootstrapApi:config.bootstrapApi,
      dataSchemaVersion:config.dataSchemaVersion,
    });
    selection=await manager.selectForLaunch();
    if(!selection||typeof selection.payloadPath!=='string'||!path.isAbsolute(selection.payloadPath))throw new Error('The verified application could not be selected.');
    const context=Object.freeze({
      manager,selection,
      baseRuntimeId:config.baseRuntimeId,
      bootstrapApi:config.bootstrapApi,
      dataSchemaVersion:config.dataSchemaVersion,
      ownsSingleInstanceLock:true,
    });
    globalThis.__CHURCHKIT_UPDATER=context;
    // The entry point is fixed by the bootstrap, never taken from an update's
    // filename, release notes, or a renderer-supplied path.
    loadPayload(path.join(selection.payloadPath,'desktop','main.cjs'));
    return context;
  } catch(error) {
    try { manager?.recordLoadFailure(error); } catch {}
    const recovery=selection?.bootId?'Reopen ChurchKit to use the previous verified version.':'Restore the upgrade files or install the full ChurchKit package. Your saved work is stored separately.';
    dialog.showErrorBox('ChurchKit could not start','This application version could not start. '+recovery+'\n\n'+(error?.message||String(error)));
    app.exit(1);
    return {failed:true,error};
  }
}

module.exports={launchBootstrap};
if(require.main===module)launchBootstrap().catch(error=>{
  const {app,dialog}=require('electron');
  dialog.showErrorBox('ChurchKit could not start','The application bootstrap could not load. Restore the upgrade files or install the full ChurchKit package.\n\n'+(error?.message||String(error)));
  app.exit(1);
});
