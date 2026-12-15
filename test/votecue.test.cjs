'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const VoteCue=require('../public/votecue.js');

test('VoteCue imports original AGM sessions without new optional settings',()=>{
 const session=VoteCue.validateSession({sessionTitle:'AGM',sessionType:'election',membersPresent:100,thresholdPct:67,candidates:[{id:1743,name:'Anna',role:'Board',votes:67}],motionVotes:{For:4,Against:2,Abstain:1},wholePapers:0,auditLog:[{time:'12:30:00',action:'Started'}]});
 assert.equal(session.ballotNameSize,'auto');assert.equal(session.viewMode,'list');assert.equal(session.candidates[0].votes,67);assert.deepEqual(session.motionVotes,{For:4,Against:2,Abstain:1});assert.equal(session.auditLog[0].time,'12:30:00');
});
test('VoteCue normalizes unsafe and duplicate candidate identifiers without losing names',()=>{
 const session=VoteCue.validateSession({candidates:[{id:'1);alert(1)',name:'First',votes:0},{id:7,name:'Second',votes:1},{id:7,name:'Third',votes:2}]});
 assert.equal(new Set(session.candidates.map(c=>c.id)).size,3);assert.ok(session.candidates.every(c=>Number.isSafeInteger(c.id)&&c.id>0));assert.deepEqual(session.candidates.map(c=>c.name),['First','Second','Third']);
});
test('VoteCue rejects fractional, negative and invalid counts before restoration',()=>{
 for(const votes of [-1,2.5,NaN,Infinity,true,'oops'])assert.throws(()=>VoteCue.validateSession({candidates:[{name:'Anna',votes}]}),/whole number/);
 assert.throws(()=>VoteCue.validateSession({membersPresent:100,thresholdPct:0}),/threshold/);
 assert.throws(()=>VoteCue.validateSession({membersPresent:100,thresholdPct:101}),/threshold/);
});
test('VoteCue calculates inclusive decimal percentage boundaries exactly',()=>{
 assert.equal(VoteCue.thresholdFor(100,67),67);assert.equal(VoteCue.thresholdFor(250,64.4),161);assert.equal(VoteCue.thresholdFor(375,66.4),249);assert.equal(VoteCue.thresholdFor(101,67),68);assert.equal(VoteCue.thresholdFor(100,1e-7),1);
});
test('VoteCue print documents escape imported text and preserve custom ballot contents',()=>{
 const session=VoteCue.validateSession({sessionTitle:'<img src=x onerror=alert(1)>',churchName:'Church & friends',candidates:[{id:1,name:'<script>bad()</script>',role:'A "quoted" role',votes:20}],membersPresent:30,ballotCustomTitle:'My ballot',ballotCustomInstructions:'Do <not> interpret HTML.',ballotCustomFooter:'Footer & note',ballotNameSize:'large'});
 for(const kind of ['ballot','scrutineer','results']){const html=VoteCue.buildPrintDocument(kind,session);assert.ok(!html.includes('<script>bad()'));assert.ok(!html.includes('<img src=x'));assert.ok(html.includes('&lt;script&gt;bad()&lt;/script&gt;'));assert.ok(html.includes('Church &amp; friends'));}
 const ballot=VoteCue.buildPrintDocument('ballot',session);assert.ok(ballot.includes('My ballot'));assert.ok(ballot.includes('Do &lt;not&gt; interpret HTML.'));assert.ok(ballot.includes('Footer &amp; note'));assert.ok(ballot.includes('font-size:22pt'));
});
test('VoteCue rejects external and mismatched logo sources',()=>{
 assert.throws(()=>VoteCue.validateSession({logoDataUrl:'https://example.com/logo.png'}),/embedded/);
 assert.throws(()=>VoteCue.validateSession({logoDataUrl:'data:image/png;base64,aGVsbG8='}),/match its image format/);
 assert.throws(()=>VoteCue.validateSession({logoDataUrl:'data:image/svg+xml;base64,PHN2Zz4='}),/embedded/);
});

test('passing threshold is optional and older saved threshold percentages are preserved', () => {
 const blank=VoteCue.emptySession();
 assert.equal(blank.thresholdPct,null);
 assert.equal(VoteCue.validateSession({}).thresholdPct,null);
 assert.equal(VoteCue.validateSession({thresholdPct:''}).thresholdPct,null);
 assert.equal(VoteCue.validateSession({thresholdPct:null}).thresholdPct,null);
 assert.equal(VoteCue.validateSession({thresholdPct:67}).thresholdPct,67);
 assert.throws(()=>VoteCue.validateSession({thresholdPct:0}),/threshold/);
 const noThreshold=VoteCue.validateSession({sessionTitle:'AGM',membersPresent:30,candidates:[{id:1,name:'Anna',votes:15}]});
 const results=VoteCue.buildPrintDocument('results',noThreshold);
 assert.doesNotMatch(results,/<th>Threshold<\/th>/);
 assert.match(results,/No passing threshold was set/);
 const withThreshold=VoteCue.buildPrintDocument('results',{...noThreshold,thresholdPct:50});
 assert.match(withThreshold,/<th>Threshold<\/th>/);
});

test('attendance threshold generates only a non-blocking private controller warning', () => {
 const base = VoteCue.validateSession({membersPresent:100,candidates:[{name:'Anna',votes:50},{name:'Ben',votes:40}]});
 assert.equal(VoteCue.attendanceWarning(base),'');
 const atLimit = {...base,candidates:[{...base.candidates[0],votes:100}]};
 assert.match(VoteCue.attendanceWarning(atLimit),/Operator only.*equals.*members present/);
 const overLimit = {...base,candidates:[{...base.candidates[0],votes:105}]};
 assert.match(VoteCue.attendanceWarning(overLimit),/exceeds.*members present/);
 const multiChoice = {...base,candidates:[{...base.candidates[0],votes:70},{...base.candidates[1],votes:50}]};
 assert.match(VoteCue.attendanceWarning(multiChoice),/Multiple selections per voter may be expected/);
 const motion = {...base,sessionType:'motion',motionVotes:{For:60,Against:35,Abstain:5}};
 assert.match(VoteCue.attendanceWarning(motion),/100 motion votes equal/);
 assert.match(VoteCue.attendanceWarning({...motion,motionVotes:{For:60,Against:40,Abstain:5}}),/105 motion votes exceed/);
 assert.equal(VoteCue.attendanceWarning({...motion,membersPresent:0}), '');
 assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname,'..','public/votecue.css'),'utf8'),/vc-attendance-warning/);
});
