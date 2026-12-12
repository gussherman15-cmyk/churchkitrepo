/* Commercial-use-aware online Bible downloads. Text is installed locally only when
 * the translation's published licence metadata permits commercial use. */
(function(root,factory){
 'use strict';
 const importer=typeof module==='object'&&module.exports?require('./bible-import.js'):root.BibleImport;
 const api=factory(importer);
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.ChurchKitBibleDownload=api;
})(typeof globalThis==='object'?globalThis:this,function(BibleImport){
 'use strict';
 const BASE='https://bible.helloao.org/api/';
 const CATALOG_URL=BASE+'available_translations.json';
 const CATALOG_LIMIT=8*1024*1024,DOWNLOAD_LIMIT=40*1024*1024;
 const CODES='GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL MAT MRK LUK JHN ACT ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI 2TI TIT PHM HEB JAS 1PE 2PE 1JN 2JN 3JN JUD REV'.split(' ');
 const BOOKS=new Map(CODES.map((code,i)=>[code,i+1]));
 const LANGUAGE_ALIASES=Object.freeze({
  eng:'en',ron:'ro',rum:'ro',spa:'es',fra:'fr',fre:'fr',deu:'de',ger:'de',
  por:'pt',ita:'it',nld:'nl',dut:'nl',rus:'ru',ukr:'uk',pol:'pl',ell:'el',
  gre:'el',tur:'tr',ara:'ar',arb:'ar',hin:'hi',ben:'bn',swe:'sv',fin:'fi',
  dan:'da',nor:'no',jpn:'ja',kor:'ko',zho:'zh',cmn:'zh',vie:'vi',ind:'id',
  ces:'cs',cze:'cs',hun:'hu',bul:'bg',hrv:'hr',srp:'sr',slk:'sk',slo:'sk'
 });
 const text=(value,max=2000)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max):'';
 const id=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value)?value:'';
 const cleanUrl=value=>{try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password&&url.href.length<=2000?url.href:'';}catch{return '';}};
 function language(code){const value=String(code||'').trim().toLowerCase();return BibleImport.language(LANGUAGE_ALIASES[value]||value);}
 function error(message){return new Error(message);}
 function eligible(row){
  return !!(row&&id(row.id)&&row.license?.commercialUse==='allowed'&&
   Array.isArray(row.availableFormats)&&row.availableFormats.includes('json')&&
   language(row.language)&&text(row.name||row.englishName,160)&&
   text(row.shortName||row.name,24)&&cleanUrl(row.licenseUrl));
 }
 function entry(row){
  const providerId=id(row.id),name=text(row.name||row.englishName,160);
  return {
   id:'ao-'+providerId,providerId,name,
   abbreviation:text(row.shortName||name,24),language:language(row.language),
   languageName:text(row.languageEnglishName||row.languageName,100),
   licenseUrl:cleanUrl(row.licenseUrl),
   licenseNotice:text(row.licenseNotice,2000),
   source:'AO Lab Free Use Bible API',
   sourceUrl:BASE+encodeURIComponent(providerId)+'/complete.simple.json',
   bookCount:Number.isInteger(row.numberOfBooks)?row.numberOfBooks:0,
   license:{commercialUse:'allowed',attribution:row.license?.attribution||'required',
    publicDomain:row.license?.publicDomain===true}
  };
 }
 function catalog(payload){
  if(!payload||!Array.isArray(payload.translations)||payload.translations.length>10000)
   throw error('The Bible catalog has an unsupported format.');
  const found=new Set();
  return payload.translations.filter(eligible).map(entry).filter(row=>{
   if(found.has(row.id))return false;found.add(row.id);return true;
  }).sort((a,b)=>a.name.localeCompare(b.name,'en'));
 }
 function parseComplete(payload,chosen){
  const version=payload?.translation,books=payload?.books;
  if(!version||!Array.isArray(books)||books.length>100||!chosen||!id(chosen.providerId)||
    version.id!==chosen.providerId)throw error('The downloaded Bible does not match the selected translation.');
  if(language(version.language)!==chosen.language)throw error('The downloaded Bible uses a different language.');
  if(version.license&&version.license.commercialUse!=='allowed')
   throw error('The publisher no longer permits this translation for commercial use.');
  const bookNames={},bookAliases={},verses=[],seenBooks=new Set(),aliasOwners=new Map();
  const normalizeAlias=value=>text(value,100).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  const alias=(number,value)=>{
   const name=text(value,100);
   if(!name||/[<>]/.test(name)||!/\p{L}/u.test(name))return '';
   const key=normalizeAlias(name);
   if(!key||aliasOwners.has(key)&&aliasOwners.get(key)!==number)return '';
   aliasOwners.set(key,number);return name;
  };
  for(const book of books){
   const number=BOOKS.get(String(book?.id||'').toUpperCase());
   if(!number)continue; // The current VerseCue index covers the 66-book canon.
   if(seenBooks.has(number)||!Array.isArray(book.chapters)||book.chapters.length>176)
    throw error('The Bible download contains duplicate or invalid books.');
   seenBooks.add(number);
   const primary=alias(number,book.commonName||book.name);
   if(primary)bookNames[number]=primary;
   const short=alias(number,book.shortName);
   if(short&&short!==primary)bookAliases[number]=[short];
   for(const part of book.chapters){
    const chapter=Number(part?.chapter?.number);
    if(!Number.isInteger(chapter)||chapter<1||chapter>176||!Array.isArray(part.chapter.content))
     throw error('The Bible download contains invalid chapter data.');
    for(const segment of part.chapter.content){
     if(segment?.type!=='verse')continue;
     const verse=Number(segment.number);
     if(!Number.isInteger(verse)||verse<1||verse>200||typeof segment.text!=='string')
      throw error('The Bible download contains an invalid verse.');
     if(!segment.text.trim())continue;
     verses.push({book:number,chapter,verse,text:segment.text});
     if(verses.length>50000)throw error('The Bible contains more verses than ChurchKit can index.');
    }
   }
  }
  if(!verses.length)throw error('No supported verses were found in the downloaded Bible.');
  const sourceUrl=BASE+encodeURIComponent(chosen.providerId)+'/complete.simple.json';
  const licenseUrl=cleanUrl(version.licenseUrl)||chosen.licenseUrl;
  const notice=text(version.licenseNotice||chosen.licenseNotice,2000);
  const metadata={
   name:text(version.name||chosen.name,160),abbreviation:text(version.shortName||chosen.abbreviation,24),
   language:chosen.language,source:'AO Lab Free Use Bible API',sourceUrl,
   attribution:notice||'Translation source and licence: '+licenseUrl,
   copyright:notice||'See the translation licence at '+licenseUrl,
   chapterCount:Math.min(1189,verses.reduce((set,row)=>set.add(row.book+':'+row.chapter),new Set()).size)
  };
  if(Object.keys(bookNames).length)metadata.bookNames=bookNames;
  if(Object.keys(bookAliases).length)metadata.bookAliases=bookAliases;
  const checked=BibleImport.validate({metadata,verses});
  return {...checked,metadata:{...checked.metadata,id:chosen.id,licenseUrl}};
 }
 async function fetchJson(url,options={}){
  const request=options.fetch||globalThis.fetch;
  if(typeof request!=='function')throw error('This device cannot access the online Bible library.');
  const response=await request(url,{
   method:'GET',headers:{Accept:'application/json'},credentials:'omit',
   cache:'no-store',redirect:'error',signal:options.signal
  });
  if(!response?.ok){
   const code=response?.status||'unknown';
   throw error('The Bible source returned HTTP '+code+'. Check your connection or import a Bible file.');
  }
  const max=options.maxBytes||DOWNLOAD_LIMIT;
  const total=Number(response.headers?.get?.('content-length'));
  if(Number.isFinite(total)&&total>max)
   throw error('This Bible download is too large. You can import a smaller Bible file.');
  let jsonText='',size=0;
  if(response.body?.getReader){
   const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
   try{
    for(;;){
     const part=await reader.read();
     if(part.done)break;
     size+=part.value.byteLength;
     if(size>max)throw error('The Bible download exceeded the safe size limit.');
     jsonText+=decoder.decode(part.value,{stream:true});
     options.onProgress?.({received:size,total:Number.isFinite(total)&&total>0?total:0});
    }
    jsonText+=decoder.decode();
   }finally{reader.releaseLock();}
  }else{
   jsonText=await response.text();
   size=new TextEncoder().encode(jsonText).length;
   if(size>max)throw error('The Bible download exceeded the safe size limit.');
   options.onProgress?.({received:size,total:size});
  }
  try{return JSON.parse(jsonText);}catch{throw error('The Bible source returned unreadable JSON. Try again or import a Bible file.');}
 }
 async function list(options={}){
  const payload=await fetchJson(CATALOG_URL,{...options,maxBytes:CATALOG_LIMIT});
  return catalog(payload);
 }
 async function download(selected,options={}){
  if(!selected||!id(selected.providerId)||selected.license?.commercialUse!=='allowed')
   throw error('Choose a translation approved for commercial use.');
  const result=await fetchJson(BASE+encodeURIComponent(selected.providerId)+'/complete.simple.json',options);
  return parseComplete(result,selected);
 }
 return Object.freeze({list,download,catalog,parseComplete,language,eligible,CATALOG_URL,DOWNLOAD_LIMIT});
});