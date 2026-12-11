'use strict';

const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const asar=require('@electron/asar');
const {validateEntries}=require('./check-inline-scripts.cjs');
const PROJECT=path.resolve(__dirname,'..');
const sha256=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');

function parseArguments(args,allowed=[]) {
  const result={};
  for(let index=0;index<args.length;index++) {
    const flag=args[index];
    if(!flag.startsWith('--')||!allowed.includes(flag.slice(2)))throw new Error('Unknown argument: '+flag);
    const key=flag.slice(2);
    if(['help','json'].includes(key)){result[key]=true;continue;}
    const value=args[++index];
    if(value==null||value.startsWith('--'))throw new Error(flag+' requires a value.');
    result[key]=value;
  }
  return result;
}
function readJSON(file){return JSON.parse(fs.readFileSync(file,'utf8'));}
function atomicWrite(file,bytes) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const temporary=file+'.tmp-'+crypto.randomBytes(8).toString('hex');
  try {fs.writeFileSync(temporary,bytes,{flag:'wx',mode:0o600});fs.renameSync(temporary,file);}
  finally {try{fs.unlinkSync(temporary);}catch(error){if(error.code!=='ENOENT')throw error;}}
}
function archiveEntries(file) {
  asar.uncache?.(file);
  const entries=new Map();
  for(const item of asar.listPackage(file)) {
    const relative=item.replace(/^[/\\]/,'').replace(/\\/g,'/');
    // ASAR 3.4.1 splits parent directories on the host separator. Keep slash
    // keys for HTML references, but use native paths for archive lookups.
    if(/\.(?:html|js|cjs|mjs)$/i.test(relative))entries.set(relative,asar.extractFile(file,path.normalize(relative)));
  }
  return entries;
}
function validateArchive(file) {
  const entries=archiveEntries(file);
  if(!entries.size)throw new Error('The application archive has no scripts.');
  return validateEntries(entries);
}
function readArchiveMetadata(file) {
  asar.uncache?.(file);
  const metadata=JSON.parse(asar.extractFile(file,'package.json').toString('utf8'));
  if(metadata.name!=='churchkit'||metadata.main!=='desktop/main.cjs')throw new Error('Use a ChurchKit application archive with the supported desktop entry point.');
  if(!/^\d+\.\d+\.\d+$/.test(metadata.version))throw new Error('Use a three-part ChurchKit release version.');
  return metadata;
}
function producerOptions(options={}) {
  const project=options.project||PROJECT;
  const packageInfo=readJSON(path.join(project,'package.json'));
  const config=readJSON(path.resolve(options.config||path.join(project,'updater/config.json')));
  const trust=readJSON(path.resolve(options.trust||path.join(project,'updater/trust.json')));
  const keyId=options['key-id']||process.env.CHURCHKIT_UPDATE_KEY_ID||config.keyId;
  if(!keyId||!trust.keys?.[keyId])throw new Error('The release key ID must be present in updater/trust.json.');
  const keyValue=options.key||process.env.CHURCHKIT_UPDATE_SIGNING_KEY;
  if(!keyValue)throw new Error('Set CHURCHKIT_UPDATE_SIGNING_KEY to the private release PEM or its file path. The private key must never be placed in the project.');
  let privateKey;
  try{privateKey=crypto.createPrivateKey(keyValue.includes('-----BEGIN')?keyValue:fs.readFileSync(path.resolve(keyValue)));}
  catch{throw new Error('The configured release signing key could not be read.');}
  if(privateKey.asymmetricKeyType!=='ed25519')throw new Error('ChurchKit releases require an Ed25519 signing key.');
  const expected=crypto.createPublicKey(trust.keys[keyId]).export({type:'spki',format:'der'});
  const actual=crypto.createPublicKey(privateKey).export({type:'spki',format:'der'});
  if(!expected.equals(actual))throw new Error('The release signing key does not match the pinned public key.');
  const sequence=Number(options.sequence??process.env.CHURCHKIT_UPDATE_SEQUENCE??packageInfo.churchkitUpdate?.releaseSequence);
  if(!Number.isSafeInteger(sequence)||sequence<1)throw new Error('Set a positive release sequence with --sequence or package.json churchkitUpdate.releaseSequence.');
  const notes=options.notes?fs.readFileSync(path.resolve(options.notes),'utf8'):packageInfo.churchkitUpdate?.releaseNotes||'';
  return {project,packageInfo,config,trust,keyId,privateKey,sequence,notes,publishedAt:options['published-at']||new Date().toISOString()};
}
function releaseMetadata(producer,application) {
  if(application.churchkitBootstrap)throw new Error('Choose churchkit-base.asar, not the fixed bootstrap app.asar.');
  return {
    keyId:producer.keyId,appId:producer.config.appId,version:application.version,
    releaseSequence:producer.sequence,platform:producer.config.platform,arch:producer.config.arch,
    baseRuntimeId:producer.config.baseRuntimeId,bootstrapApi:producer.config.bootstrapApi,
    dataSchemaVersion:producer.config.dataSchemaVersion,releaseNotes:producer.notes,publishedAt:producer.publishedAt,
  };
}
function compatibility(config) {
  return {appId:config.appId,platform:config.platform,arch:config.arch,baseRuntimeId:config.baseRuntimeId,bootstrapApi:config.bootstrapApi,dataSchemaVersion:config.dataSchemaVersion};
}
function signedManifest(envelope,trust,config) {
  const {verifySignedEnvelope}=require('../updater/core.cjs');
  return verifySignedEnvelope(envelope,trust,compatibility(config));
}
async function checkRuntime(appDirectory) {
  const {getCurrentFuseWire,FuseV1Options}=require('@electron/fuses');
  const executable=path.join(appDirectory,'ChurchKit.exe');
  const wire=await getCurrentFuseWire(executable);
  if(wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]!==48)throw new Error('This updater runtime expects the existing disabled embedded-ASAR-integrity fuse. Use a compatible full runtime release.');
  return {executable,embeddedAsarIntegrityValidation:false,runAsNode:wire[FuseV1Options.RunAsNode]===49};
}
function headerIntegrity(archive) {
  asar.uncache?.(archive);
  return {algorithm:'SHA256',hash:sha256(asar.getRawHeader(archive).headerString)};
}
function refreshExecutableIntegrity(appDirectory) {
  const resedit=require('resedit');
  const file=path.join(appDirectory,'ChurchKit.exe');
  const executable=resedit.NtExecutable.from(fs.readFileSync(file));
  const resources=resedit.NtExecutableResource.from(executable);
  const existing=resources.entries.find(entry=>String(entry.type).toUpperCase()==='INTEGRITY'&&String(entry.id).toUpperCase()==='ELECTRONASAR');
  const values=['app.asar','churchkit-base.asar'].map(name=>({file:path.win32.join('resources',name),alg:'SHA256',value:headerIntegrity(path.join(appDirectory,'resources',name)).hash}));
  resources.entries=resources.entries.filter(entry=>!(String(entry.type).toUpperCase()==='INTEGRITY'&&String(entry.id).toUpperCase()==='ELECTRONASAR'));
  resources.entries.push({type:'INTEGRITY',id:'ELECTRONASAR',lang:existing?.lang??1033,codepage:existing?.codepage??1200,bin:Buffer.from(JSON.stringify(values))});
  resources.outputResource(executable);
  atomicWrite(file,Buffer.from(executable.generate()));
  return values;
}

module.exports={PROJECT,sha256,parseArguments,readJSON,atomicWrite,archiveEntries,validateArchive,readArchiveMetadata,producerOptions,releaseMetadata,compatibility,signedManifest,checkRuntime,headerIntegrity,refreshExecutableIntegrity};
