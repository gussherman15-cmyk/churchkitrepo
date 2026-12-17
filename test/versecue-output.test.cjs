'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
// Windows checkouts may contain CRLF across the two-line end marker.
const html=fs.readFileSync(require.resolve('../public/modules/versecue.html'),'utf8').replace(/\r\n/g,'\n');
const source=fs.readFileSync(require.resolve('../public/modules/versecue-bridge.js'),'utf8');
const start=html.indexOf('/* Local ProPresenter output, with one pending automatic passage. */');
const endMarker='window.ProPresenterControls=ProPresenterControls;\n})();';
const end=html.indexOf(endMarker,start);
assert.ok(start>=0&&end>start,'embedded scripture controller must be present');
const controlsSource=html.slice(start,end+endMarker.length);
function fixture({prepareSelection=async()=>({})}={}){
  let state={mode:'blank'}, sends=[], cleared=0;
  const makeNode=()=>({style:{},dataset:{},nextElementSibling:{},attributes:{},
    classList:{toggle(){}},append(){},replaceChildren(){},querySelector(){return null;},
    setAttribute(k,v){this.attributes[k]=v;},getAttribute(k){return this.attributes[k];}});
  const nodes=new Map(),node=key=>{if(!nodes.has(key))nodes.set(key,makeNode());return nodes.get(key);};
  const origin='http://127.0.0.1:47821';
  const host={getAudienceState:()=>state,showScripture:async value=>{sends.push(value);state={mode:'scripture',...value};return {output:state};},
    hideScripture:async()=>{cleared++;if(state.mode==='scripture')state={mode:'blank'};}};
  const pp={Client:class{async show(){throw Error('Legacy Message used');}async clear(){throw Error('Legacy Message used');}},
    normalizeConfig:value=>({...value,host:'127.0.0.1',port:1025,messageId:'',referenceToken:'Reference',verseToken:'Verse'})};
  const window={parent:{location:{origin},ChurchKitBridge:host,postMessage(){}},ProPresenterLink:pp,addEventListener(){}};
  const context={window,ProPresenterLink:pp,document:{querySelector:node,getElementById:id=>node('#'+id),
    createElement:makeNode,createTextNode:()=>({}),querySelectorAll:()=>[]},
    location:{origin},navigator:{userAgent:'Chrome/145'},console,setTimeout,clearTimeout};
  vm.createContext(context);vm.runInContext(controlsSource,context);vm.runInContext(source,context);
  window.ChurchKitVerseBridge.installTransport();
  const controls=new window.ProPresenterControls({prepareSelection});
  window.VerseCue={state:{proPresenter:controls}};
  return {controls,sends,get cleared(){return cleared;},setState(value){state=value;},
    async load(value){controls.load(await window.ChurchKitVerseBridge.mergeSettings(value));}};
}
const verse=(label,text)=>({label,text,possible:false,interim:false});
async function settle(controls){for(let i=0;i<100&&controls.busy;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(controls.busy,false);}
test('manual and automatic verses share the themed audience route without ProPresenter',async()=>{
  const f=fixture({prepareSelection:async selection=>({projectionLabel:selection.label,projectionText:'Styled '+selection.text})});
  await f.load({autoShow:true,outputMode:'bilingual',lastOutput:{label:'Old Message',text:'Old',config:{}}});
  assert.equal(f.controls.connected,true);assert.equal(f.controls.live,null);
  const first=verse('Psalm 91:1','First'),second=verse('John 3:16','Second');
  assert.equal(await f.controls.show(first),true);
  assert.equal(f.controls.considerAuto(second,f.controls.autoTicket()),true);await settle(f.controls);
  assert.deepEqual(JSON.parse(JSON.stringify(f.sends)),[{reference:'Psalm 91:1',text:'Styled First'},{reference:'John 3:16',text:'Styled Second'}]);
  assert.equal(f.controls.considerAuto(second,f.controls.autoTicket()),true);await settle(f.controls);assert.equal(f.sends.length,2);
  f.setState({mode:'results'});
  assert.equal(f.controls.considerAuto(second,f.controls.autoTicket()),true);await settle(f.controls);assert.equal(f.sends.length,3);
  assert.equal(await f.controls.clear(),true);assert.equal(f.cleared,1);assert.equal(f.controls.autoTicket(),null);
});
test('Hide cancels a pending auto passage and does not clear an election',async()=>{
  let release;
  const f=fixture({prepareSelection:()=>new Promise(resolve=>{release=resolve;})});
  await f.load({autoShow:true});
  f.setState({mode:'scripture',reference:'Old',text:'Old'});
  assert.equal(f.controls.considerAuto(verse('New','Verse'),f.controls.autoTicket()),true);
  await f.controls.clear();release({});await settle(f.controls);
  assert.equal(f.sends.length,0);assert.equal(f.cleared,1);assert.equal(f.controls.autoTicket(),null);
  f.setState({mode:'results'});assert.equal(await f.controls.clear(),false);assert.equal(f.cleared,1);
});
