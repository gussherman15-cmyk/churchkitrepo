/* Plain-text Bible imports. No imported markup is inserted into the document. */
(() => {
 'use strict';
 const MAX_SOURCE=32*1024*1024,MAX_VERSES=50000,MAX_VERSE_TEXT=20000,MAX_FILES=200;
 const CODES='GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL MAT MRK LUK JHN ACT ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI 2TI TIT PHM HEB JAS 1PE 2PE 1JN 2JN 3JN JUD REV'.split(' ');
 const EN=['Genesis','Exodus','Leviticus','Numbers','Deuteronomy','Joshua','Judges','Ruth','1 Samuel','2 Samuel','1 Kings','2 Kings','1 Chronicles','2 Chronicles','Ezra','Nehemiah','Esther','Job','Psalms','Proverbs','Ecclesiastes','Song of Solomon','Isaiah','Jeremiah','Lamentations','Ezekiel','Daniel','Hosea','Joel','Amos','Obadiah','Jonah','Micah','Nahum','Habakkuk','Zephaniah','Haggai','Zechariah','Malachi','Matthew','Mark','Luke','John','Acts','Romans','1 Corinthians','2 Corinthians','Galatians','Ephesians','Philippians','Colossians','1 Thessalonians','2 Thessalonians','1 Timothy','2 Timothy','Titus','Philemon','Hebrews','James','1 Peter','2 Peter','1 John','2 John','3 John','Jude','Revelation'];
 const RO=['Geneza','Exod','Levitic','Numeri','Deuteronom','Iosua','Judecători','Rut','1 Samuel','2 Samuel','1 Împărați','2 Împărați','1 Cronici','2 Cronici','Ezra','Neemia','Estera','Iov','Psalmi','Proverbe','Eclesiastul','Cântarea Cântărilor','Isaia','Ieremia','Plângerile lui Ieremia','Ezechiel','Daniel','Osea','Ioel','Amos','Obadia','Iona','Mica','Naum','Habacuc','Țefania','Hagai','Zaharia','Maleahi','Matei','Marcu','Luca','Ioan','Faptele Apostolilor','Romani','1 Corinteni','2 Corinteni','Galateni','Efeseni','Filipeni','Coloseni','1 Tesaloniceni','2 Tesaloniceni','1 Timotei','2 Timotei','Tit','Filimon','Evrei','Iacov','1 Petru','2 Petru','1 Ioan','2 Ioan','3 Ioan','Iuda','Apocalipsa'];
 const CHAPTERS=[50,40,27,36,34,24,21,4,31,24,22,25,29,36,10,13,10,42,150,31,12,8,66,52,5,48,12,14,3,9,1,4,7,3,3,3,2,14,4,28,16,24,21,28,16,16,13,6,6,4,4,5,3,6,4,3,1,13,5,5,3,5,1,1,1,22];
 const fail=message=>{throw new Error(message);};
 const own=(value,key)=>Object.prototype.hasOwnProperty.call(value,key);
 const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
 const norm=value=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
 const standardBooks=new Map();
 CODES.forEach((code,index)=>{for(const alias of [code,EN[index],RO[index]])standardBooks.set(norm(alias),index+1);});
 for(const [alias,book] of [['Psalm',19],['Song of Songs',22],['Canticles',22],['Revelations',66],['Luka',42],['Acts of the Apostles',44],['Obad',31],['Ezek',26],['Habbakuk',35],['1Kgs',11],['2Kgs',12],['1Chr',13],['2Chr',14],['1Thess',52],['2Thess',53],['1Pet',60],['2Pet',61]])standardBooks.set(norm(alias),book);
 function bookMap(options={}){
  const map=new Map(standardBooks);
  for(const row of options.books||[]){const id=Number(row.id);if(!Number.isInteger(id)||id<1||id>66)continue;for(const alias of [row.en,row.ro,...(row.aliases||[])])if(typeof alias==='string'&&alias)map.set(norm(alias),id);}
  for(const [key,name] of Object.entries(options.bookNames||{})){const id=Number(key);if(Number.isInteger(id)&&id>=1&&id<=66&&typeof name==='string')map.set(norm(name),id);}
  for(const [key,names] of Object.entries(options.bookAliases||{})){const id=Number(key);if(Number.isInteger(id)&&id>=1&&id<=66&&Array.isArray(names))for(const name of names)if(typeof name==='string')map.set(norm(name),id);}
  return map;
 }
 function bookID(value,map){
  if(typeof value==='number'||/^\d+$/.test(String(value??''))){const id=Number(value);if(Number.isInteger(id)&&id>=1&&id<=66)return id;}
  const id=map.get(norm(value));if(!id)fail(`Unknown Bible book: ${String(value??'(missing)').slice(0,80)}. Imports currently use the 66-book Bible.`);return id;
 }
 function language(value){
  let code=String(value??'').trim().replace(/_/g,'-');
  const aliases={eng:'en',english:'en',ron:'ro',rum:'ro',romanian:'ro','română':'ro',romana:'ro'};
  code=aliases[code.toLowerCase()]||code;
  if(!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(code)||code.length>40)return '';
  try{const canonical=Intl.getCanonicalLocales(code)[0]||'';return ['und','mul','zxx'].includes(canonical)?'':canonical;}catch{return '';}
 }
 function languageName(value){const code=language(value);if(!code)return 'Unknown language';try{return new Intl.DisplayNames(['en'],{type:'language'}).of(code)||code;}catch{return code;}}
 function entities(value){return String(value).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(whole,key)=>{
  if(key[0]==='#'){const point=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):parseInt(key.slice(1),10);return point>0&&point<=0x10ffff&&!(point>=0xd800&&point<=0xdfff)?String.fromCodePoint(point):'\ufffd';}
  return {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '}[key.toLowerCase()];
 });}
 function plain(value){
  if(typeof value!=='string')fail('Each verse needs plain-text content.');
  if(value.length>MAX_VERSE_TEXT*3)fail('A verse is too large to import.');
  const text=entities(value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ').replace(/<[^>]*>/g,' ')).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').replace(/\s+/g,' ').trim();
  if(text.length>MAX_VERSE_TEXT)fail('A verse is too large to import.');return text;
 }
 function infoText(value,max=160){return plain(typeof value==='string'?value:'').slice(0,max);}
 function number(value,label,max){if(!/^\d+$/.test(String(value??'')))fail(`Invalid ${label}: ${String(value??'(missing)').slice(0,30)}.`);const n=Number(value);if(!Number.isInteger(n)||n<1||n>max)fail(`Invalid ${label}: ${value}.`);return n;}
 function range(value){
  const match=String(value??'').trim().match(/^(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?$/);if(!match)fail(`Unsupported verse number: ${String(value??'(missing)').slice(0,30)}.`);
  const first=number(match[1],'verse number',200),last=match[2]?number(match[2],'verse number',200):first;if(last<first||last-first>20)fail('Invalid or excessively long verse range.');return [first,last];
 }
 function first(value,keys){for(const key of keys)if(own(value,key)&&value[key]!=null)return value[key];}
 function metadata(value={}){
  const nested=object(value.metadata)?value.metadata:{};
  const get=keys=>first(nested,keys)??first(value,keys);
  return {name:get(['name','title','translation_name','translationName','translation']),abbreviation:get(['abbreviation','abbr','shortname','short_name','translation_id']),language:get(['language','lang','language_code']),bookNames:get(['bookNames']),bookAliases:get(['bookAliases']),source:get(['source']),sourceUrl:get(['sourceUrl','source_url']),publisher:get(['publisher']),scope:get(['scope']),chapterCount:get(['chapterCount']),copyright:get(['copyright','license','licence']),attribution:get(['attribution'])};
 }
 function list(value,label){if(Array.isArray(value))return value.map((entry,index)=>[String(index+1),entry]);if(object(value))return Object.entries(value);fail(`The ${label} must be a list or a numbered object.`);}
 function collectJSON(value,options={}){
  if(object(value)&&value.format!=null&&(value.format!=='versecue-bible'||value.version!==1))fail('This Bible file uses an unsupported format or version. Use versecue-bible version 1.');
  const hints=object(value)?metadata(value):{},map=bookMap({...options,...aliases(hints)}),rows=[];
  function add(book,chapter,verse,text,lang,extra={}){if(rows.length>=MAX_VERSES)fail('The import contains too many verses.');rows.push({book:bookID(book,map),chapter,verse,text,language:lang,...(extra.verseStart!=null||extra.sourceVerse!=null?{verseStart:extra.verseStart??extra.sourceVerse}:{}),...(extra.verseEnd!=null?{verseEnd:extra.verseEnd}:{})});}
  function verses(entries,book,chapter){for(const [key,v] of list(entries,'verses')){
   if(typeof v==='string')add(book,chapter,key,v);
   else if(Array.isArray(v)&&v.length===5)add(v[1],v[2],v[3],v[4],v[0]);
   else if(Array.isArray(v)&&v.length===4)add(v[0],v[1],v[2],v[3]);
   else if(object(v))add(first(v,['book','book_id','bookId'])??book,first(v,['chapter','chapter_id','chapterNumber'])??chapter,first(v,['verse','verse_id','verseNumber','number'])??key,first(v,['text','content','value']),first(v,['language','lang']),v);
   else fail('A verse entry has an unsupported shape.');
  }}
  function chapters(entries,book){for(const [key,c] of list(entries,'chapters')){
   if(Array.isArray(c))verses(c,book,key);
   else if(object(c)){const n=first(c,['chapter','chapter_id','chapterNumber','number'])??key;verses(c.verses??c,book,n);}
   else fail('A chapter entry has an unsupported shape.');
  }}
  function books(entries){const all=list(entries,'books');for(const [key,b] of all){
   if(Array.isArray(b)){chapters(b,key);continue;}
   if(!object(b))fail('A book entry has an unsupported shape.');
   const id=first(b,['book','book_id','bookId','book_name','name','number','id'])??(Array.isArray(entries)&&entries.length!==66?undefined:key);
   chapters(b.chapters??b,bookID(id,map));
  }}
  if(Array.isArray(value)){
   if(value.length===0)fail('No Bible verses were found.');
   if(value.every(row=>Array.isArray(row)&&[4,5].includes(row.length)&&typeof row.at(-1)==='string')){
    for(const row of value){if(row.length===5)add(row[1],row[2],row[3],row[4],row[0]);else add(row[0],row[1],row[2],row[3]);}
   }else if(value.every(row=>object(row)&&first(row,['chapter','chapter_id','chapterNumber'])!=null&&first(row,['verse','verse_id','verseNumber'])!=null))verses(value,options.book,options.chapter);
   else books(value);
  }else if(object(value)){
   if(value.verses!=null)verses(value.verses,first(value,['book','book_id','bookId'])??options.book,first(value,['chapter','chapter_id','chapterNumber'])??options.chapter);
   else if(value.books!=null)books(value.books);
   else if(value.chapters!=null)chapters(value.chapters,first(value,['book','book_id','bookId','name'])??options.book);
   else books(value);
  }else fail('The JSON file must contain Bible books or verses.');
  return {hints,rows};
 }
 function inferredBook(name,map){const candidates=String(name??'').replace(/\.[^.]+$/,'').split(/[^a-z0-9]+/i);for(const candidate of candidates){const id=map.get(norm(candidate));if(id)return id;}return null;}
 function collectUSFM(text,options={}){
  const map=bookMap(options),rows=[],hints={};let book=inferredBook(options.filename,map),chapter=0,active=null,parts=[],skipping=null;
  const flush=()=>{if(active){rows.push({book,chapter,verse:active,text:parts.join('')});if(rows.length>MAX_VERSES)fail('The import contains too many verses.');}active=null;parts=[];};
  const markers=[];for(const match of text.matchAll(/\\(\+?[a-z][a-z0-9-]*|\*)(\*)?/gi)){markers.push(match);if(markers.length>1000000)fail('The USFM file contains too many markers.');}if(!markers.length)fail('No USFM markers were found.');
  for(let i=0;i<markers.length;i++){
   const token=markers[i],marker=token[1].replace(/^\+/,'').toLowerCase(),closing=!!token[2];let payload=text.slice(token.index+token[0].length,markers[i+1]?.index??text.length);if(!closing&&marker!=='*')payload=payload.replace(/^[ \t]+/,'');
   if(skipping){if(marker===skipping&&closing){skipping=null;if(active)parts.push(payload);}continue;}
   if(['f','fe','x','fig','va','vp','ca'].includes(marker)&&!closing){skipping=marker;continue;}
   if(marker==='id'&&!closing){flush();book=bookID(payload.trim().split(/\s/)[0],map);chapter=0;continue;}
   if(marker==='c'&&!closing){flush();chapter=number(payload.trim().split(/\s/)[0],'chapter number',200);continue;}
   if(marker==='v'&&!closing){flush();if(!book||!chapter)fail('A USFM verse is missing its book or chapter.');const verse=payload.match(/^([^\s]+)\s*([\s\S]*)$/);if(!verse)fail('A USFM verse is missing its number.');range(verse[1]);active=verse[1];parts.push(verse[2]);continue;}
   if(/^(h|toc[1-3]|toca[1-3]|imt\d*|is\d*|ip|ipi|im|imi|ipq|imq|ipr|iq\d*|ib|ili\d*|iot|io\d*|iex|imte\d*|ie|mt\d*|mte\d*|ms\d*|s\d*|sr|r|d|sp|cl|cp|cd|qa|qd|rem|sts|restore)$/.test(marker)||/-(?:s|e)$/.test(marker))continue;
   if(active){if(/^(p|m|q\d*|qm\d*|pi\d*|b|nb|pc|pr|li\d*|lim\d*|tr|tc\d*|th\d*)$/.test(marker))parts.push(' ');parts.push(payload.split('|')[0]);}
  }
  if(skipping)fail('The USFM file contains an unclosed note or alternate-number marker.');flush();return {hints,rows};
 }
 function xmlTokens(text){
  const result=[];let index=0;
  while(index<text.length){
   if(text[index]!=='<'){const end=text.indexOf('<',index);result.push({text:text.slice(index,end<0?text.length:end)});index=end<0?text.length:end;continue;}
   if(text.startsWith('<!--',index)){const end=text.indexOf('-->',index+4);if(end<0)fail('The USX file contains an unfinished comment.');index=end+3;continue;}
   if(text.startsWith('<![CDATA[',index)){const end=text.indexOf(']]>',index+9);if(end<0)fail('The USX file contains unfinished CDATA.');result.push({text:text.slice(index+9,end),cdata:true});index=end+3;continue;}
   if(text.startsWith('<?',index)){const end=text.indexOf('?>',index+2);if(end<0)fail('The XML declaration is unfinished.');index=end+2;continue;}
   if(text.startsWith('<!',index))fail('XML declarations and external entities are not supported.');
   let end=index+1,quote='';for(;end<text.length;end++){const char=text[end];if(quote){if(char===quote)quote='';}else if(char==='"'||char==="'")quote=char;else if(char==='>')break;if(end-index>100000)fail('A USX tag is excessively large.');}
   if(end===text.length)fail('The USX file contains an unfinished tag.');
   const tag=text.slice(index+1,end),match=tag.match(/^\s*(\/)?([a-z][a-z0-9_.:-]*)\b([\s\S]*?)\s*(\/)?\s*$/i);if(!match)fail('The USX file contains an invalid tag.');
   const attrs=Object.create(null);const attributes=match[3];for(const attr of attributes.matchAll(/([a-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)){const key=attr[1].toLowerCase();if(own(attrs,key))fail('A USX tag repeats an attribute.');attrs[key]=entities(attr[2]??attr[3]);}
   if(attributes.replace(/([a-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,'').trim())fail('A USX attribute is not quoted correctly.');
   result.push({name:match[2].split(':').at(-1).toLowerCase(),closing:!!match[1],selfClosing:!!match[4],attrs});index=end+1;
   if(result.length>1000000)fail('The USX file contains too many XML elements.');
  }return result;
 }
 function collectUSX(text,options={}){
  const map=bookMap(options),rows=[],stack=[];let book=inferredBook(options.filename,map),chapter=0,active=null,parts=[],root=false;
  const flush=()=>{if(active){rows.push({book,chapter,verse:active,text:parts.join('')});if(rows.length>MAX_VERSES)fail('The import contains too many verses.');}active=null;parts=[];};
  for(const token of xmlTokens(text)){
   if(token.text!=null){if(!stack.length&&token.text.trim())fail('The USX file contains text outside its document.');if(active&&!stack.some(item=>item.ignored))parts.push(token.cdata?token.text:entities(token.text));continue;}
   if(token.closing){const previous=stack.pop();if(!previous||previous.name!==token.name)fail('The USX file has mismatched XML tags.');if(token.name==='para'&&active)parts.push(' ');continue;}
   if(!root){if(token.name!=='usx')fail('This XML file is not a USX Bible book.');root=true;}else if(!stack.length)fail('The USX file contains more than one document.');
   const ignored=stack.some(item=>item.ignored)||['note','figure','script','style','optbreak'].includes(token.name)||(token.name==='para'&&/^(s\d*|ms\d*|mt\d*|mte\d*|h|toc\d*|cl|cp|r|d|sp|qa|qd|rem)$/.test(token.attrs.style||''))||(token.name==='char'&&/^(va|vp|ca)$/.test(token.attrs.style||''));
   if(!ignored){
    if(token.name==='book'){flush();book=bookID(token.attrs.code,map);chapter=0;}
    else if(token.name==='chapter'){flush();if(!token.attrs.eid)chapter=number(token.attrs.number,'chapter number',200);}
    else if(token.name==='verse'){flush();if(!token.attrs.eid){if(!book||!chapter)fail('A USX verse is missing its book or chapter.');range(token.attrs.number);active=token.attrs.number;}}
    else if(token.name==='para'&&active)parts.push(' ');
   }
   if(!token.selfClosing){stack.push({name:token.name,ignored});if(stack.length>64)fail('The USX file is nested too deeply.');}
  }
  if(!root||stack.length)fail('The USX document is incomplete.');flush();return {hints:{},rows};
 }
 function sourceText(value){if(typeof value!=='string')fail('Each imported file needs text content.');if(value.length>MAX_SOURCE)fail('The import is larger than 32 MB.');return value.replace(/^\ufeff/,'');}
 function aliases(raw={}){
  const result={bookNames:{},bookAliases:{}};
  const owners=new Map();
  for(const field of ['bookNames','bookAliases']){
   if(raw[field]==null)continue;
   if(!object(raw[field])||Object.keys(raw[field]).length>66)fail('Book names and aliases must use numbered book keys from 1 to 66.');
   for(const [key,value]of Object.entries(raw[field])){
    if(!/^(?:[1-9]|[1-5][0-9]|6[0-6])$/.test(key))fail('A book name or alias has an invalid book number.');
    const values=field==='bookNames'?[value]:value;
    if(!Array.isArray(values)||!values.length||values.length>24)fail('Use 1 to 24 aliases for each Bible book.');
    const clean=[];
    for(const name of values){if(typeof name!=='string'||!name.trim()||name.length>100||/[<>\u0000-\u001f\u007f]/.test(name))fail('Book names and aliases must be short plain text.');const item=name.normalize('NFC').replace(/\s+/g,' ').trim();if(!/[\p{L}]/u.test(item))fail('A book alias must contain a letter.');const normalized=norm(item);if(owners.has(normalized)&&owners.get(normalized)!==key)fail('A book name or alias refers to more than one book.');owners.set(normalized,key);if(!clean.includes(item))clean.push(item);}
    result[field][key]=field==='bookNames'?clean[0]:clean;
   }
  }
  return result;
 }
 function validate(translation,options={}){
  if(!object(translation)||!Array.isArray(translation.verses))fail('The import needs metadata and a verse list.');
  const raw=translation.metadata||{},chosenLanguage=language(options.language||raw.language);if(!chosenLanguage)fail('Choose a language for this translation, or include a valid language code such as en, ro, es, or zh-Hant in its metadata.');
  if(raw.language&&language(raw.language)!==chosenLanguage)fail('The selected language does not match the file metadata. Choose the file language before importing.');
  if(options.allowedLanguages&&(!options.allowedLanguages.includes(chosenLanguage)||(language(raw.language)&&!options.allowedLanguages.includes(language(raw.language)))) )fail('Choose an enabled Bible language for this translation.');
  const name=infoText(options.name??raw.name??'Imported Bible');if(!name)fail('Give this translation a name.');
  const abbreviation=infoText(options.abbreviation??raw.abbreviation??name.replace(/[^\p{L}\p{N}]/gu,'').slice(0,12),24);if(!abbreviation)fail('Give this translation an abbreviation.');
  if(translation.verses.length>MAX_VERSES)fail('The import contains too many verses.');
  const localized=aliases({...raw,...(options.bookNames?{bookNames:options.bookNames}:{}),...(options.bookAliases?{bookAliases:options.bookAliases}:{})});
  const verses=[],seen=new Set(),books=new Set(),chapters=new Set(),sequence=new Map(),map=bookMap({...options,...localized}),bridgeKeys=new Set();
  for(const source of translation.verses){
   if(!object(source))fail('A verse entry has an unsupported shape.');
   const rowLanguage=source.language==null?'':language(source.language);if(source.language!=null&&(!rowLanguage||rowLanguage!==chosenLanguage))fail('The file contains a different or mixed language. Import one translation at a time.');
   const book=bookID(source.book,map),chapter=number(source.chapter,'chapter number',CHAPTERS[book-1]),[start,end]=range(source.verse),text=plain(source.text);
   if(!text)fail(`Empty verse: ${EN[book-1]} ${chapter}:${start}.`);
   let bridgeStart=start,bridgeEnd=end;
   if(source.verseStart!=null||source.sourceVerse!=null||source.verseEnd!=null){
    bridgeStart=number(source.verseStart??source.sourceVerse,'combined verse start',200);bridgeEnd=number(source.verseEnd,'combined verse end',200);
    if(bridgeEnd<bridgeStart||bridgeEnd-bridgeStart>20||start<bridgeStart||end>bridgeEnd||(start!==end&&(start!==bridgeStart||end!==bridgeEnd)))fail('A combined verse range does not match its verse number.');
   }
   if(bridgeStart!==bridgeEnd)bridgeKeys.add(`${book}:${chapter}:${bridgeStart}:${bridgeEnd}`);
   for(let verse=start;verse<=end;verse++){
    if(verses.length>=MAX_VERSES)fail('The import contains too many verses.');
    const key=`${book}:${chapter}:${verse}`;if(seen.has(key))fail(`Duplicate verse: ${EN[book-1]} ${chapter}:${verse}.`);seen.add(key);books.add(book);chapters.add(`${book}:${chapter}`);
    const keyChapter=`${book}:${chapter}`;if(!sequence.has(keyChapter))sequence.set(keyChapter,[]);sequence.get(keyChapter).push(verse);
    verses.push({book,chapter,verse,text,...(bridgeStart!==bridgeEnd?{verseStart:bridgeStart,verseEnd:bridgeEnd}:{} )});
   }
  }
  if(!verses.length)fail('No Bible verses were found.');verses.sort((a,b)=>a.book-b.book||a.chapter-b.chapter||a.verse-b.verse);
  let gaps=0;for(const values of sequence.values())gaps+=Math.max(...values)-values.length;
  const bridges=bridgeKeys.size,partial=books.size!==66||chapters.size!==1189,warnings=[];
  if(partial)warnings.push(`Partial Bible: ${books.size} of 66 books and ${chapters.size} of 1,189 chapters. Only imported passages will be available.`);
  if(gaps)warnings.push(`${gaps} verse number${gaps===1?' is':'s are'} absent within imported chapters. Check the source’s numbering.`);
  if(bridges)warnings.push(`${bridges} combined verse range${bridges===1?' is':'s are'} indexed under each included verse number.`);
  const resultMetadata={name,abbreviation,language:chosenLanguage};
  for(const key of ['bookNames','bookAliases'])if(Object.keys(localized[key]).length)resultMetadata[key]=localized[key];
  if(!['en','ro'].includes(chosenLanguage.split('-')[0])&&!Object.keys(localized.bookNames).length&&!Object.keys(localized.bookAliases).length)warnings.push('Add bookNames or bookAliases to enable references using this language’s book names. Text search is available; spoken-number and navigation commands are currently English/Romanian only.');
  for(const key of ['source','copyright','attribution','publisher','scope']){const value=infoText(options[key]??raw[key],key==='publisher'?200:key==='scope'?40:2000);if(value)resultMetadata[key]=value;}
  const sourceUrl=options.sourceUrl??raw.sourceUrl;if(sourceUrl){let url;try{url=new URL(sourceUrl);}catch{fail('The translation source URL is invalid.');}if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.href.length>2000)fail('The translation source URL must be an HTTP or HTTPS address without credentials.');resultMetadata.sourceUrl=url.href;}
  const chapterCount=options.chapterCount??raw.chapterCount;if(chapterCount!=null){if(!Number.isInteger(chapterCount)||chapterCount<1||chapterCount>1189)fail('The source chapter count is invalid.');resultMetadata.chapterCount=chapterCount;}
  return {metadata:resultMetadata,verses,stats:{verses:verses.length,books:books.size,chapters:chapters.size,partial,gaps,bridges},warnings};
 }
 function parseJSON(value,options={}){
  if(typeof value==='string'){try{value=JSON.parse(sourceText(value));}catch(error){if(error instanceof SyntaxError)fail('The JSON file could not be read. Check that it contains valid JSON.');throw error;}}
  const collected=collectJSON(value,options);return validate({metadata:collected.hints,verses:collected.rows},options);
 }
 function parseFiles(files,options={}){
  if(!Array.isArray(files)||files.length===0)fail('Choose a Bible JSON, USX, or USFM file.');if(files.length>MAX_FILES)fail('Choose at most 200 Bible files at a time.');
  let total=0,rows=[],hints={};
  for(const file of files){
   if(!object(file))fail('An imported file is invalid.');const text=sourceText(file.text);total+=text.length;if(total>MAX_SOURCE)fail('The combined import is larger than 32 MB.');
   const trimmed=text.trim(),settings={...options,filename:String(file.name??'')};let parsed;
   if(/^[\[{]/.test(trimmed)){let value;try{value=JSON.parse(text);}catch{fail(`Could not read JSON in ${file.name||'the selected file'}.`);}parsed=collectJSON(value,settings);}
   else if(/^</.test(trimmed))parsed=collectUSX(text,settings);
   else if(/\\(?:id|c|v)\b/i.test(trimmed))parsed=collectUSFM(text,settings);
   else fail(`Unsupported Bible file: ${String(file.name??'selected file').slice(0,120)}. Choose JSON, USX, or USFM.`);
   for(const [key,value] of Object.entries(parsed.hints)){if(value!=null&&value!==''){if(key==='language'&&hints.language&&language(hints.language)!==language(value))fail('The selected files contain more than one language.');if(key==='bookNames'||key==='bookAliases'){hints[key]={...(hints[key]||{}),...value};}else if(!hints[key])hints[key]=value;}}
   rows.push(...parsed.rows);if(rows.length>MAX_VERSES)fail('The import contains too many verses.');
  }
  if(!hints.name)hints.name=String(files[0].name??'Imported Bible').replace(/\.[^.]+$/,'');
  return validate({metadata:hints,verses:rows},options);
 }
 function exportJSON(translation,options={}){const result=validate(translation,options);return JSON.stringify({format:'versecue-bible',version:1,metadata:result.metadata,verses:result.verses},null,2);}
 const api=Object.freeze({parseFiles,parseJSON,validate,exportJSON,bookID:(value,options)=>bookID(value,bookMap(options)),language,languageName,aliases,limits:Object.freeze({sourceCharacters:MAX_SOURCE,verses:MAX_VERSES,verseCharacters:MAX_VERSE_TEXT,files:MAX_FILES})});
 if(typeof module==='object'&&module.exports)module.exports=api;else globalThis.BibleImport=api;
})();

