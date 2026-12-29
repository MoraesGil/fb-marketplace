import test from 'node:test';
import assert from 'node:assert/strict';
import { importGallery } from '../photos.mjs';

const ok = 'https://scontent.example.fbcdn.net/item.jpg?key=test';
test('gallery accepts only distinct Facebook CDN HTTPS URLs',async () => {
  const calls = [];
  globalThis.fetch = async (...args) => { calls.push(args); throw new Error(); };
  for (const url of ['https://fbcdn.net.example.org/x.jpg', 'http://s.fbcdn.net/foo', 'https://x.fbcdn.net:80/', 'https://user@x.fbcdn.net/']) {
    assert.deepEqual(await importGallery([url],{left:100}),[]);
  }
  assert.deepEqual(await importGallery([ok,ok],{left:100}),[]);
  assert.deepEqual(calls,[]);
});
test('gallery strips URLs, fits 1600 px, counts encoded bytes and rejects incomplete uploads',async () => {
  const calls = [];
  globalThis.fetch = async (url,options) => {
    calls.push(options);
    return url === ok ? new Response(new Blob(['file'],{type:'image/jpeg'})) : new Response('',{status:404});
  };
  globalThis.createImageBitmap = async () => ({width:3200,height:2400,close(){}});
  const sizes=[];
  globalThis.OffscreenCanvas = class {
    constructor(w,h){sizes.push([w,h]);}
    getContext(){return {drawImage(){},fillRect(){}};}
    async convertToBlob(){return new Blob(['abc'],{type:'image/jpeg'});}
  };
  const budget={left:100};
  const photos=await importGallery([ok],budget);
  assert.deepEqual(photos,['data:image/jpeg;base64,YWJj']);
  assert.deepEqual(sizes,[[1600,1200]]);
  assert.equal(budget.left,100-photos[0].length);
  assert.equal(calls[0].credentials,'omit');
  assert.equal(calls[0].redirect,'error');
  assert.deepEqual(await importGallery([ok,ok+'2'],budget),[]);
  assert.equal(budget.left,100-photos[0].length);
  assert.deepEqual(await importGallery([ok],{left:5}),[]);
});
