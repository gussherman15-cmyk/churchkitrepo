'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {parseRepository,createGitHubClient}=require('../updater/github.cjs');
const repo='example/ChurchKit',filename='ChurchKit-0.4.1.churchkit-update';
const assetURL='https://github.com/'+repo+'/releases/download/v0.4.1/'+filename;
function release(patch={}){return{tag_name:'v0.4.1',draft:false,prerelease:false,body:'A readable update.',assets:[{name:filename,state:'uploaded',size:200,browser_download_url:assetURL}],...patch};}
function json(value){return new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json'}});}

test('update repositories accept only GitHub owner/repository names or public GitHub URLs',()=>{
 assert.equal(parseRepository(' https://github.com/example/ChurchKit.git '),repo);
 assert.equal(parseRepository(repo),repo);assert.equal(parseRepository(''),'');
 for(const value of ['https://evil.example/a/b','http://github.com/a/b','https://user:password@github.com/a/b','a/b/../../secret','a/b?token=secret','https://github.com/a/b/releases'])assert.throws(()=>parseRepository(value));
});
test('GitHub check selects one version-matched asset without executing or trusting its contents',async()=>{
 const calls=[];const client=createGitHubClient({fetchImpl:async(url,options)=>{calls.push({url,options});return json(release());}});
 const found=await client.check(repo,'0.4.0');assert.equal(found.status,'available');assert.equal(found.asset.filename,filename);assert.equal(calls.length,1);assert.match(calls[0].url,/api\.github\.com\/repos\/example\/ChurchKit\/releases\/latest$/);assert.equal(calls[0].options.redirect,'manual');
 assert.equal((await client.check(repo,'0.4.1')).status,'current');
});
test('GitHub rejects drafts, mismatched assets, unsupported versions and cross-repository URLs',async()=>{
 for(const payload of [release({draft:true}),release({prerelease:true}),release({tag_name:'feature/branch'}),release({assets:[]}),release({assets:[{name:filename,state:'uploaded',size:200,browser_download_url:assetURL.replace('example/ChurchKit','attacker/ChurchKit')}]})]){
  const client=createGitHubClient({fetchImpl:async()=>json(payload)});await assert.rejects(client.check(repo,'0.4.0'));
 }
});
test('update download permits GitHub asset CDN redirects and enforces the exact byte count',async()=>{
 const calls=[];const client=createGitHubClient({fetchImpl:async url=>{calls.push(url);if(url.includes('api.github.com'))return json(release());if(url===assetURL)return new Response(null,{status:302,headers:{Location:'https://release-assets.githubusercontent.com/test/payload?token=ephemeral'}});return new Response(Buffer.alloc(200,7));}});
 const found=await client.check(repo,'0.4.0');const downloaded=await client.download(found);assert.equal(downloaded.buffer.length,200);assert.equal(downloaded.filename,filename);assert.equal(calls.length,3);
 const truncated=createGitHubClient({fetchImpl:async()=>new Response(Buffer.alloc(199))});await assert.rejects(truncated.download(found),{code:'UPDATE_SIZE'});
});
test('update downloads reject unapproved redirects, HTTPS downgrades and oversized responses',async()=>{
 const info=await createGitHubClient({fetchImpl:async()=>json(release())}).check(repo,'0.4.0');
 for(const location of ['https://evil.example/update','http://github.com/test','https://127.0.0.1/update']){const client=createGitHubClient({fetchImpl:async()=>new Response(null,{status:302,headers:{Location:location}})});await assert.rejects(client.download(info),{code:'UPDATE_HOST'});}
 const large=createGitHubClient({fetchImpl:async()=>new Response(Buffer.alloc(201))});await assert.rejects(large.download(info),{code:'UPDATE_SIZE'});
});
test('unpublished releases and rate limits are surfaced without claiming the app is current',async()=>{
 for(const [status,code]of [[404,'UPDATE_NOT_FOUND'],[403,'UPDATE_RATE_LIMIT'],[429,'UPDATE_RATE_LIMIT']]){const client=createGitHubClient({fetchImpl:async()=>new Response(null,{status})});await assert.rejects(client.check(repo,'0.4.0'),{code});}
});
