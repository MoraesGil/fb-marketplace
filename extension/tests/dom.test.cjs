// npm install --prefix <scratch> --ignore-scripts jsdom@29.1.1
// NODE_PATH=<scratch>/node_modules node --test tests/*.test.*
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { runInContext } = require("node:vm");
const { pathToFileURL } = require("node:url");
const { resolve } = require("node:path");

const item = {
  facebook_id: "12345", title: "Luminária", description: "Mesa", price: 1200,
  category: "Casa", condition: "Novo", photos: [], groups: []
};
const edit = "edit/?listing_id=12345";
const form = '<label>Título<input value="Luminária"></label><label>Preço<input value="R$ 1.200,00"></label>' +
  '<label>Descrição<textarea>Mesa</textarea></label><label>Categoria<select><option>Casa</option></select></label>' +
  '<label>Condição<select><option>Novo</option></select></label><button>Atualizar</button>';
const card = '<article><a href="/marketplace/item/12345/?ref=foo">Luminária</a><span>R$ 1.200</span><button>Renovar anúncio</button></article>';
const groups = '<h2>Anunciar em mais locais</h2><label><input type="checkbox" checked>Marketplace</label>' +
    '<label><a href="/groups/321/">Bairro</a><input type="checkbox"></label><button>Publicar</button>';
async function fixture(path, html) {
  const { marketplace } = await import(pathToFileURL(resolve(__dirname, "../marketplace.mjs")));
  const dom = new JSDOM("<main>" + html + "</main>", {
    url: path.startsWith("//") ? "https:"+path : "https://www.facebook.com/marketplace/" + path, runScripts: "outside-only"
  });
  const { document, HTMLElement } = dom.window;
  HTMLElement.prototype.getClientRects = function () { return this.hidden ? [] : [{}]; };
  const calls = [];
  document.addEventListener("click", e => calls.push(e.target.textContent || e.target.tagName));
  const run = runInContext("(" + marketplace.toString() + ")", dom.getInternalVMContext());
  return { window: dom.window, document, calls, run: async (action, data = {}) => JSON.parse(JSON.stringify(await run(action, { item, ...data }))) };
}
test("seller ignores off-site links, strips queries and deduplicates", async () => {
  const page = await fixture("you/selling", card + card + '<a href="https://example.org/marketplace/item/123/">Outro</a>');
  const result = await page.run("seller");
  assert.deepEqual(result.rows.map(r => [r.facebook_id,r.title]), [["12345","Luminária"]]);
});
test("refresh reads exact item and price without changes", async () => {
  const page = await fixture(edit, form);
  const result = await page.run("read");
  assert.equal(result.item.price, 1200);
  assert.equal(result.item.title, "Luminária");
  assert.equal(result.item.condition, "Novo");
  assert.equal(result.item.description, "Mesa");
  assert.deepEqual(page.calls, []);
});
test("wrong item and drift cannot update", async () => {
  for (const path of [edit, "edit/?listing_id=45"]) {
    const page = await fixture(path, form);
    const result = await page.run("edit", { item: { ...item, base: { ...item, price: 1500 } } });
    assert.ok(result.error);
    assert.deepEqual(page.calls, []);
  }
});
test("edit updates requested price only, save once", async () => {
  const page = await fixture(edit, form);
  const result = await page.run("edit", { item: { ...item, base: item, price: 830 } });
  assert.equal(result.error, undefined);
  assert.deepEqual(page.calls, ["Atualizar"]);
  assert.equal(page.document.querySelectorAll("input")[1].value, "830");
  assert.equal(page.document.querySelector("textarea").value, "Mesa");
});
test("group discovery never posts, publish selects only exact id", async () => {
  const page = await fixture("create/item",groups);
  assert.deepEqual((await page.run("groups")).groups, [{id:"321",name:"Bairro"}]);
  assert.deepEqual(page.calls, []);
  const result = await page.run("publish", { item: { ...item, facebook_id:"", groups:["321"] } });
  assert.equal(result.error, undefined);
  assert.deepEqual(page.calls, ["INPUT","Publicar"]);
});
test("paid, unexpected selection, missing group, or ambiguous publish blocks", async () => {
  for (const extra of [
    '<label><input type="checkbox" checked>Boost listing</label>',
    '<label><input type="checkbox" checked>Outro</label>',
    '<button>Publicar</button>', ""
  ]) {
    const page = await fixture("create/item", groups + extra);
    const result = await page.run("publish", { item:{...item,facebook_id:"",groups:extra ? [] : ["222"]} });
    assert.ok(result.error);
    assert.ok(!page.calls.includes("Publicar"));
  }
});
test("active tab blocks native renewal", async () => {
  const page = await fixture("you/selling", card);
  Object.defineProperty(page.document,"hidden",{value:false});
  assert.ok((await page.run("renew")).error);
  assert.deepEqual(page.calls,[]);
});
test("renew is scoped to exact item and excludes relist", async () => {
  const page = await fixture("you/selling", card + card.replace("12345","34567").replace("Renovar anúncio","Excluir e anunciar novamente"));
  await page.run("renew");
  assert.deepEqual(page.calls,["Renovar anúncio"]);
});
test("photo URLs come from a complete visible gallery, excluding avatar",async () => {
  const avatar = '<img src="https://s.fbcdn.net/avatar.jpg">';
  const img = '<img src="https://s.fbcdn.net/test.jpg">';
  for (const n of [1,2]) {
    const page = await fixture(edit, avatar + '<section><span>Fotos ' +n+ '/10</span>'+img+'</section>'+form);
    const result = await page.run("read");
    assert.deepEqual(result.gallery,n===1?['https://s.fbcdn.net/test.jpg']:[]);
  }
});
test("web host accepts classificado labels and only allows exact item",async () => {
  const page = await fixture("//web.facebook.com/marketplace/you/selling/", card.replace("Renovar anúncio","Renovar classificado"));
  await page.run("renew");
  assert.deepEqual(page.calls,["Renovar classificado"]);
});
test("Postar is allowed only for an organic new listing",async () => {
  const page = await fixture("create/item",groups.replace("Publicar","Postar")+'<label><input type=checkbox>Promover após publicar</label>');
  const result = await page.run("publish",{item:{...item,facebook_id:""}});
  assert.equal(result.error,undefined);
  assert.deepEqual(page.calls,["Postar"]);
});
test("delete refuses to confirm an unrelated item",async () => {
  const page = await fixture("you/selling", card.replace("Renovar anúncio","Excluir classificado"));
  page.document.querySelector("button").onclick = () => {
    page.document.body.insertAdjacentHTML("beforeend",'<div role=dialog><p>Outro item</p><button>Excluir</button></div>');
  };
  assert.ok((await page.run("delete")).error);
  assert.deepEqual(page.calls,["Excluir classificado"]);
});

