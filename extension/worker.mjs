import { importGallery } from './photos.mjs';
import { marketplace } from './marketplace.mjs';

const API = 'http://127.0.0.1:38471/api/';
const FB = 'https://www.facebook.com/marketplace/';
const isMarketplace = url => [FB,'https://web.facebook.com/marketplace/'].some(prefix => url?.startsWith(prefix));
const SELLER = FB + 'you/selling/';
const editUrl = id => FB + 'edit/?listing_id=' + id;
const alarm = 'fila';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const normalize = title => title.trim().toLowerCase().replace(/\s+/g,' ');
class Stop extends Error {}
const stop = message => { throw new Stop(message); };
const trusted = chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
let busy = false;
let cancelled = false;
let mayHaveSubmitted = false;
const owned = new Set();

async function api(code, path, body) {
  const response = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: {Authorization:'Bearer ' + code, ...(body && {'Content-Type':'application/json'})},
    body: body ? JSON.stringify(body) : undefined,
    redirect:'error', cache:'no-store', credentials:'omit', signal:AbortSignal.timeout(15000)
  });
  if (!response.ok) stop(response.status === 401 ? 'Confira o código de conexão.' : 'O serviço local recusou o pedido.');
  return response;
}
async function photos(code, item) {
  const images = [];
  const ids = item.photos.slice(item.base?.photos?.length ?? 0);
  let size = 0;
  for (const id of ids) {
    if (!/^[a-f0-9-]{36}$/i.test(id)) stop('Identificador de foto inválido.');
    const response = await api(code, 'media/' + id);
    const blob = await response.blob();
    size += blob.size;
    if (blob.type !== 'image/jpeg' || size > 28_000_000) stop('Confira o formato e o tamanho das fotos.');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let raw = '';
    for (let i = 0; i < bytes.length; i += 16384)
      raw += String.fromCharCode(...bytes.subarray(i, i+16384));
    images.push(btoa(raw));
  }
  return images;
}

chrome.tabs.onActivated.addListener(({tabId}) => {
  if (owned.delete(tabId)) cancelled = true;
});
async function assertBackground(id) {
  const tab = await chrome.tabs.get(id);
  if (tab.active || cancelled || !owned.has(id)) stop('Aba ativada ou execução interrompida.');
  return tab;
}
async function withTab(url, work) {
  if (cancelled) stop('Execução interrompida.');
  const windows = await chrome.windows.getAll({windowTypes:['normal']});
  const win = windows.find(w => !w.incognito && w.type === 'normal');
  if (!win) stop('Abra uma janela normal do Chrome.');
  const tab = await chrome.tabs.create({url,active:false,windowId:win.id});
  if (tab.active || tab.incognito) stop('Não foi possível abrir uma aba inativa.');
  const id = tab.id;
  owned.add(id);
  try {
    const deadline = Date.now() + 20000;
    while ((await assertBackground(id)).status !== 'complete') {
      if (Date.now() > deadline) stop('O Marketplace demorou para carregar.');
      await sleep(300);
    }
    async function page(action, item = null, images = []) {
      const current = await assertBackground(id);
      if (!isMarketplace(current.url)) stop('Confira a sessão do Facebook no Chrome.');
      if (action === 'create') mayHaveSubmitted = true;
      const [frame] = await chrome.scripting.executeScript({
        target:{tabId:id}, world:'ISOLATED', func:marketplace, args:[action,{item,images}]
      });
      if (action === 'create' && frame?.result?.not_submitted === true) mayHaveSubmitted = false;
      await assertBackground(id);
      if (!frame?.result) stop('O Marketplace não confirmou a operação.');
      if (frame.result.error) stop(frame.result.error);
      return frame.result;
    }
    return await work(page);
  } finally {
    const current = await chrome.tabs.get(id).catch(() => null);
    if (owned.delete(id) && current && !current.active && isMarketplace(current.url))
      await chrome.tabs.remove(id).catch(() => {});
  }
}
async function discover() {
  return (await withTab(SELLER, page => page('seller'))).rows;
}
async function read(facebook_id,budget) {
  const result = await withTab(editUrl(facebook_id), async page => {
    await sleep(650);
    return page('read',{facebook_id});
  });
  if (budget) result.item.photos = await importGallery(result.gallery,budget);
  return result.item;
}
async function execute({kind,item},code) {
  const budget = {left:39_000_000};
  if (kind === 'sync') {
    const rows = await discover();
    const items = [];
    for (const row of rows.slice(0,10)) items.push(await read(row.facebook_id,budget));
    return {items};
  }
  if (kind === 'groups') {
    return withTab(SELLER,async page => {
      const {rows} = await page('seller');
      if (!rows.length) stop('A leitura de grupos precisa de um anúncio existente.');
      return page('groups',rows[0]);
    });
  }
  const id = item?.facebook_id;
  if (kind !== 'publish' && !/^\d+$/.test(id || '')) stop('O anúncio precisa de um ID do Facebook.');
  if (kind === 'refresh') return {items:[await read(id,budget)]};
  if (kind === 'delete' || kind === 'renew') {
    await withTab(SELLER,async page => {
      await page(kind,item);
      await sleep(1800);
      const {receipt} = await page('confirmation');
      const success = kind === 'delete' ? /(?:anuncio|classificado) (?:foi )?excluido|listing (?:was )?deleted/ :
        /(?:anuncio|classificado) (?:foi )?renovado|listing (?:was )?renewed/;
      if (!success.test(receipt)) stop('Ação sem confirmação. Confira o anúncio antes de repetir.');
    });
    return {};
  }
  if (!['publish','edit'].includes(kind)) stop('Ação desconhecida.');
  const fresh = kind === 'publish';
  if (fresh && (id || item.base)) stop('Só é possível publicar um rascunho novo.');
  if (!fresh && item.base && JSON.stringify(item.groups) !== JSON.stringify(item.base.groups)) {
    const base = item.base;
    if (base.groups.some(group => !item.groups.includes(group)) || item.groups.length <= base.groups.length)
      stop('A remoção ou troca de grupos exige revisão no Facebook.');
    if (JSON.stringify(item.photos) !== JSON.stringify(base.photos) ||
        ['title','description','price'].some(key => item[key] !== base[key]))
      stop('Faça a alteração dos campos e o acréscimo de grupos em tarefas separadas.');
    const actual = await read(id);
    if (['title','description','price','category','condition'].some(key => item[key] !== actual[key]))
      stop('Confira as alterações no anúncio antes de acrescentar grupos.');
    await withTab(SELLER,page => page('share',item));
    return {items:[{...actual,groups:item.groups}]};
  }
  let before;
  if (fresh) {
    before = await discover();
    if (before.some(row => !row.title || normalize(row.title) === normalize(item.title)))
      stop('Já existe um anúncio com esse título ou há risco de duplicação.');
  }
  const images = await photos(code,item);
  await withTab(fresh ? FB + 'create/item/' : editUrl(id),async page => {
    await sleep(850);
    await page(fresh ? 'create' : 'edit',item,images);
    await sleep(3000);
  });
  let finalId = id;
  if (fresh) {
    const matches = (await discover()).filter(row => normalize(row.title) === normalize(item.title) &&
      !before.some(prev => prev.facebook_id === row.facebook_id));
    if (matches.length !== 1) stop('Publicação sem confirmação. Confira seus anúncios antes de repetir.');
    finalId = matches[0].facebook_id;
  }
  const actual = await read(finalId);
  if (['title','description','price','condition','category'].some(key => actual[key] !== item[key]))
    stop('A releitura do anúncio divergiu. Confira o Facebook antes de repetir.');
  return {items:[{...actual,groups:item.groups}]};
}

