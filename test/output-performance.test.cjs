'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const code = fs.readFileSync(path.join(__dirname, '..', 'public/output.js'), 'utf8');

function runOutput(search = '', pages = 1) {
  let now = 1000, nextTimer = 1;
  const timers = new Map(), calls = [], listeners = new Map(), classes = new Set();
  const stage = {style: {}}, viewport = {clientWidth: 1920, clientHeight: 1080};
  const fakeDate = class extends Date { static now() { return now; } };
  const emitter = { addEventListener(name, callback) { listeners.set(name, callback); }, close() {} };
  class EventSource {
    constructor(url) { assert.equal(url, '/api/output/events'); return emitter; }
  }
  const window = {
    addEventListener() {},
    ChurchKitScreenRenderer: {create() {
      return {render(value, options) { calls.push({id: value.id, mode: value.mode, animate: options.animate, page: options.page}); },
        whenReady: () => Promise.resolve(true), destroy() {}};
    }}
  };
  window.parent = window;
  const document = {getElementById(id) {
    return id === 'output' ? stage : id === 'output-viewport' ? viewport : null;
  }, documentElement: {classList: {add(name) { classes.add(name); }}}, hidden: false, addEventListener() {}};
  const context = {
    window, document, location: {search, origin: 'http://127.0.0.1:47821'}, URLSearchParams,
    Date: fakeDate, ResizeObserver: class {observe() {}}, EventSource,
    ChurchKitLayouts: {WIDTH: 1920, HEIGHT: 1080, pageCount: () => pages},
    setTimeout(callback, delay) {const id = nextTimer++; timers.set(id, {callback, delay}); return id;},
    clearTimeout(id) {timers.delete(id);}, fetch: () => Promise.reject(new Error('fetch not expected')),
  };
  vm.runInNewContext(code, context, {filename:'public/output.js'});
  const emit = (id, votes = 1) => {
    const snapshot = {id, mode:'results', layoutRevision:1, sessionTitle:'Election', membersPresent:10,
      candidates:[{id:'candidate-1',name:'Candidate',votes}]};
    listeners.get('output')({data:JSON.stringify(snapshot)});
  };
  const firePending = () => {
    const pending = [...timers].filter(([, value]) => value.delay <= 100);
    for (const [id, value] of pending) {
      if (!timers.has(id)) continue;
      timers.delete(id); now += value.delay; value.callback();
    }
  };
  return {emit, calls, classes, firePending, timers};
}

test('embedded output defaults to low power, paints updated votes once per burst and disables transition animation', () => {
  const output = runOutput();
  assert.equal(output.classes.has('low-power'), true);
  output.emit('initial', 10);
  assert.equal(output.calls.length, 2); // initial blank, then first live frame
  output.emit('change-1', 11);
  output.emit('change-2', 12);
  output.emit('change-3', 13);
  assert.equal(output.calls.length, 2, 'vote burst should not trigger multiple immediate reflows');
  output.firePending();
  assert.equal(output.calls.length, 3);
  assert.equal(output.calls[2].id, 'change-3', 'latest snapshot wins');
  assert.equal(output.calls[2].animate, false);
});

test('animated mode remains available by explicit query option', () => {
  const output = runOutput('?animate=1');
  assert.equal(output.classes.has('low-power'), false);
  output.emit('initial');
  output.emit('changed');
  assert.equal(output.calls.length, 3);
  assert.equal(output.calls[2].animate, true);
});

test('ProPresenter lite=1 can override the animation parameter', () => {
  const output = runOutput('?animate=1&lite=1');
  assert.equal(output.classes.has('low-power'), true);
  output.emit('initial');
  output.emit('changed');
  assert.equal(output.calls.length, 2);
  output.firePending();
  assert.equal(output.calls[2].animate, false);
});

test('fixed results page URLs pin the right page across vote updates without page-rotation timers', () => {
  const first = runOutput('?page=1', 3);
  const second = runOutput('?page=2', 3);
  first.emit('opening'); second.emit('opening');
  assert.equal(first.calls.at(-1).page, 0);
  assert.equal(second.calls.at(-1).page, 1);
  first.emit('updated', 25); second.emit('updated', 25);
  first.firePending(); second.firePending();
  assert.equal(first.calls.at(-1).page, 0);
  assert.equal(second.calls.at(-1).page, 1);
  assert.ok([...first.timers.values()].every(timer => timer.delay !== 10000), 'no page rotation timer in fixed mode');
  assert.ok([...second.timers.values()].every(timer => timer.delay !== 10000));
});
test('out-of-range fixed pages clamp to the last available results page', () => {
  const output = runOutput('?page=200', 2);
  output.emit('initial');
  assert.equal(output.calls.at(-1).page, 1);
});