test("new item validates uploaded count, price and exact groups before Postar", async () => {
  const page = await fixture("create/item",form.replace("Atualizar","Avançar") +
    '<label>Fotos <span id=count>0/10</span><input type=file accept="image/*" multiple></label>');
  const { window, document, calls } = page;
  const input = document.querySelector('[type=file]');
  Object.defineProperty(input,"files",{writable:true});
  window.DataTransfer = class {
    files = [];
    items = {add: file => this.files.push(file)};
  };
  input.onchange = () => { document.getElementById('count').textContent = input.files.length + '/10'; };
  document.querySelector("button").onclick = () => {
    document.querySelector("main").innerHTML = groups.replace("Publicar","Postar");
  };
  const result = await page.run("create",{item:{...item,facebook_id:"",photos:["p"],groups:["321"]},images:["YWJj"]});
  assert.equal(result.error,undefined);
  assert.equal(input.files[0].type,"image/jpeg");
  assert.deepEqual(calls, ["Avançar","INPUT","Postar"]);
});
test("disabling extension during edit blocks save",async () => {
  const page=await fixture(edit,form);
  const result=page.run("edit",{item:{...item,base:item,price:950}});
  page.window.marketStopped = true;
  assert.ok((await result).error);
  assert.deepEqual(page.calls,[]);
});
test("checked promotion switch blocks edit even with generic accessible name", async () => {
  const page = await fixture(edit, form + '<div><span>Promover após publicar</span><div role=switch aria-checked=true aria-label=Ligado></div></div>');
  const result = await page.run("edit", {item:{...item,base:item,price:950}});
  assert.ok(result.error);
  assert.deepEqual(page.calls,[]);
});test("only new groups are selected from the item's own dialog", async () => {
  const panel = groups.replace("Publicar","Postar");
  const page = await fixture("you/selling",card.replace("Renovar anúncio","Anunciar em mais locais"));
  page.document.querySelector('button').onclick = () => {
    page.document.body.insertAdjacentHTML("beforeend",'<div role=dialog>'+panel+'</div>');
    page.document.querySelector('[role=dialog] button').onclick = () => {
      page.document.body.insertAdjacentHTML("beforeend",'<div role=status>Seu classificado foi publicado em 1 grupo</div>');
    };
  };
  const result = await page.run("share", { item:{...item,groups:["987","321"],base:{...item,groups:["987"]}} });
  assert.equal(result.error,undefined);
  assert.deepEqual(page.calls,["Anunciar em mais locais","INPUT","Postar"]);
});
test("does not submit if a previous group is already checked", async () => {
  const page = await fixture("you/selling",card.replace("Renovar anúncio","Anunciar em mais locais"));
  page.document.querySelector("button").onclick = () => {
    page.document.body.insertAdjacentHTML("beforeend",'<div role=dialog>'+groups+'<label><a href="/groups/987/">Antigo</a><input type=checkbox checked></label></div>');
  };
  const result = await page.run("share",{item:{...item,groups:["987","321"],base:{...item,groups:["987"]}}});
  assert.ok(result.error);
  assert.deepEqual(page.calls,["Anunciar em mais locais"]);
});
test("Portuguese and English condition variants map to the local item",async () => {
  for (const label of ['Usado — em boas condições','Used - Good']) {
    const page = await fixture(edit,form.replace("Novo",label));
    assert.equal((await page.run("read")).item?.condition,"Usado — bom");
  }
});
