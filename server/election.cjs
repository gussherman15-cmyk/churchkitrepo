'use strict';
const {randomUUID} = require('node:crypto');
function text(v, max=200) { return String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').slice(0,max); }
function integer(v,name,max=1000000) { const n=Number(v); if(!Number.isSafeInteger(n)||n<0||n>max) throw new Error(name+' must be a whole number between 0 and '+max+'.'); return n; }
function imageData(v) { if(!v) return ''; if(typeof v!=='string'||v.length>4000000||!/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(v)) throw new Error('Logos must be PNG, JPEG or WebP images under 3 MB.'); return v; }
function thresholdFor(members,percentage) {
  const [mantissa,exponent='0']=String(percentage).toLowerCase().split('e');
  const fraction=(mantissa.split('.')[1]||'').length;
  const digits=BigInt(mantissa.replace('.',''));
  const scale=fraction-Number(exponent)+2;
  const numerator=BigInt(members)*digits*(scale<0?10n**BigInt(-scale):1n);
  const denominator=scale>0?10n**BigInt(scale):1n;
  return Number((numerator+denominator-1n)/denominator);
}
function emptySession() { return {version:1,sessionTitle:'',sessionType:'election',membersPresent:0,thresholdPct:null,candidateOrder:'default',churchName:'',candidates:[],motionVotes:{For:0,Against:0,Abstain:0},wholePapers:0,auditLog:[],logoDataUrl:'',ballotLogoDataUrl:'',ballotLetterheadDataUrl:'',ballotNameSize:'auto',viewMode:'list',sessionStartTime:null}; }
function validateSession(input) {
  if(!input||typeof input!=='object'||Array.isArray(input)) throw new Error('Invalid election session.');
  const s=emptySession();
  if(!['election','motion'].includes(input.sessionType||'election')) throw new Error('Invalid vote type.');
  s.sessionType=input.sessionType||'election';
  s.sessionTitle=text(input.sessionTitle,300); s.churchName=text(input.churchName,300);
  s.membersPresent=integer(input.membersPresent||0,'Members present');
  if(input.thresholdPct == null || input.thresholdPct === '') s.thresholdPct=null;
  else {
    if(typeof input.thresholdPct !== 'number' && typeof input.thresholdPct !== 'string') throw new Error('Threshold must be a number or left blank.');
    const pct=Number(input.thresholdPct);
    if(!Number.isFinite(pct)||pct<=0||pct>100) throw new Error('Threshold must be greater than 0 and no more than 100%.');
    s.thresholdPct=pct;
  }
  s.candidateOrder=['default','alpha','leading'].includes(input.candidateOrder)?input.candidateOrder:'default';
  if(!Array.isArray(input.candidates)||input.candidates.length>200) throw new Error('Use up to 200 candidates.');
  const ids=new Set();
  s.candidates=input.candidates.map((c,i)=>{
    if(!c||!String(c.name||'').trim()) throw new Error('Every candidate needs a name.');
    // Numeric IDs are needed by the imported controller's inline controls.
    const id=Number.isSafeInteger(c.id)&&c.id>0?c.id:Date.now()+i;
    if(ids.has(id)) throw new Error('Candidate IDs must be unique.'); ids.add(id);
    return {id,name:text(c.name),role:text(c.role),votes:integer(c.votes||0,'Candidate votes')};
  });
  for(const side of ['For','Against','Abstain']) s.motionVotes[side]=integer(input.motionVotes?.[side]||0,side+' votes');
  s.wholePapers=integer(input.wholePapers||0,'No-vote papers');
  if(input.auditLog&&!Array.isArray(input.auditLog)) throw new Error('Invalid audit log.');
  s.auditLog=(input.auditLog||[]).slice(-20000).map(a=>({time:text(a.time,128),action:text(a.action,1500),...(a.timestamp?{timestamp:text(a.timestamp,128)}:{})}));
  for(const key of ['logoDataUrl','ballotLogoDataUrl','ballotLetterheadDataUrl']) s[key]=imageData(input[key]);
  for(const key of ['ballotCustomTitle','ballotCustomDate','ballotCustomInstructions','ballotCustomFooter']) s[key]=text(input[key],key==='ballotCustomInstructions'?4000:key==='ballotCustomFooter'?500:key==='ballotCustomDate'?200:300);
  s.ballotNameSize=['auto','large','medium','small'].includes(input.ballotNameSize)?input.ballotNameSize:'auto';
  s.viewMode=['list','grid'].includes(input.viewMode)?input.viewMode:'list';
  s.sessionStartTime=input.sessionStartTime&&!Number.isNaN(Date.parse(input.sessionStartTime))?new Date(input.sessionStartTime).toISOString():null;
  s.savedAt=new Date().toISOString();
  return s;
}
function validateForPublication(s) {
  if(!s.sessionTitle.trim()) throw new Error('Enter a session title before showing counting.');
  if(s.membersPresent<1) throw new Error('Enter the number of members present before showing counting.');
  if(s.sessionType==='election') {
    if(!s.candidates.length) throw new Error('Add at least one candidate before showing counting.');
    for(const c of s.candidates) if(c.votes+s.wholePapers>s.membersPresent) throw new Error(c.name+': votes plus whole no-vote papers exceed the members present. Check the tally.');
  } else if(Object.values(s.motionVotes).reduce((a,b)=>a+b,0)>s.membersPresent) throw new Error('Motion votes exceed the members present. Check the tally.');
}
function publicSnapshot(s, mode='results') {
  if(!['results','counting','blank'].includes(mode)) throw new Error('Invalid output mode.');
  if(mode==='blank') return {mode,id:randomUUID(),publishedAt:new Date().toISOString()};
  const base={mode,id:randomUUID(),sessionTitle:s.sessionTitle,churchName:s.churchName,logoDataUrl:s.logoDataUrl,publishedAt:new Date().toISOString()};
  // No candidate or vote data leaves the private API while counting.
  if(mode==='counting') return base;
  validateForPublication(s);
  const candidates=s.sessionType==='motion'?['For','Against','Abstain'].map(name=>({id:name,name,role:'',votes:s.motionVotes[name]})):structuredClone(s.candidates);
  if(s.candidateOrder==='alpha') candidates.sort((a,b)=>a.name.localeCompare(b.name));
  if(s.candidateOrder==='leading') candidates.sort((a,b)=>b.votes-a.votes);
  const threshold=s.thresholdPct === null ? null : thresholdFor(s.membersPresent,s.thresholdPct);
  return {...base,sessionType:s.sessionType,membersPresent:s.membersPresent,thresholdPct:s.thresholdPct,threshold,candidates,total:candidates.reduce((sum,c)=>sum+c.votes,0),wholePapers:s.wholePapers};
}
function resultsText(snapshot) {
  if(snapshot.mode==='counting') return 'Votes are being counted. Results will be announced shortly.';
  if(snapshot.mode!=='results') return '';
  const rows=snapshot.candidates.map(c=>`${c.name}: ${c.votes} (${(c.votes/snapshot.membersPresent*100).toFixed(1)}% of members present)${snapshot.sessionType==='election'&&snapshot.threshold !== null && c.votes>=snapshot.threshold?' — threshold reached':''}`);
  if(snapshot.sessionType==='election') {
    if(snapshot.threshold !== null) rows.push(`\n${snapshot.thresholdPct}% of ${snapshot.membersPresent} members present = ${snapshot.threshold} votes required.`);
    else rows.push('\nNo passing threshold has been set.');
    rows.push(`Whole no-vote papers: ${snapshot.wholePapers}`);
  }
  return rows.join('\n');
}
module.exports={emptySession,validateSession,validateForPublication,publicSnapshot,resultsText,thresholdFor};
