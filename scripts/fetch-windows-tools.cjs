'use strict';
// Run after npm ci. All sources and digests come from the checked-in manifest.
const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');const https=require('node:https');const {pipeline}=require('node:stream/promises');
const extract=require('extract-zip');
const directory=path.join(__dirname,'..','tools');const manifest=require('../tools/manifest.json');
async function sha(file){const h=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))h.update(chunk);return h.digest('hex');}
function get(url,depth=0){return new Promise((resolve,reject)=>{if(depth>8)return reject(new Error('Too many download redirects.'));const u=new URL(url);if(u.protocol!=='https:')return reject(new Error('Download requires HTTPS.'));const r=https.get(u,{headers:{'User-Agent':'ChurchKit-build/0.1.0'}},res=>{if(res.statusCode>=300&&res.statusCode<400&&res.headers.location){res.resume();get(new URL(res.headers.location,u).href,depth+1).then(resolve,reject);}else if(res.statusCode!==200){res.resume();reject(Object.assign(new Error('Download returned '+res.statusCode),{statusCode:res.statusCode}));}else resolve(res);});r.on('error',reject);r.setTimeout(120000,()=>r.destroy(new Error('Download timed out.')));});}
async function getWithRetry(url,{request=get,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
 const delays=[5000,15000];
 for(let attempt=0;;attempt++){
  try{return await request(url);}
  catch(error){
   if(attempt>=delays.length||![502,503,504].includes(error?.statusCode))throw error;
   await wait(delays[attempt]);
  }
 }
}
function findFiles(dir){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?findFiles(path.join(dir,e.name)):[path.join(dir,e.name)]);}
async function main(){
 fs.mkdirSync(directory,{recursive:true});
 for(const tool of manifest.tools){
  if((await Promise.all(tool.installedFiles.map(async f=>fs.existsSync(path.join(directory,f.name))&&await sha(path.join(directory,f.name))===f.sha256))).every(Boolean)){console.log(tool.name+': already verified');continue;}
  const work=fs.mkdtempSync(path.join(directory,'.download-'));
  try{const archive=path.join(work,tool.name);console.log('Downloading '+tool.name);await pipeline(await getWithRetry(tool.url),fs.createWriteStream(archive,{flags:'wx'}));if(await sha(archive)!==tool.sha256)throw new Error('Upstream checksum mismatch for '+tool.name);
   let files=[archive];if(archive.endsWith('.zip')){const unpack=path.join(work,'unpacked');await extract(archive,{dir:unpack});files=findFiles(unpack);}
   for(const spec of tool.installedFiles){const matches=files.filter(f=>path.basename(f)===spec.name);if(matches.length!==1)throw new Error('Cannot find unique '+spec.name);if(await sha(matches[0])!==spec.sha256)throw new Error('Executable checksum mismatch for '+spec.name);fs.copyFileSync(matches[0],path.join(directory,spec.name));console.log('Verified '+spec.name);}
  }finally{fs.rmSync(work,{recursive:true,force:true});}
 }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={getWithRetry};
