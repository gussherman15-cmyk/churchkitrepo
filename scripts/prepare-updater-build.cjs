'use strict';

const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {finished}=require('node:stream/promises');
const asar=require('@electron/asar');
const {createUpdateBundle,verifyUpdateBundle}=require('../updater/core.cjs');
const {PROJECT,parseArguments,producerOptions,readArchiveMetadata,validateArchive,releaseMetadata,compatibility,atomicWrite,sha256,checkRuntime,refreshExecutableIntegrity}=require('./update-build-utils.cjs');

async function prepareUpdaterBuild(options={}) {
  const producer=producerOptions(options);
  const directory=path.resolve(options['app-dir']||path.join(producer.project,'dist/win-unpacked'));
  const resources=path.join(directory,'resources');
  const archive=path.join(resources,'app.asar');
  const application=readArchiveMetadata(archive);
  if(application.churchkitBootstrap) {
    const {checkUpdaterPackage}=require('./check-updater-package.cjs');
    const checked=await checkUpdaterPackage({'app-dir':directory});
    return {alreadyPrepared:true,...checked};
  }
  if(application.version!==producer.packageInfo.version)throw new Error('Build the current application version before preparing updater files.');
  const runtime=options.runtimeCheck===false?null:await checkRuntime(directory);
  const payloadSyntax=validateArchive(archive);
  const payload=fs.readFileSync(archive);
  const release=createUpdateBundle({asarBuffer:payload,metadata:releaseMetadata(producer,application),privateKey:producer.privateKey});
  verifyUpdateBundle(release.buffer,producer.trust,compatibility(producer.config));
  const buildDirectory=fs.mkdtempSync(path.join(os.tmpdir(),'churchkit-bootstrap-'));
  const nextArchive=path.join(resources,'app.asar.next-'+crypto.randomBytes(8).toString('hex'));
  try {
    fs.mkdirSync(path.join(buildDirectory,'desktop'));
    fs.mkdirSync(path.join(buildDirectory,'updater'));
    fs.copyFileSync(path.join(producer.project,'bootstrap/loader.cjs'),path.join(buildDirectory,'desktop/main.cjs'));
    fs.copyFileSync(path.join(producer.project,'updater/core.cjs'),path.join(buildDirectory,'updater/core.cjs'));
    fs.writeFileSync(path.join(buildDirectory,'updater/trust.json'),JSON.stringify(producer.trust,null,2)+'\n');
    fs.writeFileSync(path.join(buildDirectory,'updater/config.json'),JSON.stringify(producer.config,null,2)+'\n');
    fs.writeFileSync(path.join(buildDirectory,'package.json'),JSON.stringify({
      name:'churchkit',version:application.version,private:true,main:'desktop/main.cjs',
      description:'ChurchKit verified application bootstrap',
      churchkitBootstrap:{formatVersion:1,baseRuntimeId:producer.config.baseRuntimeId,bootstrapApi:producer.config.bootstrapApi,dataSchemaVersion:producer.config.dataSchemaVersion},
    },null,2)+'\n');
    const archiveOutput=await asar.createPackage(buildDirectory,nextArchive);
    // ASAR 3.4.1 returns its Writable before pending file writes have finished.
    if(archiveOutput&&typeof archiveOutput.on==='function')await finished(archiveOutput);
    const bootstrapSyntax=validateArchive(nextArchive);
    // Commit the baseline and its signature before activating the new bootstrap.
    // A failed build leaves either the old complete payload or the complete new layout.
    atomicWrite(path.join(resources,'churchkit-base.asar'),payload);
    atomicWrite(path.join(resources,'churchkit-base.json'),JSON.stringify(release.envelope,null,2)+'\n');
    fs.renameSync(nextArchive,archive);
    const integrity=runtime?refreshExecutableIntegrity(directory):null;
    return {
      appDirectory:directory,version:application.version,baseRuntimeId:producer.config.baseRuntimeId,
      releaseSequence:release.manifest.releaseSequence,bootstrapBytes:fs.statSync(archive).size,
      payloadBytes:payload.length,payloadSha256:sha256(payload),bootstrapSha256:sha256(fs.readFileSync(archive)),
      keyId:release.manifest.keyId,runtime,integrity,bootstrapSyntax,payloadSyntax,
    };
  }finally{
    fs.rmSync(buildDirectory,{recursive:true,force:true});
    try{fs.unlinkSync(nextArchive);}catch(error){if(error.code!=='ENOENT')throw error;}
  }
}

if(require.main===module) {
  (async()=>{
    try {
      const options=parseArguments(process.argv.slice(2),['app-dir','sequence','key','key-id','trust','config','notes','published-at','json','help']);
      if(options.help)console.log('Wrap a built ChurchKit Windows folder in the verified bootstrap.\nUsage: node scripts/prepare-updater-build.cjs [--app-dir DIR] [--sequence NUMBER]\nSet CHURCHKIT_UPDATE_SIGNING_KEY to the private release PEM or its file path.');
      else console.log(JSON.stringify(await prepareUpdaterBuild(options),null,2));
    }catch(error){console.error(error.stack||error.message);process.exitCode=1;}
  })();
}
module.exports={prepareUpdaterBuild};
