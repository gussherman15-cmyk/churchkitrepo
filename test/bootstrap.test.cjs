'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {launchBootstrap}=require('../bootstrap/loader.cjs');
const config={platform:'win32',arch:'x64',baseRuntimeId:'churchkit-win-x64-e45.7.0-b1',bootstrapApi:1,dataSchemaVersion:1};

function application(events,lock=true) {
  return {setName:name=>events.push(['name',name]),requestSingleInstanceLock:()=>{events.push(['lock']);return lock;},getPath:()=>'/test/profile',quit:()=>events.push(['quit']),exit:code=>events.push(['exit',code])};
}

test('secondary launches do not read or mutate the update journal',async()=>{
  const events=[];
  const result=await launchBootstrap({electron:{app:application(events,false),dialog:{showErrorBox:()=>assert.fail('No error dialog expected')}},config,trust:{keys:{}},resourcesPath:'/test/resources',platform:'win32',arch:'x64',createUpdateManager:()=>assert.fail('The journal must not open before the process lock')});
  assert.deepEqual(result,{secondaryInstance:true});
  assert.deepEqual(events,[['name','churchkit'],['lock'],['quit']]);
});

test('the bootstrap locks first, selects verified code and uses only its fixed entry point',async t=>{
  const events=[],previous=globalThis.__CHURCHKIT_UPDATER;
  t.after(()=>{if(previous===undefined)delete globalThis.__CHURCHKIT_UPDATER;else globalThis.__CHURCHKIT_UPDATER=previous;});
  const selected={payloadPath:'/test/updates/release/app.asar',version:'0.4.1',releaseSequence:4001,bootId:'attempt',isBase:false,manifest:{version:'0.4.1'}};
  const manager={selectForLaunch:()=>{events.push(['select']);return selected;}};
  const result=await launchBootstrap({electron:{app:application(events),dialog:{showErrorBox:()=>assert.fail('No error dialog expected')}},config,trust:{keys:{}},resourcesPath:'/test/resources',env:{LOCALAPPDATA:'/local'},platform:'win32',arch:'x64',createUpdateManager:options=>{events.push(['manager']);assert.equal(options.updateDir,path.join('/local','ChurchKit','Updates',config.baseRuntimeId));return manager;},loadPayload:entry=>events.push(['load',entry])});
  assert.deepEqual(events.map(event=>event[0]),['name','lock','manager','select','load']);
  assert.equal(events.at(-1)[1],path.join(selected.payloadPath,'desktop/main.cjs'));
  assert.equal(result.selection.version,'0.4.1');
  assert.equal(result.manager,manager);
  assert.equal(result.ownsSingleInstanceLock,true);
  assert.equal(Object.isFrozen(result),true);
});

test('a synchronous payload failure is journaled before the failed launch exits',async t=>{
  const events=[],previous=globalThis.__CHURCHKIT_UPDATER;
  t.after(()=>{if(previous===undefined)delete globalThis.__CHURCHKIT_UPDATER;else globalThis.__CHURCHKIT_UPDATER=previous;});
  const manager={selectForLaunch:()=>({payloadPath:'/test/app.asar',bootId:'attempt'}),recordLoadFailure:error=>events.push(['failure',error.message])};
  const result=await launchBootstrap({electron:{app:application(events),dialog:{showErrorBox:(title,message)=>events.push(['dialog',title,message])}},config,trust:{keys:{}},resourcesPath:'/test/resources',env:{},platform:'win32',arch:'x64',createUpdateManager:()=>manager,loadPayload:()=>{throw new Error('Broken module');}});
  assert.equal(result.failed,true);
  assert.deepEqual(events.slice(-3).map(event=>event[0]),['failure','dialog','exit']);
  assert.equal(events.at(-1)[1],1);
  assert.match(events.at(-2)[2],/previous verified version/);
});
