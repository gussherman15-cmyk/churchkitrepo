'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const Layouts = require('../public/screen-layouts.js');
const Renderer = require('../public/screen-renderer.js');

function change(element) {
  const library = Layouts.defaultLayouts(); library.results.elements = [element]; return library;
}
function textElement(patch = {}) {
  return {id: 'title', type: 'text', x: 100, y: 100, width: 800, height: 200, text: 'Sample text', ...patch};
}
function image(bytes = 16) {
  const data = Buffer.alloc(bytes); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(data);
  return 'data:image/png;base64,' + data.toString('base64');
}

test('the shared UMD model returns fresh, validated 1920 × 1080 defaults in Node and the browser', () => {
  const first = Layouts.defaultLayouts(), second = Layouts.defaultLayouts();
  assert.deepEqual(Layouts.validateLayouts(first), first); assert.equal(Layouts.WIDTH, 1920); assert.equal(Layouts.HEIGHT, 1080);
  first.results.elements[0].x = 200; assert.notEqual(first.results.elements[0].x, second.results.elements[0].x);
  const context = {window: {}, TextEncoder, Uint8Array, atob};
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/screen-layouts.js'), 'utf8'), context);
  assert.equal(context.window.ChurchKitLayouts.WIDTH, 1920);
  assert.deepEqual(JSON.parse(JSON.stringify(context.window.ChurchKitLayouts.defaultLayouts())), second);
});

test('all supported object types are sanitized without retaining unknown executable content', () => {
  const library = Layouts.defaultLayouts();
  library.results.elements = [
    textElement({text: '<img src=x onerror=alert(1)>', binding: 'sessionTitle', color: '#ABC', fontFamily: 'Aptos', html: '<script>bad()</script>'}),
    {id: 'image', type: 'image', x: 0, y: 0, width: 100, height: 100, src: image(), fit: 'cover'},
    {id: 'shape', type: 'shape', x: 50, y: 400, width: 500, height: 30, fill: '#123456', opacity: 0.4, radius: 15},
    {id: 'bars', type: 'bars', x: 600, y: 400, width: 1200, height: 500, columns: 1, pageSize: 8, showPercent: false, showRoles: true}
  ];
  library.script = 'do not retain';
  const result = Layouts.validateLayouts(library);
  assert.equal(result.results.elements[0].text, '<img src=x onerror=alert(1)>');
  assert.equal(result.results.elements[0].color, '#aabbcc'); assert.equal(result.results.elements[0].html, undefined);
  assert.equal(result.results.elements[1].fit, 'cover'); assert.equal(result.results.elements[2].opacity, 0.4);
  assert.equal(result.results.elements[3].pageSize, 8); assert.equal(result.script, undefined);
  assert.notEqual(result.results.elements[0], library.results.elements[0]);
});

test('objects must remain finite, bounded and uniquely identified within each screen', () => {
  for (const patch of [{x: -1}, {y: Infinity}, {width: NaN}, {height: 0}, {x: 1800, width: 200}, {y: 1000, height: 100}, {width: '800'}, {id: ''}, {id: '../path'}, {id: 'x'.repeat(65)}, {opacity: 1.1}, {hidden: 'false'}]) {
    assert.throws(() => Layouts.validateLayouts(change(textElement(patch))), Error, JSON.stringify(patch));
  }
  const duplicate = Layouts.defaultLayouts(); duplicate.results.elements = [textElement(), textElement()];
  assert.throws(() => Layouts.validateLayouts(duplicate), /unique ID/);
  const edge = Layouts.validateLayouts(change(textElement({x: 0, y: 0, width: 1920, height: 1080})));
  assert.equal(edge.results.elements[0].width, 1920);
  assert.equal(Layouts.validateLayouts(change({id: 'accent', type: 'shape', x: 0, y: 0, width: 80, height: 3, radius: 24})).results.elements[0].radius, 24, 'CSS clamps rounded corners when a shape is resized');
});

test('font, binding, colour and image allowlists reject CSS, URLs, SVG and unsupported fields', () => {
  for (const patch of [{fontFamily: 'url(https://example.test/font)'}, {fontSize: 241}, {fontWeight: '900'}, {color: 'red; background:url(https://example.test)'}, {color: '#11223344'}, {binding: 'auditLog'}, {align: 'justify'}, {verticalAlign: 'stretch'}, {text: 'bad\u0000text'}]) {
    assert.throws(() => Layouts.validateLayouts(change(textElement(patch))), Error, JSON.stringify(patch));
  }
  for (const src of ['https://example.test/image.png', 'file:///secret.png', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'data:image/png;base64,PHN2Zz48L3N2Zz4=', 'data:image/png;base64,%%%']) {
    assert.throws(() => Layouts.validateLayouts(change({id: 'image', type: 'image', x: 0, y: 0, width: 100, height: 100, src})), /image|format/);
  }
  assert.throws(() => Layouts.validateLayouts(change({id: 'image', type: 'image', x: 0, y: 0, width: 100, height: 100, binding: 'url'})), /binding/);
});

