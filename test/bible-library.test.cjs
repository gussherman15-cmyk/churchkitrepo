'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const zlib = require('node:zlib');
const BibleImport = require('../public/modules/bible-import.js');
const {BibleLibrary, restoreInventory} = require('../public/modules/bible-library.js');
const html = fs.readFileSync(require.resolve('../public/modules/versecue.html'), 'utf8');
const books = JSON.parse(html.match(/<script id="books-data"[^>]*>([\s\S]*?)<\/script>/)[1]);
const worker = html.match(/<script id="worker-source"[^>]*>([\s\S]*?)<\/script>/)[1];
const context = {module:{exports:{}}, console, performance};
vm.runInNewContext(worker, context);
const {BibleEngine} = context.module.exports;
const plain = value => JSON.parse(JSON.stringify(value));
const translation = (language='es', extra={}) => ({
  metadata:{name:'Example translation',abbreviation:'EX',language,...extra},
  verses:[{book:43,chapter:3,verse:16,text:'Un texto de ejemplo para comprobar la importación.'}]
});
function storeFixture(records={}) {
  const data = new Map(Object.entries(records).map(([name, rows]) => [name,new Map(rows.map(row=>[row.id,structuredClone(row)]))]));
  const bucket = name => {if(!data.has(name))data.set(name,new Map());return data.get(name);};
  return {
    data,
    get:async (name,id)=>structuredClone(bucket(name).get(id)),
    all:async name=>structuredClone([...bucket(name).values()]),
    put:async (name,row)=>{bucket(name).set(row.id,structuredClone(row));},
    delete:async (name,id)=>{bucket(name).delete(id);},
    removeBible:async (id,value)=>{bucket('translations').delete(id);bucket('bibleDownloads').delete(id);bucket('settings').set('bible-library',{id:'bible-library',value:structuredClone(value)});}
  };
}

test('the shipped Bible bundle contains complete English only and no Romanian default or remote downloader',()=>{
  const data=JSON.parse(zlib.gunzipSync(Buffer.from(html.match(/<script id="bible-data"[^>]*>([^<]+)<\/script>/)[1],'base64')));
  assert.equal(data.length,31102);
  assert.ok(data.every(row=>row[0]==='en'));
  assert.equal(new Set(data.map(row=>row[1])).size,66);
  assert.doesNotMatch(html,/Cornilescu 1924|Wordproject|BibleDownload|bible-catalog-language|bible-active-ro/);
  assert.match(html,/\/modules\/bible-import\.js/);
  assert.match(html,/\/modules\/bible-library\.js/);
});

test('JSON language metadata and local book names survive a full export/import round trip',()=>{
  const source=translation('es',{bookNames:{'43':'Juan'},bookAliases:{'43':['Juan','Jn']},copyright:'Example owner',sourceUrl:'https://example.org/bible'});
  source.verses[0].book='Juan';
  const imported=BibleImport.parseJSON(JSON.stringify(source));
  assert.equal(imported.metadata.language,'es');
  assert.equal(imported.verses[0].book,43);
  assert.deepEqual(BibleImport.parseJSON(BibleImport.exportJSON(imported)),imported);
  assert.equal(imported.metadata.bookNames['43'],'Juan');
  assert.deepEqual(imported.metadata.bookAliases['43'],['Juan','Jn']);
});

test('language validation accepts scripts and regions, rejects mismatches and nonlanguages',()=>{
  assert.equal(BibleImport.language('FR-fr'),'fr-FR');
  assert.equal(BibleImport.language('zh-Hant'),'zh-Hant');
  assert.equal(BibleImport.language('Romanian'),'ro');
  for(const value of ['und','auto','x-private','constructor','en<script>','es-u-ca-gregory'])assert.equal(BibleImport.language(value),'');
  assert.throws(()=>BibleImport.validate(translation('es'),{language:'fr'}),/does not match/);
  assert.throws(()=>BibleImport.parseJSON({format:'versecue-bible',version:99,...translation('es')}),/unsupported format or version/);
  assert.match(BibleImport.validate(translation('es')).warnings.join(' '),/bookNames or bookAliases/);
});

