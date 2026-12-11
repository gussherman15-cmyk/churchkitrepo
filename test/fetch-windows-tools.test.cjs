'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {getWithRetry}=require('../scripts/fetch-windows-tools.cjs');

const url='https://example.invalid/pinned-tool.zip';
const httpError=statusCode=>Object.assign(new Error('Download returned '+statusCode),{statusCode});

test('tool response retries recover from transient failures with fixed waits and the same URL',async()=>{
 const requests=[],waits=[],response={statusCode:200};
 const errors=[httpError(502),httpError(503)];
 const result=await getWithRetry(url,{
  request:async address=>{requests.push(address);if(errors.length)throw errors.shift();return response;},
  wait:async milliseconds=>{waits.push(milliseconds);}
 });
 assert.equal(result,response);
 assert.deepEqual(requests,[url,url,url]);
 assert.deepEqual(waits,[5000,15000]);
});

test('tool response retries stop after three failed attempts and preserve the final error',async()=>{
 const errors=[httpError(503),httpError(504),httpError(503)],waits=[];let attempts=0;
 await assert.rejects(getWithRetry(url,{
  request:async()=>{const error=errors[attempts++];assert.ok(error,'Exceeded three attempts');throw error;},
  wait:async milliseconds=>{waits.push(milliseconds);}
 }),error=>error===errors[2]);
 assert.equal(attempts,3);
 assert.deepEqual(waits,[5000,15000]);
});

test('tool responses do not retry success or errors outside HTTP 502/503/504',async()=>{
 const errors=[httpError(400),httpError(404),httpError(429),httpError(500),httpError('503'),Object.assign(new Error('Reset'),{code:'ECONNRESET'}),new Error('Download timed out.')];
 for(const original of errors){
  let attempts=0;const waits=[];
  await assert.rejects(getWithRetry(url,{
   request:async()=>{attempts++;throw original;},
   wait:async milliseconds=>{waits.push(milliseconds);}
  }),error=>error===original);
  assert.equal(attempts,1);
  assert.deepEqual(waits,[]);
 }
 let attempts=0;const waits=[],response={statusCode:200};
 assert.equal(await getWithRetry(url,{
  request:async()=>{attempts++;return response;},
  wait:async milliseconds=>{waits.push(milliseconds);}
 }),response);
 assert.equal(attempts,1);
 assert.deepEqual(waits,[]);
});
