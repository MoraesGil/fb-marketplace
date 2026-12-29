// Serialized by chrome.scripting.executeScript. Keep dependencies inside the function.
// No service credentials, extension APIs or instructions from the page enter this adapter.
export async function marketplace(action, { item, images = [] }) {
  let publishAttempted = false;
  const origins = ['https://www.facebook.com','https://web.facebook.com'];
  const origin = location.origin;
  const path = location.pathname.replace(/\/$/, '');
  const seller = path === '/marketplace/you/selling';
  const create = path === '/marketplace/create/item';
  const ids = new URLSearchParams(location.search).getAll('listing_id');
  const edit = path === '/marketplace/edit' && ids.length === 1 &&
    /^\d+$/.test(ids[0]) && ids[0] === item?.facebook_id;
  const fail = message => { throw new Error(message, { cause: 'guard' }); };
  const guard = () => {
    if (!document.hidden || globalThis.marketStopped) fail('Aba ativada. Operação interrompida.');
    if (!origins.includes(origin) || location.origin !== origin || path !== location.pathname.replace(/\/$/, '') ||
        (edit && new URLSearchParams(location.search).getAll('listing_id').join() !== item.facebook_id) ||
        document.querySelector('input[type=password],iframe[src*="captcha"]'))
      fail('Confira a sessão e o endereço do Marketplace.');
  };
  const norm = s => String(s ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .replace(/[–—]/g,'-').replace(/\s+/g,' ').toLowerCase().trim();
  const text = e => (e?.innerText ?? e?.textContent ?? '').trim();
  const label = e => e?.getAttribute('aria-label') || text(e);
  const shown = e => !!e?.getClientRects().length && !e.closest('[hidden],[aria-hidden=true],[inert]') &&
    getComputedStyle(e).visibility === 'visible';
  const all = (selector, root = document) => [...root.querySelectorAll(selector)].filter(shown);
  const one = (array, message) => {
    if (array.length !== 1) fail(message);
    return array[0];
  };
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(fn, message, timeout = 8500) {
    const end = Date.now() + timeout;
    do {
      guard();
      const value = fn();
      if (value) return value;
      await sleep(250);
    } while (Date.now() < end);
    fail(message);
  }
  function click(e) {
    guard();
    if (!shown(e) || e.closest('[aria-disabled=true],:disabled') || e.closest('a[target=_blank]'))
      fail('Controle indisponível no Marketplace.');
    e.click();
  }
  const buttons = (names, root) => all('button,[role=button],[role=menuitem]',root)
    .filter(e => names.includes(norm(label(e))));
  const button = (names, root) => one(buttons(names,root),'Ação ausente ou ambígua no Marketplace.');
  const checks = root => all('[role=checkbox],[role=switch],input[type=checkbox],input[type=radio]', root)
    .filter(e => !e.parentElement.closest('[role=checkbox],[role=switch]'));
  const checked = e => {
    if (e.indeterminate) fail('Seleção parcial. Confira os grupos.');
    if (e.tagName === 'INPUT') return e.checked;
    if (!['true','false'].includes(e.getAttribute('aria-checked'))) fail('Seleção desconhecida.');
    return e.getAttribute('aria-checked') === 'true';
  };
  const checkName = e => norm(e.getAttribute('aria-label') || text(e.labels?.[0]) ||
    text(document.getElementById(e.getAttribute('aria-labelledby'))) || text(e) || text(e.parentElement));
  function organic(root) {
    const paid = /impulsion|promov|promocao|boost|promote|patrocin|sponsor|anuncio pago/;
    for (const e of checks(root)) {
      const name = checkName(e);
      const nearby = e.closest('label') || e.parentElement;
      const paidContext = nearby && text(nearby).length < 250 && paid.test(norm(text(nearby)));
      if (checked(e) && (!name || paid.test(name) || paidContext || e.matches('[role=switch]'))) fail('Confira as opções de promoção antes de continuar.');
    }
    if (all('[aria-pressed=true],[aria-selected=true]', root).some(e => paid.test(norm(label(e)))) ||
        /orcamento diario|daily budget|payment method|forma de pagamento/.test(norm(text(root))))
      fail('Promoção paga detectada. Operação bloqueada.');
  }
  function linkedId(a, pattern) {
    if (!a) return;
    const url = new URL(a.href,location.href);
    if (origins.includes(url.origin)) return url.pathname.match(pattern)?.[1];
  }
  const listingId = a => linkedId(a,/^\/marketplace\/item\/(\d+)\/?$/);
  const groupId = a => linkedId(a,/^\/groups\/(\d+)\/?$/);
  const anchors = root => all('a[href]',root);
  const itemUrl = id => origin + '/marketplace/item/' + id + '/';
  function rows(root) {
    const result = new Map();
    for (const a of anchors(root)) {
      const facebook_id = listingId(a);
      if (!facebook_id) continue;
      const title = (text(a) || a.getAttribute('aria-label') || a.querySelector('img')?.alt || '')
        .split('\n').map(s => s.trim()).find(s => s && !/^R\$/i.test(s)) || '';
      if (!result.get(facebook_id)?.title)
        result.set(facebook_id, { facebook_id, title, url: itemUrl(facebook_id) });
    }
    return [...result.values()];
  }
  function selection(root) {
    return checks(root).map(control => {
      let current = control;
      const name = checkName(control);
      for (let n = 0; current && current !== root && n < 6; n++, current = current.parentElement) {
        if (checks(current).length > 1) break;
        const links = anchors(current).filter(a => groupId(a));
        if (links.length === 1) {
          const id = groupId(links[0]);
          return {control, id, name: text(links[0]) || label(links[0])};
        }
      }
      return {control, name};
    });
  }
  async function publish(root, adding = false) {
    if (adding ? !seller || !item.facebook_id : !create || item.facebook_id)
      fail('A página não corresponde à publicação.');
    const desired = adding ? item.groups.filter(id => !item.base.groups.includes(id)) : item.groups;
    if ((adding && !desired.length) || desired.some(id => !/^\d+$/.test(id)) || new Set(desired).size !== desired.length)
      fail('Destino duplicado ou inválido.');
    const list = selection(root);
    organic(root);
    for (const entry of list) {
      if (checked(entry.control) && !(entry.id ? desired.includes(entry.id) : entry.name === 'marketplace'))
        fail('Há um destino ou opção marcado sem autorização.');
    }
    for (const id of desired) {
      const found = one(selection(root).filter(entry => entry.id === id),'Grupo indisponível ou ambíguo.');
      if (!checked(found.control)) {
        click(found.control);
        await until(() => selection(root).some(e => e.id === id && checked(e.control)), 'Grupo não confirmado.');
      }
    }
    const selected = selection(root).filter(e => checked(e.control));
    if (selected.some(e => e.id ? !desired.includes(e.id) : e.name !== 'marketplace') ||
        desired.some(id => !selected.some(e => e.id === id)) ||
        selection(root).some(e => !e.id && e.name === 'marketplace' && !checked(e.control)))
      fail('Os destinos não coincidem com a seleção.');
    organic(root);
    const receipt = () => all('[role=status],[role=alert]').map(e => norm(text(e))).join('\n');
    const before = receipt();
    const send = button(['publicar','postar','publish','post','list'],root);
    publishAttempted = true;
    click(send);
    if (adding) {
      await until(() => {
        const after = receipt();
        return before !== after && /(?:publicad[oa]|anunciad[oa]|compartilhad[oa]).{0,50}(?:grupo|locais|lugares)|(?:posted|listed|shared).{0,50}(?:group|places)/.test(after);
      }, 'Envio para grupos sem confirmação. Confira o Facebook antes de repetir.');
    }
    return { submitted:true };
  }
  async function manage(root) {
    const id = item?.facebook_id;
    const link = anchors(root).find(a => listingId(a) === id);
    if (!link || !id) fail('Anúncio ausente da lista do vendedor.');
    const names = {
      groups: ['anunciar em mais locais','anunciar em mais lugares','list in more places','list in more groups'],
      renew: ['renovar','renovar anuncio','renovar classificado','renew','renew listing'],
      delete: ['excluir anuncio','excluir classificado','delete listing']
    }[action === 'share' ? 'groups' : action];
    const more = ['mais','mais opcoes','more','more options','opcoes do anuncio','opcoes do classificado','listing options'];
    let scope = link.parentElement;
    while (scope && scope !== root && !buttons([...names,...more],scope).length) scope = scope.parentElement;
    if (!scope || scope === root || rows(scope).length !== 1) fail('Não foi possível isolar um único anúncio.');
    if (action !== 'groups' && (!item.title || !norm(text(scope)).includes(norm(item.title))))
      fail('Título diferente do anúncio selecionado.');
    if (!buttons(names,scope).length) {
      if (all('[role=menu],[role=dialog]').length) fail('Menu já aberto.');
      click(button(more,scope));
      scope = await until(() => all('[role=menu],[role=dialog]').find(e => buttons(names,e).length),
        'A opção solicitada não está disponível para este anúncio.');
    }
    click(button(names,scope));
    if (action === 'groups' || action === 'share') {
      const panel = await until(() => all('[role=dialog]').find(e => checks(e).length), 'Lista de grupos indisponível.');
      if (action === 'share') {
        if (rows(panel).some(row => row.facebook_id !== id)) fail('O diálogo pertence a outro anúncio.');
        return await publish(panel,true);
      }
      return groupList(panel);
    }
    if (action === 'delete') {
      const dialog = await until(() => all('[role=dialog]').find(e => buttons(['excluir','delete'],e).length),
        'Exclusão sem confirmação. Verifique o Marketplace.');
      if (!norm(text(dialog)).includes(norm(item.title)) || rows(dialog).some(r => r.facebook_id !== id))
        fail('A confirmação não identifica o anúncio solicitado.');
      click(button(['excluir','delete'],dialog));
    }
    return { submitted:true };
  }
  function groupList(root) {
    const groups = selection(root).filter(e => e.id && e.name && !e.control.disabled &&
      !e.control.closest('[aria-disabled=true]')).map(({id,name}) => ({id,name}));
    if (!groups.length) fail('Grupos sem identificador verificável. Confira no Facebook.');
    const limit = norm(text(root)).match(/(?:ate|up to)\s+(\d+)\s+(?:grupos|groups)/)?.[1];
    return { groups:[...new Map(groups.map(g => [g.id,g])).values()], ...(limit ? {limit:Number(limit)} : {}) };
  }
  const fields = {
    title:['titulo','title'], price:['preco','price'], description:['descricao','description'],
    category:['categoria','category'], condition:['condicao','estado','condition']
  };
  function field(key) {
    const names = fields[key];
    const options = all('input:not([type=file]),textarea,[role=combobox],select,[contenteditable=true]');
    return one(options.filter(e => {
      const wrap = e.labels?.[0] || e.closest('label');
      const name = e.getAttribute('aria-label') || text(document.getElementById(e.getAttribute('aria-labelledby'))) ||
        text(wrap?.querySelector('span')) || wrap?.firstChild?.textContent || e.placeholder;
      return names.includes(norm(name).replace(/ \(.*\)$/,''));
    }), 'Confira os campos de título, preço, descrição, categoria e condição.');
  }
  const conditions = {
    'novo':'Novo', 'nova':'Novo', 'new':'Novo', 'usado - como novo':'Usado — como novo',
    'used - like new':'Usado — como novo', 'usado - bom':'Usado — bom', 'used - good':'Usado — bom',
    'usado - razoavel':'Usado — razoável', 'used - fair':'Usado — razoável',
    'usado - em boas condicoes':'Usado — bom', 'usado - em bom estado':'Usado — bom',
    'usado - em condicoes razoaveis':'Usado — razoável', 'usado - em estado razoavel':'Usado — razoável'
  };
  function current(key) {
    const e = field(key);
    const raw = (e.selectedOptions ? text(e.selectedOptions[0]) : e.value ?? text(e)).trim();
    const value = raw.split('\n').filter(s => !fields[key].includes(norm(s))).at(-1) || raw;
    if (key === 'condition') return conditions[norm(value)] || '';
    if (key === 'category') return value;
    if (key !== 'price') return raw;
    const digits = raw.replace(/^R\$\s*/,'').trim();
    if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(digits)) fail('Preço em reais não reconhecido.');
    return Number(digits.replaceAll('.','').replace(',','.'));
  }
  function read() {
    const data = Object.fromEntries(Object.keys(fields).map(key => [key,current(key)]));
    if (!data.title || !data.condition || !data.category) fail('Dados incompletos no formulário do Facebook.');
    return { ...data, facebook_id:item.facebook_id, url:itemUrl(item.facebook_id), photos:[] };
  }
  async function setChoice(key) {
    if (current(key) === item[key]) return;
    const e = field(key);
    const match = x => key === 'condition' ? conditions[norm(text(x))] === item[key] : norm(text(x)) === norm(item[key]);
    if (e.tagName === 'SELECT') {
      e.value = one([...e.options].filter(match),'Opção ausente.').value;
      e.dispatchEvent(new Event('change',{bubbles:true}));
    } else {
      click(e);
      const choices = await until(() => {
        const candidates = all('[role=option],[role=menuitem],[role=radio],[role=listbox] [role=button]').filter(match);
        return candidates.length && candidates;
      }, 'Confira a categoria ou condição exata do anúncio.');
      click(one(choices,'Opção ambígua.'));
    }
    await until(() => norm(current(key)) === norm(item[key]),'Seleção não confirmada.');
  }
  function fill(key) {
    const e = field(key);
    const value = String(item[key]);
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value')?.set;
    if (setter) setter.call(e,value);
    else if (e.isContentEditable) e.textContent = value;
    else fail('Campo incompatível.');
    e.dispatchEvent(new Event('input',{bubbles:true}));
    e.dispatchEvent(new Event('change',{bubbles:true}));
  }
  function gallery(root) {
    // Never collect a profile picture or arbitrary images from the rest of the page.
    const header = all('span,label,div',root).find(e =>
      /^(?:fotos|photos)\s*[:·]?\s*(?:[1-9]|10)\s*\/\s*10\b/.test(norm(text(e))) && e.childElementCount < 2);
    if (!header) return [];
    const count = Number(text(header).match(/\d+/)[0]);
    let scope = header.parentElement;
    for (let i=0; scope && scope !== root && i < 6; i++,scope=scope.parentElement) {
      if (scope.querySelector('textarea,[name=title],nav,[role=navigation]')) break;
      const images = all('img',scope);
      if (!images.length) continue;
      if (images.length !== count) return [];
      return images.map(img => img.currentSrc || img.src);
    }
    return [];
  }
  async function attach() {
    const picker = one([...document.querySelectorAll('input[type=file]')].filter(e => /image/.test(e.accept)),
      'Seletor de fotos ausente ou ambíguo.');
    const transfer = new DataTransfer();
    images.forEach((image,index) => {
      const bytes = Uint8Array.from(atob(image), c => c.charCodeAt(0));
      transfer.items.add(new File([bytes],'foto-' + (index+1) + '.jpg',{type:'image/jpeg'}));
    });
    if (!picker.multiple && images.length > 1) fail('Envio de várias fotos indisponível.');
    picker.files = transfer.files;
    picker.dispatchEvent(new Event('change',{bubbles:true}));
    await until(() => all('span,label,div').some(e => e.childElementCount < 3 &&
      new RegExp('(?:fotos|photos)\\s*[:·]?\\s*' + item.photos.length + '\\s*/\\s*10\\b').test(norm(text(e)))) &&
      !all('[role=progressbar],[aria-busy=true]').length, 'Quantidade de fotos não confirmada.',16000);
  }
  async function change(root) {
    if (!item.title || !Number.isFinite(item.price)) fail('Dados do item inválidos.');
    if (edit) {
      const {base} = item;
      const existing = read();
      if (!base || ['title','description','price','category','condition'].some(key => existing[key] !== base[key]))
        fail('O anúncio mudou no Facebook. Atualize antes de editar.');
      if (JSON.stringify(base.groups) !== JSON.stringify(item.groups))
        fail('Edite os grupos pelo Marketplace.');
      if (base.photos.some((id,i) => item.photos[i] !== id)) fail('Só é possível acrescentar fotos na edição.');
    }
    organic(root);
    if (create && !images.length) fail('Falta uma foto para publicação.');
    if (images.length) await attach();
    for (const key of ['category','condition']) await setChoice(key);
    for (const key of ['title','price','description']) {
      if (create || item[key] !== item.base[key]) fill(key);
    }
    await sleep(350);
    guard();
    const ready = read();
    if (Object.keys(fields).some(key => ready[key] !== item[key])) fail('Os campos preenchidos não coincidem com a solicitação.');
    organic(root);
    if (edit) {
      click(button(['atualizar','salvar','salvar alteracoes','update','save','save changes'],root));
      return {submitted:true};
    }
    if (buttons(['avancar','proximo','next'],root).length) {
      click(button(['avancar','proximo','next'],root));
      await until(() => buttons(['publicar','postar','publish','post','list'],root).length, 'Etapa de publicação indisponível.');
    }
    return await publish(root);
  }
  try {
    guard();
    if (!globalThis.marketGuard) {
      globalThis.marketGuard = true;
      document.addEventListener('visibilitychange', () => { if (!document.hidden) globalThis.marketStopped = true; });
    }
    const root = create || edit ? document.body : all('main,[role=main]')[0] || document.body;
    if (seller && action === 'seller') {
      await until(() => rows(root).length || /voce nao tem (?:anuncios|classificados)|you have no listings|nenhum (?:anuncio|classificado) encontrado/.test(norm(text(root))),
        'Lista de anúncios indisponível. Confira a sessão no Facebook.');
      return { rows:rows(root) };
    }
    if (seller && ['groups','share','renew','delete'].includes(action)) {
      await until(() => rows(root).some(r => r.facebook_id === item.facebook_id),'Anúncio não encontrado.');
      return await manage(root);
    }
    if (action === 'confirmation') {
      const receipt = all('[role=status],[role=alert]').map(e => norm(text(e))).join('\n');
      return {receipt};
    }
    if (create && action === 'groups') return groupList(root);
    if (create && action === 'publish') return await publish(root);
    if (edit && action === 'read') {
      await until(() => { try { return read(); } catch { return false; } }, 'Formulário incompleto. Confira o anúncio no Facebook.');
      return {item:read(),gallery:gallery(root)};
    }
    if ((create && action === 'create' && !item.facebook_id) || (edit && action === 'edit')) return await change(root);
    fail('A página não corresponde ao anúncio solicitado.');
  } catch (error) {
    return {not_submitted: create && !publishAttempted, error: error.cause === 'guard' ? error.message : 'Não foi possível validar o formulário do Facebook.'};
  }
}