test('all local formats validate duplicate verses, bounds, XML entities and unsafe aliases before installing',()=>{
  const duplicate=translation();duplicate.verses.push({...duplicate.verses[0]});assert.throws(()=>BibleImport.validate(duplicate),/Duplicate verse/);
  const bounds=translation();bounds.verses[0].chapter=200;assert.throws(()=>BibleImport.validate(bounds),/Invalid chapter/);
  for(const alias of ['<img src=x onerror=alert(1)>','abc\u0000def','x'.repeat(101)])assert.throws(()=>BibleImport.validate(translation('es',{bookAliases:{'43':[alias]}})),/plain text/);
  assert.throws(()=>BibleImport.validate(translation('es',{bookAliases:JSON.parse('{"__proto__":["oops"]}')})),/invalid book number/);
  assert.throws(()=>BibleImport.validate(translation('es',{bookAliases:{'42':['Shared'],'43':['Shared']}})),/more than one book/);
  assert.throws(()=>BibleImport.parseFiles([{name:'bad.usx',text:'<!DOCTYPE usx [<!ENTITY x SYSTEM "file:///etc/passwd">]><usx><book code="JHN"/><chapter number="3"/><verse number="16"/>&x;</usx>'}],{language:'es'}),/external entities/);
  const markup=translation();markup.verses[0].text='<script>alert(1)</script><b>Readable</b> text';
  assert.equal(BibleImport.validate(markup).verses[0].text,'Readable text');
});

test('USX and USFM imports work in a separately selected language and preserve combined verse ranges',()=>{
  const usx='<usx version="3.0"><book code="JHN"/><chapter number="3"/><para style="p"><verse number="16-17"/>Texte autorisé pour un exemple.</para></usx>';
  const usfm='\\id JHN\n\\c 3\n\\v 16-17 Texte autorisé pour un exemple.';
  for(const [name,text]of [['John.usx',usx],['John.usfm',usfm]]){
    const result=BibleImport.parseFiles([{name,text}],{language:'fr',name:'Example French'});
    assert.equal(result.metadata.language,'fr');assert.equal(result.verses.length,2);assert.equal(result.verses[1].verseEnd,17);
  }
});

test('migration retires the bundled Romanian selection and preserves imported Romanian Bibles and unrelated state',async()=>{
  const ro={...translation('ro',{name:'My Romanian Bible',abbreviation:'ROM'}),id:'import-ro'};ro.metadata.id=ro.id;
  const saved={installed:[ro.metadata],active:{ro:'builtin-ro-vdc',en:'builtin-en-kjv'}};
  const restored=restoreInventory(saved,[ro]);
  assert.deepEqual(restored.installed.map(row=>row.id),['builtin-en-kjv','import-ro']);
  assert.equal(restored.active.ro,null);
  assert.equal(restoreInventory({...saved,active:{...saved.active,ro:ro.id}},[ro]).active.ro,ro.id);
  const store=storeFixture({settings:[{id:'bible-library',value:saved},{id:'preferences',value:{language:'ro-RO'}}],translations:[ro],sessions:[{id:'session-1',segments:[]}],saved:[{id:'verse-1',text:'Kept'}]});
  const library=new BibleLibrary({store,books,document:null});await library.init();
  assert.equal((await library.loadActive()).length,1);
  assert.deepEqual(await store.get('settings','preferences'),{id:'preferences',value:{language:'ro-RO'}});
  assert.equal((await store.all('sessions')).length,1);assert.equal((await store.all('saved')).length,1);
  assert.equal((await store.all('translations')).length,1);
});

