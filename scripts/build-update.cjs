'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {createUpdateBundle,verifyUpdateBundle}=require('../updater/core.cjs');
const {PROJECT,parseArguments,producerOptions,readArchiveMetadata,validateArchive,releaseMetadata,compatibility,atomicWrite,sha256}=require('./update-build-utils.cjs');

function buildUpdate(options={}) {
  const producer=producerOptions(options);
  const archive=path.resolve(options.asar||path.join(producer.project,'dist/win-unpacked/resources/churchkit-base.asar'));
  const application=readArchiveMetadata(archive);
  const syntax=validateArchive(archive);
  const metadata=releaseMetadata(producer,application);
  const result=createUpdateBundle({asarBuffer:fs.readFileSync(archive),metadata,privateKey:producer.privateKey});
  const verified=verifyUpdateBundle(result.buffer,producer.trust,compatibility(producer.config));
  if(verified.manifest.version!==application.version)throw new Error('The signed release version does not match the application.');
  const output=path.resolve(options.output||path.join(producer.project,'dist','ChurchKit-'+application.version+'.churchkit-update'));
  atomicWrite(output,result.buffer);
  atomicWrite(output+'.json',JSON.stringify(result.envelope,null,2)+'\n');
  return {output,envelope:output+'.json',version:application.version,releaseSequence:result.manifest.releaseSequence,bytes:result.buffer.length,payloadBytes:result.manifest.rawBytes,sha256:sha256(result.buffer),payloadSha256:result.manifest.rawSha256,keyId:result.manifest.keyId,syntax};
}

if(require.main===module) {
  try {
    const options=parseArguments(process.argv.slice(2),['asar','output','sequence','key','key-id','trust','config','notes','published-at','json','help']);
    if(options.help)console.log('Build a signed ChurchKit update.\nUsage: node scripts/build-update.cjs [--asar FILE] [--output FILE] [--sequence NUMBER] [--notes FILE]\nSet CHURCHKIT_UPDATE_SIGNING_KEY to a private Ed25519 PEM or its file path. Keep the private key outside the project.');
    else console.log(JSON.stringify(buildUpdate(options),null,2));
  } catch(error) {console.error(error.message);process.exitCode=1;}
}
module.exports={buildUpdate};
