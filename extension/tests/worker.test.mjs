import { test } from 'node:test';
import assert from 'node:assert/strict';

function event() {
  const handlers = new Set();
  return {addListener: f => handlers.add(f), removeListener: f => handlers.delete(f),
    send: (...args) => Promise.all([...handlers].map(f => f(...args)))};
}
const prefs = {enabled:false, code:'fixture'};
const posts = [], tabs = [], closed = [];
let job, active = false;
globalThis.chrome = {
  alarms:{ onAlarm:event(), get:async () => true, clear:async () => {}, create:async()=>{} },
  storage:{ local:{get:async()=>prefs, set:async v=>Object.assign(prefs,v), setAccessLevel:async()=>{}}, onChanged:event() },
  runtime:{onStartup:event(), onInstalled:event(), onMessage:event(), getURL:s=>'chrome-extension://fixture/'+s},
  windows:{getAll:async()=>[{id:1,incognito:false,type:'normal'}]},
  tabs:{onActivated:event(),create:async info=>{tabs.push(info);return {id:1,active}},
    get:async()=>({id:1,status:'complete',active,url:tabs.at(-1).url}),remove:async id=>closed.push(id)},
  scripting:{executeScript:async ({args:[action,data]})=>{
    assert.equal(data.code,undefined);
    return [{result:action==='seller'?{rows:[{facebook_id:'123',title:'Teste'}]}:{error:'Bloqueio de teste'}}];
  }}
};
globalThis.fetch = async (url,init) => {
  assert.ok(url.startsWith('http://127.0.0.1:38471/api/bridge/'));
  assert.equal(init.headers.Authorization,'Bearer fixture');
  assert.equal(init.redirect,'error');
  posts.push(JSON.parse(init.body));
  return Response.json({job});
};
test('worker ignores disabled state, opens inactive tab only and refuses duplicate publication',async()=>{
  const {tick}=await import('../worker.mjs');
  job={id:'a',kind:'publish',item:{title:'Teste',facebook_id:'',photos:[],groups:[]}};
  await tick();
  assert.equal(posts.length,0);
  prefs.enabled=true;
  await tick();
  assert.equal(tabs.length,1);
  assert.equal(tabs[0].active,false);
  assert.equal(posts.at(-1).ok,false);
  assert.match(posts.at(-1).error,/duplic|existe/i);
  assert.equal(posts.at(-1).not_submitted,true);
  assert.deepEqual(closed,[1]);
});
test('worker leaves activated tab open',async()=>{
  const {tick}=await import('../worker.mjs');
  active=true;
  job={id:'b',kind:'sync',item:null};
  await tick();
  assert.equal(posts.at(-1).ok,false);
  assert.deepEqual(closed,[1]);
});