test('imports persist across library recreation and removing an active language does not reseed it',async()=>{
  const store=storeFixture({sessions:[{id:'session-1',segments:[]}],saved:[{id:'verse-1',text:'Kept'}]});
  const changes=[];let library=new BibleLibrary({store,books,document:null,onActivate:async rows=>changes.push(rows.map(row=>row.metadata.language))});await library.init();
  const installed=await library.install(translation('ro',{name:'My Romanian Bible',abbreviation:'ROM'}));
  assert.equal(library.active.ro,installed.id);assert.equal((await store.all('translations')).length,1);
  library=new BibleLibrary({store,books,document:null});await library.init();assert.equal(library.active.ro,installed.id);
  await library.remove(library.metadata(installed.id));
  assert.equal(library.active.ro,null);assert.equal((await store.all('translations')).length,0);
  library=new BibleLibrary({store,books,document:null});await library.init();assert.equal(library.active.ro,null);assert.deepEqual(library.activeLanguages(),['en']);
  assert.equal((await store.all('sessions')).length,1);assert.equal((await store.all('saved')).length,1);
  await library.activate('en',null);assert.deepEqual(await library.loadActive(),[]);
  library=new BibleLibrary({store,books,document:null});await library.init();assert.deepEqual(library.activeLanguages(),[]);assert.match(library.summary(),/No Bible selected/);
});

test('a failed write or index switch keeps the previous Bible selection recoverable',async()=>{
  const store=storeFixture(),library=new BibleLibrary({store,books,document:null});await library.init();
  const row=await library.install(translation('es',{bookNames:{'43':'Juan'}}));
  const old=library.active.es;library.onActivate=async()=>{throw new Error('Index failed');};
  await assert.rejects(library.activate('es',null),/Index failed/);assert.equal(library.active.es,old);
  await assert.rejects(library.remove(library.metadata(row.id)),/Index failed/);assert.ok(await store.get('translations',row.id));assert.equal(library.active.es,old);
});

test('unreadable user Bible data is deselected without silently replacing it or deleting it',async()=>{
  const row=translation('ro',{id:'import-ro',name:'Broken Romanian',abbreviation:'BRO'});row.id='import-ro';row.verses=[];
  const store=storeFixture({translations:[row],settings:[{id:'bible-library',value:{installed:[row.metadata],active:{en:null,ro:row.id}}}]});
  const library=new BibleLibrary({store,books,document:null});await library.init();
  assert.deepEqual(await library.loadActive({repairMissing:true}),[]);assert.equal(library.active.ro,null);assert.ok(await store.get('translations',row.id));assert.match(library.warning,/deselected/);
});

function engineFor(language,aliases={},text='Example imported verse text for matching.'){
  return new BibleEngine(books,[[language,43,3,16,text,'import-test']],{translations:[{id:'import-test',language,name:'Example',abbreviation:'EX',...aliases}],activeTranslations:{[language]:'import-test'}});
}
test('the worker indexes extra languages and resolves explicit numeric references with imported Unicode book aliases',()=>{
  for(const [language,name]of [['es','Juan'],['fr','Jean'],['ru','Иоанн'],['ar','يوحنا'],['ja','ヨハネ']]){
    const engine=engineFor(language,{bookNames:{'43':name},bookAliases:{'43':[name]}});
    const found=engine.search(name+' 3:16',language,20);assert.equal(found.results.length,1,language);assert.equal(found.results[0].lang,language);assert.equal(found.results[0].book,43);assert.equal(found.results[0].label,name+' 3:16');
    assert.equal(engine.match(name+' 3:16',language).references.length,1,language);
  }
  assert.equal(engineFor('es').references('Juan 3:16','es').length,0);
  const japanese=engineFor('ja',{bookNames:{'43':'ヨハネ'}},'これは検索用のサンプル文章です。');
  assert.equal(japanese.search('サンプル','ja').results[0].lang,'ja');
});

