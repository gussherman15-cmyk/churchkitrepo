'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {checkUpdaterPackage}=require('./check-updater-package.cjs');
const {PROJECT,parseArguments,atomicWrite,sha256}=require('./update-build-utils.cjs');

const MIGRATION_FILES=['app.asar','churchkit-base.asar','churchkit-base.json'];
const LEGACY_EXE_SHA256='36bc57a2f6b5dd0d73e236e874ec10c862b16cc412dc9e4174799f3830569f50';
const LEGACY_ASAR_SHA256='48423f4e1a0247a21cf0c341233e77f510922c9c120824efbf39cc5a83abc821';

async function buildMigration(options={}) {
  const appDirectory=path.resolve(options['app-dir']||path.join(PROJECT,'dist/win-unpacked'));
  const checked=await checkUpdaterPackage({'app-dir':appDirectory});
  const output=path.resolve(options['output-dir']||path.join(PROJECT,'dist','ChurchKit-'+checked.version+'-Upgrade-from-0.3.0'));
  const files=[];
  for(const name of MIGRATION_FILES) {
    const bytes=fs.readFileSync(path.join(appDirectory,'resources',name));
    atomicWrite(path.join(output,'resources',name),bytes);
    files.push({path:'resources/'+name,bytes:bytes.length,sha256:sha256(bytes)});
  }
  const instructions=[
    'CHURCHKIT '+checked.version+' — SMALL UPGRADE FROM 0.3.0',
    '',
    'This adds the built-in update system to the ChurchKit Windows folder you already have.',
    'It reuses ChurchKit.exe, Electron, your media tools, and your saved work.',
    '',
    '1. Close ChurchKit completely. Extract this upgrade ZIP to a separate folder.',
    '2. Open the existing ChurchKit folder that contains ChurchKit.exe.',
    '3. In its resources folder, make a backup copy of app.asar named app-0.3.0-backup.asar.',
    '4. Copy all three files from this upgrade\'s resources folder into that existing resources folder. Allow app.asar to be replaced.',
    '5. Reopen the existing ChurchKit.exe. Check Settings > Updates for the current version.',
    '',
    'Keep the existing tools folder and other files in place. Your election, settings, transcripts and downloaded media stay in their usual locations.',
    '',
    'After this one-time upgrade, use Settings > Updates for small signed application updates.',
    'If this initial upgrade cannot start, close ChurchKit, remove the new app.asar, and rename app-0.3.0-backup.asar to app.asar. Then reopen ChurchKit.',
    '',
    'This package is for the ChurchKit 0.3.0 Windows x64 folder release with Electron 45.7.0. For another runtime, install the full Windows release.',
    '',
  ].join('\r\n');
  atomicWrite(path.join(output,'UPGRADE-INSTRUCTIONS.txt'),instructions);
  const proof={formatVersion:1,fromVersion:'0.3.0',toVersion:checked.version,baseRuntimeId:checked.baseRuntimeId,legacyExecutableSha256:LEGACY_EXE_SHA256,legacyApplicationSha256:LEGACY_ASAR_SHA256,files};
  atomicWrite(path.join(output,'MIGRATION.json'),JSON.stringify(proof,null,2)+'\n');
  return {output,version:checked.version,files,totalPayloadBytes:files.reduce((sum,file)=>sum+file.bytes,0)};
}

if(require.main===module)(async()=>{
  try {
    const options=parseArguments(process.argv.slice(2),['app-dir','output-dir','help','json']);
    if(options.help)console.log('Usage: node scripts/build-migration.cjs [--app-dir DIR] [--output-dir DIR]');
    else console.log(JSON.stringify(await buildMigration(options),null,2));
  }catch(error){console.error(error.stack||error.message);process.exitCode=1;}
})();
module.exports={buildMigration,MIGRATION_FILES,LEGACY_EXE_SHA256,LEGACY_ASAR_SHA256};
