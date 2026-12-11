'use strict';

const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const asar=require('@electron/asar');
const {createUpdateManager}=require('../updater/core.cjs');
const {PROJECT,parseArguments,sha256,checkRuntime,validateArchive}=require('./update-build-utils.cjs');
const {MIGRATION_FILES,LEGACY_EXE_SHA256,LEGACY_ASAR_SHA256}=require('./build-migration.cjs');

async function checkMigration(options={}) {
  if(!options['legacy-dir']||!options['upgrade-dir'])throw new Error('Provide --legacy-dir and --upgrade-dir. The original folder is read only.');
  const legacy=path.resolve(options['legacy-dir']),upgrade=path.resolve(options['upgrade-dir']);
  const executable=path.join(legacy,'ChurchKit.exe'),oldArchive=path.join(legacy,'resources/app.asar');
  const executableHash=sha256(fs.readFileSync(executable)),oldArchiveHash=sha256(fs.readFileSync(oldArchive));
  if(executableHash!==LEGACY_EXE_SHA256||oldArchiveHash!==LEGACY_ASAR_SHA256)throw new Error('The migration proof requires the exact shipped ChurchKit 0.3.0 Windows folder.');
  const runtime=await checkRuntime(legacy);
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'churchkit-migration-proof-'));
  try {
    const resources=path.join(temporary,'resources');fs.mkdirSync(resources);
    // Simulate only the documented three file replacements. The original EXE,
    // resources and user data are never opened for writing or executed.
    fs.copyFileSync(oldArchive,path.join(resources,'app.asar'));
    for(const name of MIGRATION_FILES)fs.copyFileSync(path.join(upgrade,'resources',name),path.join(resources,name));
    const bootstrap=path.join(resources,'app.asar');
    const config=JSON.parse(asar.extractFile(bootstrap,'updater/config.json'));
    const trust=JSON.parse(asar.extractFile(bootstrap,'updater/trust.json'));
    const manager=createUpdateManager({updateDir:path.join(temporary,'state'),basePayloadPath:path.join(resources,'churchkit-base.asar'),baseEnvelopePath:path.join(resources,'churchkit-base.json'),trust,platform:'win32',arch:'x64',baseRuntimeId:config.baseRuntimeId,bootstrapApi:config.bootstrapApi,dataSchemaVersion:config.dataSchemaVersion});
    const selection=manager.selectForLaunch();
    if(!selection.isBase||selection.payloadPath!==path.join(resources,'churchkit-base.asar'))throw new Error('The upgraded bootstrap did not select its verified bundled application.');
    const bootstrapSyntax=validateArchive(bootstrap),payloadSyntax=validateArchive(selection.payloadPath);
    if(sha256(fs.readFileSync(executable))!==executableHash||sha256(fs.readFileSync(oldArchive))!==oldArchiveHash)throw new Error('The original installation changed during verification.');
    return {passed:true,fromVersion:'0.3.0',toVersion:selection.version,replacedFiles:MIGRATION_FILES,legacyExecutableUnchanged:true,legacyArchiveUnchanged:true,legacyExecutableSha256:executableHash,payloadSha256:selection.manifest.rawSha256,bootstrapSyntax,payloadSyntax,runtime,nativeWindowsExecuted:false};
  }finally{fs.rmSync(temporary,{recursive:true,force:true});}
}

if(require.main===module)(async()=>{
  try {
    const options=parseArguments(process.argv.slice(2),['legacy-dir','upgrade-dir','json','help']);
    if(options.help)console.log('Usage: node scripts/check-migration.cjs --legacy-dir OLD_APP_FOLDER --upgrade-dir UPGRADE_FOLDER');
    else console.log(JSON.stringify(await checkMigration(options),null,2));
  }catch(error){console.error(error.stack||error.message);process.exitCode=1;}
})();
module.exports={checkMigration};
