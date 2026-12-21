'use strict';

// A CI test artifact, outside the Electron installer and signed-update flow.
// Start from a clean checkout and copy only the named build inputs and outputs.
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname,'..');
const destination = path.join(root,'dist','native-preview');
const profile = process.argv.includes('--release') ? 'release' : 'debug';
const bin = path.join(root,'native','target',profile);
const run = (file,args) => execFileSync(file,args,{cwd:root,encoding:'utf8',maxBuffer:48*1024*1024,windowsHide:true});

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Use Windows x64 to package the preview.');
if (fs.existsSync(destination)) throw Error('Use a fresh build directory for the preview.');
const sha = run('git',['rev-parse','HEAD']).trim();
const dirty = run('git',['diff','--name-only','HEAD']).trim();
if (dirty) throw Error('Build from a clean source tree. Modified files: ' + dirty);
fs.mkdirSync(destination,{recursive:true});
function copy(source, name) {
  const to = path.join(destination,name);
  fs.mkdirSync(path.dirname(to),{recursive:true});
  fs.copyFileSync(source,to,fs.constants.COPYFILE_EXCL);
}

const tracked = run('git',['ls-files','-z','public','server']).split('\0').filter(Boolean);
for (const file of [...tracked,'package.json','scripts/native-preview.cjs','native/worker.cjs',
     'LICENSE','THIRD-PARTY-NOTICES.md','docs/RUST-PREVIEW.md']) {
  copy(path.join(root,file),file);
}
for (const name of Object.keys(require('./song-ocr-assets.json').files)) {
  const file = path.join('public','song-ocr',name);
  copy(path.join(root,file),file);
}
copy(path.join(bin,'launcher.exe'),'ChurchKit Preview.exe');
for (const name of ['churchkit-preview.exe','churchkit-audio.exe']) {
  copy(path.join(bin,name),path.join('runtime',name));
}
copy(process.execPath,'runtime/node.exe');
const nodeLicense = ['LICENSE','LICENSE.txt'].map(name=>path.join(path.dirname(process.execPath),name)).find(file=>fs.existsSync(file));
if (!nodeLicense) throw Error('This build needs the licence from the matching official Node.js distribution.');
copy(nodeLicense,'runtime/Node-LICENSE.txt');

const manifest = JSON.parse(run('cargo',['metadata','--format-version','1','--locked','--manifest-path','native/Cargo.toml',
  '--filter-platform','x86_64-pc-windows-msvc']));
const notices = ['ChurchKit Windows preview ' + sha, 'Node.js ' + process.version + ' (runtime/Node-LICENSE.txt)',
  'Rust dependencies for the Windows build, including build-time dependencies.'];
for (const item of manifest.packages.filter(item=>item.source)) {
  const dir = path.dirname(item.manifest_path);
  const names = fs.readdirSync(dir,{withFileTypes:true}).filter(x=>x.isFile() &&
    /^(licen[cs]e|copying|notice|copyright|unlicense)([._-]|$)/i.test(x.name)).map(x=>x.name);
  notices.push('\n' + item.name + ' ' + item.version + ' · ' + (item.license || item.license_file || 'See package'),
    'https://crates.io/crates/' + item.name + '/' + item.version);
  for (const file of names) notices.push(file,fs.readFileSync(path.join(dir,file),'utf8'));
}
fs.writeFileSync(path.join(destination,'runtime','Rust-NOTICES.txt'),notices.join('\n'));
run('git',['archive','--format=zip','--output='+path.join(destination,'ChurchKit-source.zip'),sha]);
fs.writeFileSync(path.join(destination,'Read me.txt'),[
  'ChurchKit for Windows · Rust preview',
  'Extract the entire folder, then open ChurchKit Preview.exe. Windows x64 and WebView2 are required.',
  'Use AudioCue to choose a mixer input shared by broadcasting and offline VerseCue.',
  'This is an unsigned test build. Keep the installed version for services. Never import this ZIP as an update.',
  'Preview files are separate. See docs/RUST-PREVIEW.md for the limitations, test steps and build instructions.',
  'Source commit ' + sha + ' is in ChurchKit-source.zip. This build uses the ' + profile + ' Cargo profile.',
  'Third-party component notices are in runtime, server/vendor and THIRD-PARTY-NOTICES.md.'
].join('\r\n'));
console.log('Packaged the isolated Windows preview at commit ' + sha);
