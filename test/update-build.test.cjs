'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {finished}=require('node:stream/promises');
const asar=require('@electron/asar');
const {prepareUpdaterBuild}=require('../scripts/prepare-updater-build.cjs');
const {checkUpdaterPackage}=require('../scripts/check-updater-package.cjs');
const {buildUpdate}=require('../scripts/build-update.cjs');
const {verifyUpdateBundle}=require('../updater/core.cjs');
const {archiveEntries,validateArchive}=require('../scripts/update-build-utils.cjs');
const {checkAsar}=require('../scripts/check-inline-scripts.cjs');

async function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'churchkit-build-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const project=path.join(root,'project'),app=path.join(root,'app'),source=path.join(root,'payload');
  for(const directory of [project,app,source,path.join(project,'updater'),path.join(project,'bootstrap'),path.join(app,'resources'),path.join(source,'desktop'),path.join(source,'server'),path.join(source,'public/modules')])fs.mkdirSync(directory,{recursive:true});
  const keys=crypto.generateKeyPairSync('ed25519');
  const trust={keys:{test:keys.publicKey.export({type:'spki',format:'pem'})}};
  const config={appId:'app.churchkit.desktop',baseRuntimeId:'churchkit-win-x64-e45.7.0-b1',platform:'win32',arch:'x64',bootstrapApi:1,dataSchemaVersion:1,keyId:'test'};
  fs.writeFileSync(path.join(project,'updater/trust.json'),JSON.stringify(trust));
  fs.writeFileSync(path.join(project,'updater/config.json'),JSON.stringify(config));
  fs.writeFileSync(path.join(project,'package.json'),JSON.stringify({name:'churchkit',version:'0.4.0',churchkitUpdate:{releaseSequence:4000}}));
  fs.copyFileSync(path.resolve(__dirname,'../bootstrap/loader.cjs'),path.join(project,'bootstrap/loader.cjs'));
  fs.copyFileSync(path.resolve(__dirname,'../updater/core.cjs'),path.join(project,'updater/core.cjs'));
  const key=path.join(root,'private.pem');fs.writeFileSync(key,keys.privateKey.export({type:'pkcs8',format:'pem'}));
  fs.writeFileSync(path.join(source,'package.json'),JSON.stringify({name:'churchkit',version:'0.4.0',main:'desktop/main.cjs'}));
  for(const file of ['desktop/main.cjs','desktop/preload.cjs','server/index.cjs'])fs.writeFileSync(path.join(source,file),"'use strict';\nmodule.exports = {};\n");
  fs.writeFileSync(path.join(source,'public/index.html'),'<html><body>ChurchKit fixture<script src="modules/versecue-bridge.js"></script></body></html>');
  fs.writeFileSync(path.join(source,'public/modules/versecue-bridge.js'),"'use strict';\nwindow.VerseCueBridge = {};\n");
  const archiveOutput=await asar.createPackage(source,path.join(app,'resources/app.asar'));
  if(archiveOutput&&typeof archiveOutput.on==='function')await finished(archiveOutput);
  return {root,project,app,key,trust,config};
}

test('postbuild creates a tiny verified bootstrap, signed baseline and usable signed update',async t=>{
  const f=await fixture(t),original=fs.readFileSync(path.join(f.app,'resources/app.asar'));
  const prepared=await prepareUpdaterBuild({project:f.project,'app-dir':f.app,key:f.key,runtimeCheck:false});
  assert.equal(prepared.version,'0.4.0');
  assert.ok(prepared.bootstrapBytes<150000);
  assert.deepEqual(fs.readFileSync(path.join(f.app,'resources/churchkit-base.asar')),original);
  const checked=await checkUpdaterPackage({'app-dir':f.app,runtimeCheck:false});
  assert.equal(checked.releaseSequence,4000);
  assert.equal(checked.bootstrapSyntax.javascriptFiles,2);
  assert.equal(checked.payloadSyntax.javascriptFiles,4);
  const built=buildUpdate({project:f.project,key:f.key,asar:path.join(f.app,'resources/churchkit-base.asar'),output:path.join(f.root,'release.churchkit-update')});
  const verified=verifyUpdateBundle(fs.readFileSync(built.output),f.trust,f.config);
  assert.equal(verified.manifest.version,'0.4.0');
  assert.deepEqual(verified.asarBuffer,original);
  const files=asar.listPackage(path.join(f.app,'resources/app.asar'));
  assert.ok(!files.some(file=>file.includes('private.pem')));
  assert.ok(!asar.extractFile(path.join(f.app,'resources/app.asar'),'updater/trust.json').toString().includes('PRIVATE KEY'));
});

test('both package syntax gates read three-level scripts and resolve their HTML references',async t=>{
  const f=await fixture(t),archive=path.join(f.app,'resources/app.asar');
  const entries=archiveEntries(archive);
  assert.ok(entries.has('public/modules/versecue-bridge.js'),'Canonical map keys must still resolve HTML script sources.');
  for(const report of [validateArchive(archive),checkAsar(archive)]) {
    assert.equal(report.javascriptFiles,4);
    assert.ok(report.checked.includes('public/modules/versecue-bridge.js'));
  }
});

test('an incorrect signing key is rejected before the built application is changed',async t=>{
  const f=await fixture(t),archive=path.join(f.app,'resources/app.asar'),before=fs.readFileSync(archive);
  const different=crypto.generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'});
  await assert.rejects(prepareUpdaterBuild({project:f.project,'app-dir':f.app,key:different,runtimeCheck:false}),/does not match the pinned public key/);
  assert.deepEqual(fs.readFileSync(archive),before);
  assert.equal(fs.existsSync(path.join(f.app,'resources/churchkit-base.asar')),false);
});

test('the package gate rejects a changed signed baseline',async t=>{
  const f=await fixture(t);
  await prepareUpdaterBuild({project:f.project,'app-dir':f.app,key:f.key,runtimeCheck:false});
  const file=path.join(f.app,'resources/churchkit-base.asar'),bytes=fs.readFileSync(file);bytes[bytes.length-1]^=1;fs.writeFileSync(file,bytes);
  await assert.rejects(checkUpdaterPackage({'app-dir':f.app,runtimeCheck:false}),/does not match its signed release/);
});