test('per-image and encoded library size limits are enforced without accepting an oversized request', () => {
  const shape = {id: 'image', type: 'image', x: 0, y: 0, width: 100, height: 100};
  assert.throws(() => Layouts.validateLayouts(change({...shape, src: image(Layouts.MAX_IMAGE_BYTES + 1)})), /3 MB/);
  const library = Layouts.defaultLayouts(), src = image(Layouts.MAX_IMAGE_BYTES);
  library.results.elements = [{...shape, src}];
  assert.equal(Layouts.validateLayouts(library).results.elements[0].src, src, 'one image at the limit is accepted');
  for (const mode of Layouts.MODES) library[mode].elements = [{...shape, src}];
  assert.ok(Buffer.byteLength(JSON.stringify(library)) > Layouts.MAX_LIBRARY_BYTES);
  assert.throws(() => Layouts.validateLayouts(library), /12 MB/);
});

test('object count, text length and bar page controls have explicit limits', () => {
  const library = Layouts.defaultLayouts(); library.results.elements = Array.from({length: 41}, (_, index) => textElement({id: 'text-' + index}));
  assert.throws(() => Layouts.validateLayouts(library), /40 objects/);
  assert.throws(() => Layouts.validateLayouts(change(textElement({text: 'x'.repeat(12001)}))), /12000/);
  for (const patch of [{pageSize: 0}, {pageSize: 15}, {pageSize: 2.5}, {columns: 3}, {showRoles: 1}]) {
    assert.throws(() => Layouts.validateLayouts(change({id: 'bars', type: 'bars', x: 0, y: 0, width: 1000, height: 600, ...patch})), Error);
  }
  for (const pageSize of [12, 13, 14]) {
    const accepted = Layouts.validateLayouts(change({id: 'bars', type: 'bars', x: 0, y: 0, width: 1000, height: 600, pageSize}));
    assert.equal(accepted.results.elements[0].pageSize, pageSize);
  }
});

test('multiple bar objects, hidden objects and PNG export agree on deterministic page counts', () => {
  const library = Layouts.defaultLayouts(), layout = library.results;
  const boundary = {...Layouts.sampleSnapshot('results'), candidates: Array.from({length: 14}, (_, id) => ({id, name: 'Candidate ' + id, votes: id}))};
  assert.equal(Layouts.pageSizeForLayout(layout), 14);
  assert.equal(Layouts.pageCount(boundary, layout), 1);
  assert.equal(Renderer.pageCount(boundary, layout), 1);
  boundary.candidates.push({id: 14, name: 'Candidate 14', votes: 14});
  assert.equal(Layouts.pageCount(boundary, layout), 2);
  assert.equal(Renderer.pageCount(boundary, layout), 2);
  const bars = layout.elements.find(value => value.type === 'bars'); bars.pageSize = 8;
  layout.elements.push({...bars, id: 'second-bars', pageSize: 5});
  const snapshot = {...Layouts.sampleSnapshot('results'), candidates: Array.from({length: 13}, (_, id) => ({id, name: 'Candidate ' + id, votes: id}))};
  assert.equal(Layouts.pageSizeForLayout(layout), 5); assert.equal(Layouts.pageCount(snapshot, layout), 3);
  assert.equal(Renderer.pageCount(snapshot, layout), 3);
  layout.elements.at(-1).hidden = true;
  assert.equal(Layouts.pageCount(snapshot, layout), 2);
  bars.opacity = 0; assert.equal(Layouts.pageCount(snapshot, layout), 1);
  assert.equal(Layouts.pageCount({...snapshot, mode: 'counting'}, layout), 1);
});

test('sample counting and scripture screens do not carry candidate tallies', () => {
  const counting = Layouts.sampleSnapshot('counting'), scripture = Layouts.sampleSnapshot('scripture');
  assert.equal(counting.candidates, undefined); assert.equal(counting.threshold, undefined);
  assert.equal(scripture.candidates, undefined); assert.ok(scripture.text); assert.ok(scripture.reference);
  assert.deepEqual(Layouts.sampleSnapshot('blank'), {mode: 'blank', id: 'sample-blank'});
  assert.throws(() => Layouts.sampleSnapshot('unknown'), /Choose results/);
});

