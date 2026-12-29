// Run only against the isolated test stack. No Facebook account, extension or model needed.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const env=Object.fromEntries(readFileSync('.temp/test.env','utf8').trim().split('\n').map(l=>l.split('=')));
const tokens=[env.MARKETPLACE_TOKEN,env.MARKETPLACE_BRIDGE_TOKEN,env.MARKETPLACE_AI_TOKEN];
async function req(path,data,role=0,status=200,method=data?'POST':'GET'){
 const form=data instanceof FormData;
 const r=await fetch('http://127.0.0.1:38472/api/'+path,{method,headers:{Authorization:'Bearer '+tokens[role],...(!form&&data?{'Content-Type':'application/json'}:{})},body:form?data:data?JSON.stringify(data):undefined});
 if(r.status!==status)throw Error(path+': '+r.status+' '+(await r.text()).slice(0,130));
 if(!r.ok)return;
 if(path.startsWith('media/'))return Buffer.from(await r.arrayBuffer());
 return await r.json();
}
const feed=()=>req('feed'),item=async id=>(await feed()).items.find(x=>x.id===id);
if(process.argv.includes('--verify')){
 const row=(await feed()).items.find(i=>i.facebook_id==='9029832416');
 assert.equal(row.title,'Alterado externamente');assert((await req('media/'+row.photos[0])).length>120); console.log('MySQL + media survived recreation');process.exit(0);
}
await req('feed',null,1,401);await req('bridge/next',{},0,401);await req('feed',null,99,401);
const fd=new FormData();fd.set('file',new Blob([readFileSync('.temp/fixture.png')]),'test.png');
const photo=(await req('media',fd)).id;
const file=await req('media/'+photo);
assert.equal(file[0],255);await req('media/'+photo,null,2,400);
const create=()=>req('items',{photos:[photo]});
const row=await create();const id=row.id;
const act=(k,version,expected=200)=>req('items/'+id+'/'+k,{version},0,expected);
const next=async (k='bridge')=>(await req(k+'/next',{},k==='bridge'?1:2)).job;
const result=(id,obj,k='bridge')=>req(k+'/result',{id,ok:true,...obj},k==='bridge'?1:2);
const ai=await next('ai');assert.deepEqual(Object.keys(ai).sort(),['id','item']);assert.deepEqual(ai.item,{photos:[photo]});assert.deepEqual(await req('media/'+photo,null,2),file);
const s={title:'Teste',description:'Produto de teste',category:'Aparelhos',price:100,condition:'Novo'};
await result(ai.id,{suggestion:s},'ai');
assert.equal(await next(),null);
await req('groups',{});const groups=Array.from({length:21},(_,i)=>({id:String(i+10000),name:'Grupo '+i}));await result((await next()).id,{groups,limit:30});
const draft=await item(id);assert.equal(draft.status,'draft');assert.equal(draft.title,s.title);
const edit=(body,status=200)=>req('items/'+id,body,0,status,'PUT');
await edit({...draft,groups:groups.map(g=>g.id)},400);
const saved=await edit({...draft,groups:['10000']});
await act('approve',draft.version,409);
await act('approve',saved.version);
const jobs=(await Promise.all([next(),next()])).filter(Boolean);assert.equal(jobs.length,1);
const pub=jobs[0];assert.equal(pub.kind,'publish');assert.deepEqual(pub.item.groups,['10000']);
const fb='9029832416';await result(pub.id,{items:[{facebook_id:fb,...s,photos:[]}]});assert.equal((await item(id)).status,'published');
const live=await item(id);await edit({...live,title:'Alterado'});const changes=await next();assert.equal(changes.item.base.title,s.title);
await result(changes.id,{items:[{facebook_id:fb,title:'Alterado'}]});
await act('refresh',(await item(id)).version);await result((await next()).id,{items:[{facebook_id:fb,title:'Alterado externamente'}]});
assert.equal((await item(id)).title,'Alterado externamente');
await req('sync',{parent_id:id,facebook_id:'9029832417'});const imp=await next();await result(imp.id,{items:[{...s,facebook_id:'9029832417'}]});
const variant=await item(imp.item.id);assert.equal(variant.index,2);assert.equal(variant.product_id,live.product_id);
await req('items/'+variant.id+'/renew',{version:variant.version});const renew=await next();assert.equal(renew.kind,'renew');await result(renew.id,{});
await req('items/'+variant.id+'/delete',{version:(await item(variant.id)).version});const del=await next();assert.equal(del.kind,'delete');await result(del.id,{});assert(!await item(variant.id));
const temp=await create();const t=await next('ai');await result(t.id,{suggestion:s},'ai');await req('items/'+temp.id+'/approve',{version:(await item(temp.id)).version});const failed=await next();await result(failed.id,{ok:false,error:'Sem confirmação'});assert((await item(temp.id)).uncertain);
await req('items/'+temp.id+'/approve',{version:(await item(temp.id)).version},0,400);assert.equal(await next(),null);
console.log('PASS. Authentication, images, AI mock, drafts, limits, concurrency, reconciliation, variants, renew, delete, uncertain results.');
