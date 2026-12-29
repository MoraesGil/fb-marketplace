const { chromium } = require('playwright-core');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const profile = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'vitrine-chromium-'));
const dir = require('node:path').resolve(__dirname,'../extension');
(async () => {
  let context;
  try {
    context = await chromium.launchPersistentContext(profile,{
      channel:'chromium',headless:true,offline:true,timeout:12000,
      args:['--disable-extensions-except='+dir,'--load-extension='+dir,
        '--host-resolver-rules=MAP * ~NOTFOUND','--proxy-server=127.0.0.1:1','--proxy-bypass-list=<-loopback>']
    });
    let requests=0,errors=0,externalTabs=0;
    context.on('request',r=>{if (/^https?:/.test(r.url())) requests++});
    context.on('page',p=>{p.on('framenavigated',f=>{if(/^https?:/.test(f.url()))externalTabs++})});
    context.setDefaultTimeout(6000);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker',{timeout:8500});
    assert.equal(new URL(worker.url()).pathname,'/worker.mjs');
    const details=await worker.evaluate(async()=>({v:chrome.runtime.getManifest().version,alarms:(await chrome.alarms.getAll()).length}));
    assert.equal(details.alarms,0);
    console.log('worker ok',details,context.browser()?.version());
    const options = await context.newPage();
    options.on('pageerror',() => {errors++});
    await options.goto(new URL('options.html',worker.url()).href);
    await options.getByText('Fila pausada.',{exact:true}).waitFor();
    assert.equal(await options.locator('#enabled').isChecked(),false);
    assert.equal(await options.locator('#next').isDisabled(),true);
    await options.locator('#enabled').check();
    await options.getByRole('button',{name:'Salvar'}).click();
    await options.getByText('Informe o código para ativar a fila.').waitFor();
    await options.locator('#enabled').uncheck();
    await options.locator('#code').fill('offline-test-only');
    await options.getByRole('button',{name:'Salvar'}).click();
    await options.waitForFunction(async()=> (await chrome.storage.local.get('code')).code === 'offline-test-only');
    assert.equal(await options.locator('#next').isDisabled(),true);
    const count=context.pages().length;
    assert.equal((await options.evaluate(()=>chrome.runtime.sendMessage('next'))).done,true);
    const checks=await worker.evaluate(async()=>({enabled:(await chrome.storage.local.get('enabled')).enabled,alarms:(await chrome.alarms.getAll()).length}));
    assert.deepEqual(checks,{enabled:false,alarms:0});
    await options.getByRole('button',{name:'Desconectar e apagar código'}).click();
    await options.waitForFunction(async()=>!(await chrome.storage.local.get('code')).code);
    assert.equal(requests+errors+externalTabs,0);
    assert.equal(context.pages().length,count);
    console.log('options ok',{...checks,requests,errors,externalTabs,codeRemoved:true});
  } finally {
    await context?.close();
    fs.rmSync(profile,{recursive:true,force:true});
  }
})().catch(e=>{console.log(e.name,e.message.slice(0,1300));process.exitCode=1})