test('transparent screen backgrounds survive validation without changing existing opaque layouts', () => {
  const layouts = Layouts.defaultLayouts();
  assert.equal(layouts.results.background, '#000000');
  for (const mode of Layouts.MODES) layouts[mode].background = 'transparent';
  const validated = Layouts.validateLayouts(layouts);
  for (const mode of Layouts.MODES) assert.equal(validated[mode].background, 'transparent');
  layouts.counting.background = 'rgba(0,0,0,0)';
  assert.throws(() => Layouts.validateLayouts(layouts), /colour|color|hex/i);
});

test('new layouts use black backgrounds, Kumbh Sans, and leader-relative vote scaling by default', () => {
  const library = Layouts.defaultLayouts();
  for (const mode of Layouts.MODES) {
    assert.equal(library[mode].background, '#000000');
    for (const item of library[mode].elements) {
      if (item.type === 'text' || item.type === 'bars') assert.equal(item.fontFamily, 'Kumbh Sans');
    }
  }
  assert.ok(Layouts.FONT_FAMILIES.includes('Kumbh Sans'));
  assert.equal(library.results.elements.find(item => item.type === 'bars').scaleMode, 'leader');
});
test('vote bar scaling supports leader and turnout comparisons, and validates the selected mode', () => {
  const library = Layouts.defaultLayouts(), bars = library.results.elements.find(item => item.type === 'bars');
  bars.scaleMode = 'turnout';
  assert.equal(Layouts.validateLayouts(library).results.elements.find(item => item.type === 'bars').scaleMode, 'turnout');
  bars.scaleMode = 'leader';
  assert.equal(Layouts.validateLayouts(library).results.elements.find(item => item.type === 'bars').scaleMode, 'leader');
  delete bars.scaleMode;
  assert.equal(Layouts.validateLayouts(library).results.elements.find(item => item.type === 'bars').scaleMode, 'leader');
  bars.scaleMode = 'unknown';
  assert.throws(() => Layouts.validateLayouts(library), /bar scaling/);
});

test('vote scale uses the global leader across pages, and handles ties and zero votes', () => {
  assert.equal(Layouts.barScaleMaximum([80,40,10],120,'leader'),80);
  assert.equal(Layouts.barScaleMaximum([80,80,10],120,'leader'),80);
  assert.equal(Layouts.barScaleMaximum([80,40,10],120,'turnout'),120);
  assert.equal(Layouts.barScaleMaximum([80,40],0,'turnout'),80);
  assert.equal(Layouts.barScaleMaximum([0,0],120,'leader'),1);
  const votes=Array.from({length:21},(_,i)=>i===20?150:i);
  assert.equal(Layouts.barScaleMaximum(votes,180,'leader'),150);
});
test('Kumbh Sans is included locally with its separate font licence', () => {
  const path=require('node:path');
  assert.ok(fs.statSync(path.join(__dirname,'..','public/fonts/KumbhSans-variable.ttf')).size>40000);
  assert.match(fs.readFileSync(path.join(__dirname,'..','public/fonts/OFL-KumbhSans.txt'),'utf8'),/SIL OPEN FONT LICENSE Version 1[.]1/);
  assert.match(fs.readFileSync(path.join(__dirname,'..','public/screen-renderer.css'),'utf8'),/@font-face/);
});

test('leading, regular, track and threshold bar colours can be chosen separately', () => {
 const layouts=Layouts.defaultLayouts(), bars=layouts.results.elements.find(item=>item.type==='bars');
 bars.barColor='#123456';bars.leaderColor='#abcdef';bars.reachedColor='#fedcba';bars.trackColor='#222222';
 const accepted=Layouts.validateLayouts(layouts).results.elements.find(item=>item.type==='bars');
 assert.equal(accepted.barColor,'#123456');
 assert.equal(accepted.leaderColor,'#abcdef');
 assert.equal(accepted.reachedColor,'#fedcba');
 assert.equal(accepted.trackColor,'#222222');
 bars.leaderColor='purple';
 assert.throws(()=>Layouts.validateLayouts(layouts),/colour/);
 delete bars.leaderColor;
 assert.equal(Layouts.validateLayouts(layouts).results.elements.find(item=>item.type==='bars').leaderColor,'#fedcba','legacy layouts inherit the selected threshold colour');
});