test('manual searches and navigation stay in the selected imported language and an empty index is usable',()=>{
  const engine=new BibleEngine(books,[['en',43,3,16,'English example words','builtin-en-kjv'],['fr',43,3,16,'Paroles françaises pour exemple','import-fr'],['fr',43,3,17,'Une autre phrase française','import-fr']],{translations:[{id:'import-fr',language:'fr',name:'French',abbreviation:'FR',bookNames:{'43':'Jean'},bookAliases:{'43':['Jean']}}],activeTranslations:{en:'builtin-en-kjv',fr:'import-fr'}});
  assert.deepEqual(plain(engine.search('Jean 3:16','all').results.map(row=>row.lang).sort()),['en','fr']);
  assert.equal(engine.search('françaises','fr').results[0].lang,'fr');
  assert.equal(engine.navigate({action:'next'},{book:43,chapter:3,verse:16,lang:'fr'}).results[0].verse,17);
  const empty=new BibleEngine(books,[],{translations:[],activeTranslations:{}});
  assert.equal(empty.stats().total,0);assert.equal(empty.search('John 3:16').results.length,0);assert.equal(empty.match('John 3:16').references.length,0);
});

test('localized book aliases cannot change a reference in a different selected Bible language',()=>{
  const engine=new BibleEngine(books,[
    ['en',20,3,5,'Proverbs English text','builtin-en-kjv'],
    ['en',21,3,5,'Ecclesiastes English text','builtin-en-kjv'],
    ['de',20,3,5,'Sprüche German text','import-de'],
    ['de',21,3,5,'Prediger German text','import-de']
  ],{translations:[{id:'import-de',language:'de',name:'German example',abbreviation:'DE',bookNames:{20:'Sprüche',21:'Prediger'},bookAliases:{21:['Pr']}}],activeTranslations:{en:'builtin-en-kjv',de:'import-de'}});
  assert.equal(engine.search('Pr 3:5','en').results[0].book,20);
  assert.equal(engine.match('Pr 3:5','en').references[0].book,20);
  assert.equal(engine.search('Pr 3:5','de').results[0].book,21);
  assert.equal(engine.match('Pr 3:5','de').references[0].book,21);
  assert.deepEqual(plain(engine.search('Pr 3:5','all').results.map(row=>[row.lang,row.book])),[['en',20],['de',21]]);
  // Unique imported names remain useful across languages when the reference
  // identifies the same book unambiguously.
  assert.deepEqual(plain(engine.search('Prediger 3:5','all').results.map(row=>[row.lang,row.book])),[['en',21],['de',21]]);
  assert.deepEqual(plain(engine.search('verse five in chapter three of Proverbs','all').results.map(row=>[row.lang,row.book,row.verse])),[['en',20,5],['de',20,5]]);
  assert.deepEqual(plain(engine.search('verse five in chapter three of Prediger','all').results.map(row=>[row.lang,row.book,row.verse])),[['en',21,5],['de',21,5]]);
});

test('ambiguous imported aliases resolve only in their own language and keep standard book mentions intact',()=>{
  const engine=new BibleEngine(books,[
    ['en',20,3,5,'Proverbs English text','builtin-en-kjv'],
    ['en',21,3,5,'Ecclesiastes English text','builtin-en-kjv'],
    ['de',21,3,5,'German example text','import-de'],
    ['fr',20,3,5,'French example text','import-fr']
  ],{translations:[
    {id:'import-de',language:'de',name:'German example',abbreviation:'DE',bookNames:{21:'Proverbs'},bookAliases:{21:['Shared name']}},
    {id:'import-fr',language:'fr',name:'French example',abbreviation:'FR',bookAliases:{20:['Shared name']}}
  ],activeTranslations:{en:'builtin-en-kjv',de:'import-de',fr:'import-fr'}});
  assert.equal(engine.references('Shared name 3:5','en').length,0);
  assert.equal(engine.references('Shared name 3:5','auto').length,0);
  assert.equal(engine.references('Shared name 3:5','de')[0].book,21);
  assert.equal(engine.references('Shared name 3:5','fr')[0].book,20);
  assert.deepEqual(plain(engine.search('Shared name 3:5','all').results.map(row=>[row.lang,row.book])),[['de',21],['fr',20]]);
  assert.equal(engine.references('chapter three verse five in Proverbs','en')[0].book,20);
  assert.equal(engine.highlightSpans('Proverbs','en')[0].book,20);
  assert.equal(engine.match('Proverbs','en').context.book,20);
  assert.equal(engine.references('Proverbs 3:5','de')[0].book,21);
});