const status = message => chrome.storage.local.set({status:message,updated:Date.now()});
export async function tick() {
  if (busy) return;
  busy = true;
  cancelled = false;
  mayHaveSubmitted = false;
  try {
    await trusted;
    const {code,enabled} = await chrome.storage.local.get(['code','enabled']);
    if (!enabled || !code) return;
    const {job} = await (await api(code,'bridge/next',{})).json();
    if (!job) return await status('Conectado. Fila vazia.');
    await status('Processando uma tarefa em segundo plano.');
    let result;
    try {
      result = {id:job.id,ok:true,...await execute(job,code)};
    } catch (error) {
      result = {id:job.id,ok:false,not_submitted:job.kind === 'publish' && !mayHaveSubmitted,error:error instanceof Stop ? error.message :
        'Execução interrompida. Confira o Facebook antes de repetir.'};
    }
    await api(code,'bridge/result',result);
    await status(result.ok ? 'Tarefa concluída.' : result.error);
  } catch (error) {
    await status(error instanceof Stop ? error.message : 'Serviço local indisponível. Confira a fila antes de repetir.');
  } finally { busy = false; }
}
async function schedule() {
  await trusted;
  const {enabled,code} = await chrome.storage.local.get(['enabled','code']);
  if (!enabled || !code) return chrome.alarms.clear(alarm);
  if (!await chrome.alarms.get(alarm)) await chrome.alarms.create(alarm,{periodInMinutes:1});
}
chrome.storage.onChanged.addListener((changes,area) => {
  if (area === 'local' && (changes.enabled || changes.code)) {
    if (busy) {
      cancelled = true;
      // Stop a pending wait inside the isolated document as well as the job loop.
      for (const tabId of owned) {
        void chrome.scripting.executeScript({
          target:{tabId}, world:'ISOLATED', func:() => { globalThis.marketStopped = true; }
        }).catch(() => {});
      }
    }
    void schedule();
  }
});
chrome.runtime.onInstalled.addListener(schedule);
chrome.runtime.onStartup.addListener(schedule);
chrome.alarms.onAlarm.addListener(a => { if (a.name === alarm) void tick(); });
chrome.runtime.onMessage.addListener((message,sender,respond) => {
  if (message !== 'next' || sender.url !== chrome.runtime.getURL('options.html')) return;
  tick().then(() => respond({done:true}), () => respond({done:false}));
  return true;
});
void schedule();
