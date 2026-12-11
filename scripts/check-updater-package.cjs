'use strict';

const fs=require('node:fs');
const path=require('node:path');
const asar=require('@electron/asar');
const {verifySignedEnvelope,validateAsar}=require('../updater/core.cjs');
const {PROJECT,parseArguments,readJSON,readArchiveMetadata,validateArchive,compatibility,sha256,checkRuntime,headerIntegrity}=require('./update-build-utils.cjs');

async function checkUpdaterPackage(options={}) {
  const directory=path.resolve(options['app-dir']||path.join(PROJECT,'dist/win-unpacked'));
  const resources=path.join(directory,'resources');
  const archive=path.join(resources,'app.asar');
  const metadata=readArchiveMetadata(archive);
  if(metadata.churchkitBootstrap?.formatVersion!==1)throw new Error('The Windows package has not been prepared for verified updates.');
  const list=asar.listPackage(archive).map(file=>file.replace(/^[/\\]/,'').replace(/\\/g,'/'));
  for(const required of ['desktop/main.cjs','updater/core.cjs','updater/trust.json','updater/config.json'])if(!list.includes(required))throw new Error('The bootstrap is missing '+required+'.');
  if(list.some(file=>/\.(?:pem|key|p12|pfx)$/i.test(file)))throw new Error('A signing-key file must never be included in the application.');
  const config=JSON.parse(asar.extractFile(archive,'updater/config.json'));
  const trust=JSON.parse(asar.extractFile(archive,'updater/trust.json'));
  if(!trust.keys||!Object.keys(trust.keys).length||JSON.stringify(trust).includes('PRIVATE KEY'))throw new Error('The bootstrap needs pinned public release keys only.');
  if(metadata.churchkitBootstrap.baseRuntimeId!==config.baseRuntimeId||metadata.churchkitBootstrap.bootstrapApi!==config.bootstrapApi||metadata.churchkitBootstrap.dataSchemaVersion!==config.dataSchemaVersion)throw new Error('The bootstrap compatibility settings disagree.');
  const envelope=readJSON(path.join(resources,'churchkit-base.json'));
  const manifest=verifySignedEnvelope(envelope,trust,compatibility(config));
  const payloadFile=path.join(resources,'churchkit-base.asar'),payload=fs.readFileSync(payloadFile);
  if(payload.length!==manifest.rawBytes||sha256(payload)!==manifest.rawSha256)throw new Error('The baseline application does not match its signed release.');
  validateAsar(payload,manifest.version);
  if(metadata.version!==manifest.version)throw new Error('The fixed bootstrap version does not match this full package baseline.');
  const bootstrapSyntax=validateArchive(archive),payloadSyntax=validateArchive(payloadFile);
  const runtime=options.runtimeCheck===false?null:await checkRuntime(directory);
  let integrity=null;
  if(runtime) {
    const resedit=require('resedit');
    const entries=resedit.NtExecutableResource.from(resedit.NtExecutable.from(fs.readFileSync(runtime.executable))).entries;
    const records=entries.filter(entry=>String(entry.type).toUpperCase()==='INTEGRITY'&&String(entry.id).toUpperCase()==='ELECTRONASAR');
    if(records.length!==1)throw new Error('The runtime must contain one coherent ASAR integrity resource.');
    integrity=JSON.parse(Buffer.from(records[0].bin).toString('utf8'));
    for(const name of ['app.asar','churchkit-base.asar']) {
      const expected=headerIntegrity(path.join(resources,name));
      const entry=integrity.find(entry=>entry.file.toLowerCase()===path.win32.join('resources',name).toLowerCase());
      if(!entry||entry.alg!=='SHA256'||entry.value!==expected.hash)throw new Error('The runtime integrity metadata does not match '+name+'.');
    }
  }
  return {version:manifest.version,releaseSequence:manifest.releaseSequence,baseRuntimeId:config.baseRuntimeId,keyId:manifest.keyId,bootstrapBytes:fs.statSync(archive).size,payloadBytes:payload.length,bootstrapSha256:sha256(fs.readFileSync(archive)),payloadSha256:manifest.rawSha256,bootstrapSyntax,payloadSyntax,runtime,integrity};
}

if(require.main===module) {
  (async()=>{
    try {
      const options=parseArguments(process.argv.slice(2),['app-dir','json','help']);
      if(options.help)console.log('Usage: node scripts/check-updater-package.cjs [--app-dir dist/win-unpacked]');
      else console.log(JSON.stringify(await checkUpdaterPackage(options),null,2));
    }catch(error){console.error(error.stack||error.message);process.exitCode=1;}
  })();
}
module.exports={checkUpdaterPackage};
