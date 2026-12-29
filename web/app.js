'use strict';

const byId = id => document.getElementById(id);
const login = byId('login');
const app = byId('app');
const editor = byId('editor');
const manage = byId('manage');
const confirmDialog = byId('confirm');
const feed = byId('feed');
const key = 'vitrine.access';
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const statusText = {
  draft: 'Rascunho', suggesting: 'Astra preparando', queued: 'Na fila',
  working: 'Sincronizando', published: 'Publicado', conflict: 'Conflito', error: 'Erro'
};
const filters = [
  ['all', 'Todos', () => true],
  ['draft', 'Rascunhos', item => ['draft', 'suggesting'].includes(item.status)],
  ['published', 'Publicados', item => item.status === 'published'],
  ['review', 'Revisar', item => ['conflict', 'error'].includes(item.status)],
  ['busy', 'Em fila', item => ['queued', 'working'].includes(item.status)]
];

let token = '';
let session = new AbortController();
let model;
let selected = filters[0];
let loading = false;
let busy = false;
let noticeTimer;
let edit;
let confirmAction;
const pending = new Set();

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(label, className, action, title) {
  const node = element('button', className, label);
  node.type = 'button';
  node.onclick = action;
  if (title) {
    node.title = title;
    node.setAttribute('aria-label', title);
  }
  return node;
}

function alertText(node, message = '') {
  node.textContent = message;
  node.hidden = !message;
}

function notify(message) {
  clearTimeout(noticeTimer);
  const notice = byId('notice');
  alertText(notice, message);
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 4500);
}

function promptAction(title, detail, label, action, destructive = false) {
  byId('confirm-title').textContent = title;
  byId('confirm-detail').textContent = detail;
  byId('proceed').textContent = label;
  byId('proceed').classList.toggle('danger', destructive);
  byId('reconcile').hidden = true;
  byId('link-error').textContent = '';
  byId('reconcile-link').value = '';
  confirmAction = action;
  confirmDialog.showModal();
}

byId('proceed').onclick = () => {
  const id = facebookId(byId('reconcile-link').value);
  if (!byId('reconcile').hidden && !id) {
    byId('link-error').textContent = 'Use o link do Marketplace ou o ID numérico.';
    byId('reconcile-link').focus();
    return;
  }
  confirmDialog.close();
  confirmAction(id);
};
for (const close of document.querySelectorAll('.close')) {
  close.onclick = () => {
    const dialog = close.closest('dialog');
    if (dialog === editor) dismissEdit();
    else if (dialog !== manage || !busy) dialog.close();
  };
}
manage.oncancel = event => { if (busy) event.preventDefault(); };

function signOut(message = '') {
  session.abort();
  session = new AbortController();
  token = '';
  selected = filters[0];
  try { localStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  releaseImages(feed);
  releaseImages(byId('pictures'));
  edit = null;
  model = null;
  byId('edit-form').reset();
  byId('link-form').reset();
  for (const id of ['feed', 'pictures', 'groups', 'known-groups', 'filters']) byId(id).replaceChildren();
  pending.clear();
  loading = busy = false;
  app.hidden = true;
  byId('loading').hidden = false;
  byId('network').hidden = byId('empty').hidden = byId('filtered').hidden = true;
  byId('notice').hidden = true;
  login.hidden = false;
  byId('token').value = '';
  alertText(login.querySelector('.error'), message);
  byId('token').focus();
}

async function request(path, method = 'GET', body, binary = false) {
  const headers = { Authorization: 'Bearer ' + token };
  if (body != null && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  let response;
  const signal = session.signal;
  try {
    response = await fetch('/api/' + path, {
      method, headers, body, signal, cache: 'no-store', mode: 'same-origin', redirect: 'error'
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error('Sem resposta do servidor. Confira a conexão e atualize o feed.');
  }
  if (response.status === 401 || response.status === 403) {
    signOut('Chave inválida ou expirada. Entre novamente.');
    throw new Error('Acesso recusado.');
  }
  if (binary && response.ok) return response.blob();
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || 'A solicitação falhou. Atualize o feed.');
  if (data == null && response.status !== 204) throw new Error('Resposta inesperada do servidor.');
  return data;
}

async function loadFeed() {
  if (!token || loading) return;
  const current = session;
  const snapshot = revision;
  loading = true;
  try {
    const result = await request('feed');
    if (current !== session || revision !== snapshot) return;
    if (!Array.isArray(result?.items) || !Array.isArray(result?.groups)) {
      throw new Error('Não foi possível abrir o feed.');
    }
    if (!model) {
      try { localStorage.setItem(key, token); }
      catch { notify('O navegador não salvou sua chave. Ela será pedida ao recarregar.'); }
      byId('token').value = '';
      login.hidden = true;
      app.hidden = false;
    }
    model = result;
    byId('network').hidden = true;
    byId('loading').hidden = true;
    render();
  } catch (error) {
    if (current !== session) return;
    if (!model) {
      login.hidden = false;
      alertText(login.querySelector('.error'), error.message);
      token = '';
    } else {
      byId('network').querySelector('span').textContent = error.message;
      byId('network').hidden = false;
    }
  } finally {
    if (current === session) loading = false;
  }
}

byId('login-form').onsubmit = async event => {
  event.preventDefault();
  if (loading || !byId('token').value.trim()) return;
  token = byId('token').value.trim();
  const submit = event.currentTarget.querySelector('button');
  submit.disabled = true;
  submit.textContent = 'Entrando…';
  alertText(login.querySelector('.error'));
  await loadFeed();
  submit.disabled = false;
  submit.textContent = 'Entrar';
};
byId('logout').onclick = () => signOut();
byId('retry').onclick = loadFeed;

// Only the currently visible part of the feed should fetch and hold photo blobs.
const photoObserver = typeof IntersectionObserver === 'undefined' ? {
  observe(image) { queueMicrotask(() => { if (image.isConnected) fetchPhoto(image); }); },
  unobserve() {}
} : new IntersectionObserver(entries => {
  for (const entry of entries) {
    const image = entry.target;
    if (!image.isConnected) continue;
    if (entry.isIntersecting) fetchPhoto(image);
    else releasePhoto(image);
  }
}, { rootMargin: '460px 100px' });

function releasePhoto(image) {
  if (image.src.startsWith('blob:')) URL.revokeObjectURL(image.src);
  image.removeAttribute('src');
  image.job = null;
}

function releaseImages(container) {
  for (const image of container.querySelectorAll('img')) {
    photoObserver.unobserve(image);
    releasePhoto(image);
  }
}

async function fetchPhoto(image) {
  if (image.job || image.hasAttribute('src')) return;
  const job = image.job = {};
  const current = session;
  try {
    const blob = image.file || await request('media/' + encodeURIComponent(image.media), 'GET', null, true);
    if (current !== session || image.job !== job || !image.isConnected) return;
    image.src = URL.createObjectURL(blob);
    if (image.decode) await image.decode();
  } catch {
    if (current !== session || image.job !== job || !image.isConnected) return;
    photoObserver.unobserve(image);
    releasePhoto(image);
    const text = image.file ? 'Prévia indisponível' : 'Recarregar foto';
    const fallback = button(text, 'text', () => {
      fallback.replaceWith(image);
      photoObserver.observe(image);
    });
    image.replaceWith(fallback);
  } finally {
    if (image.job === job) image.job = null;
  }
}

function photo(source, alt) {
  const image = element('img');
  image.alt = alt;
  image.decoding = 'async';
  image.file = source.file;
  image.media = source.id;
  photoObserver.observe(image);
  return image;
}

function carousel(item) {
  const frame = element('div', 'gallery');
  frame.role = 'region';
  frame.setAttribute('aria-label', 'Fotos do anúncio');
  const strip = element('div', 'strip');
  const photos = item.photos || [];
  if (!photos.length) {
    frame.append(element('p', 'missing', 'Sem foto'));
    return frame;
  }
  photos.forEach((id, index) => {
    const slide = element('div', 'slide');
    slide.append(photo({ id }, (item.title || 'Produto') + ' · Foto ' + (index + 1)));
    strip.append(slide);
  });
  frame.append(strip);
  if (photos.length < 2) return frame;

  let index = 0;
  const move = offset => strip.scrollTo({ left: (index + offset) * strip.clientWidth });
  const previous = button('‹', 'arrow prev', () => move(-1), 'Foto anterior');
  const next = button('›', 'arrow next', () => move(1), 'Próxima foto');
  const counter = element('span', 'counter');
  counter.setAttribute('aria-live', 'polite');
  const dots = element('div', 'dots');
  dots.setAttribute('aria-hidden', 'true');
  for (const id of photos) dots.append(element('span'));
  frame.append(previous, next, counter, dots);
  function update() {
    index = Math.max(0, Math.min(photos.length - 1, Math.round(strip.scrollLeft / (strip.clientWidth || 1))));
    previous.disabled = index === 0;
    next.disabled = index === photos.length - 1;
    counter.textContent = (index + 1) + ' / ' + photos.length;
    [...dots.children].forEach((dot, i) => dot.classList.toggle('active', i === index));
  }
  strip.tabIndex = 0;
  strip.setAttribute('aria-label', 'Use as setas para navegar pelas fotos');
  strip.onscroll = update;
  strip.onkeydown = event => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      move(event.key === 'ArrowRight' ? 1 : -1);
    }
  };
  update();
  return frame;
}

function facebookLink(item) {
  const id = String(item.facebook_id || '');
  if (!/^\d+$/.test(id)) return null;
  const anchor = element('a', 'text', 'Ver no Facebook ↗');
  anchor.href = 'https://www.facebook.com/marketplace/item/' + id + '/';
  anchor.rel = 'noreferrer noopener';
  anchor.target = '_blank';
  return anchor;
}

function comparison(item) {
  const details = element('details', 'remote');
  details.append(element('summary', '', 'Conferir versão do Facebook'));
  const other = item.remote;
  if (other.photos?.length) details.append(carousel(other));
  details.append(element('strong', '', other.title), element('p', '', currency.format(other.price)),
    element('p', 'hint', [other.category, other.condition].filter(Boolean).join(' · ')),
    element('p', 'description', other.description));
  if (other.groups?.length) {
    const groups = other.groups.map(id => model.groups.find(group => group.id === id)?.name || id);
    details.append(element('p', 'hint', groups.join(' · ')));
  }
  return details;
}

function itemUrl(item) {
  return 'items/' + encodeURIComponent(item.id);
}

async function itemAction(item, action, article, message, extra = {}) {
  if (pending.has(item.id)) return;
  pending.add(item.id);
  const current = session;
  const controls = article.querySelectorAll('.actions button');
  controls.forEach(node => { node.disabled = true; });
  const errorBox = article.querySelector('.error');
  alertText(errorBox);
  try {
    const updated = await request(itemUrl(item) + '/' + action, 'POST', { version: item.version, ...extra });
    if (current !== session) return;
    applyItem(updated);
    notify(message);
  } catch (error) {
    if (current !== session) return;
    alertText(errorBox, error.message);
    if (!article.isConnected) notify(error.message);
    await loadFeed();
  } finally {
    pending.delete(item.id);
    controls.forEach(node => { node.disabled = false; });
  }
}

function makeCard(item) {
  const article = element('article');
  article.dataset.id = item.id;
  const header = element('div', 'bar card-head');
  const status = element('span', 'badge', statusText[item.status] || 'Revisar');
  status.dataset.state = item.status;
  header.append(status);
  if (item.index != null) header.append(element('span', 'variant', 'Variante ' + item.index));
  const when = new Date(item.updated_at);
  if (Number.isFinite(when.getTime())) {
    const time = element('time', '', dateTime.format(when));
    time.dateTime = when.toISOString();
    header.append(time);
  }
  article.append(header, carousel(item));
  const body = element('div', 'copy');
  const title = item.title || (item.status === 'suggesting' ? 'Preparando anúncio…' : 'Sem título');
  body.append(element('h2', '', title));
  body.append(element('strong', 'price', !Number(item.price) ? 'Preço a definir' : currency.format(item.price)));
  const metadata = [item.category, item.condition].filter(Boolean);
  if (item.groups?.length) metadata.push(item.groups.length === 1 ? '1 grupo' : item.groups.length + ' grupos');
  if (metadata.length) body.append(element('p', 'hint', metadata.join(' · ')));
  const family = model.items.filter(sibling => item.product_id && sibling.product_id === item.product_id);
  if (family.length > 1 || item.groups?.length) {
    const list = element('details','destinations');
    list.append(element('summary','',family.length > 1 ? 'Variantes e grupos' : 'Ver grupos'));
    for (const variant of (family.length ? family : [item]).sort((a,b) => a.index-b.index)) {
      const row = element('section');
      row.append(element('strong','','Variante ' + variant.index + (variant.id === item.id ? ' · atual' : '')));
      row.append(element('p','',variant.title));
      const groups = variant.groups.map(id => model.groups.find(group => group.id === id)?.name || 'Grupo ' + id);
      row.append(element('p','hint',groups.join(' · ') || 'Sem grupos registrados'));
      const link = facebookLink(variant);
      if (link && variant.id !== item.id) row.append(link);
      list.append(row);
    }
    body.append(list);
  }
  if (item.description) {
    const description = element('p', 'description', item.description);
    body.append(description);
    if (item.description.length > 220 || item.description.split('\n').length > 4) {
      description.classList.add('short');
      const toggle = button('Ler mais', 'text more', () => {
        const short = description.classList.toggle('short');
        toggle.textContent = short ? 'Ler mais' : 'Ler menos';
        toggle.setAttribute('aria-expanded', String(!short));
      });
      toggle.setAttribute('aria-expanded', 'false');
      body.append(toggle);
    }
  }
  if (item.message) body.append(element('p', 'message', item.message));
  const link = facebookLink(item);
  if (link) body.append(link);
  if (item.status === 'conflict' && item.remote) body.append(comparison(item));

  const actions = element('div', 'actions');
  const perform = (action, message) => itemAction(item, action, article, message);
  const locked = ['queued', 'working'].includes(item.status) || (item.status === 'suggesting' && model.ai_online);
  const local = !item.facebook_id;
  if (item.status === 'queued') {
    actions.append(button('Cancelar envio', 'secondary', () => perform('cancel', 'Ação cancelada.')));
  }
  if (item.status === 'draft' && local) {
    const approve = button('Aprovar publicação', 'approve', () => perform('approve', 'Aprovado para publicação.'));
    const heart = element('span', 'heart', '♡︎');
    heart.setAttribute('aria-hidden', 'true');
    approve.prepend(heart);
    actions.append(approve);
  }
  if (item.status === 'conflict') {
    if (item.remote) actions.append(button('Usar versão do Facebook', 'secondary', () =>
      promptAction('Usar a versão do Facebook?', 'As alterações locais deste anúncio serão substituídas.', 'Substituir',
        () => perform('accept-remote', 'Versão do Facebook aceita.'), true)));
  }
  if (item.status === 'error' && local) {
    body.append(element('p', 'hint', 'Se a publicação ficou sem confirmação, confira o Facebook e importe o link antes de tentar novamente.'));
    actions.append(button('Vincular publicação', 'secondary', () => {
      promptAction('Vincular publicação?', 'Confira se o anúncio do Facebook corresponde a “' + title + '”.',
        'Vincular', id => itemAction(item, 'reconcile', article, 'Vínculo solicitado.', { facebook_id: id }));
      byId('reconcile').hidden = false;
      byId('reconcile-link').focus();
    }));
  }
  if (!locked) {
    const editable = !item.uncertain && item.status !== 'conflict' && (local || !!item.base);
    if (editable) actions.append(button('Editar', 'secondary', () => openEdit(item)));
    if (!local) {
      if (item.status === 'published') {
        actions.append(button('Renovar', 'secondary', () => perform('renew', 'Renovação solicitada ao Facebook.')));
      }
      actions.append(button('Atualizar', 'text', () => perform('refresh', 'Atualização solicitada.')));
    } else if (item.status === 'draft' && item.photos?.length) {
      actions.append(button('Sugerir com Astra', 'text', () =>
        promptAction('Gerar novas sugestões?', 'O Astra receberá as fotos para sugerir os detalhes do anúncio. Revise os dados gerados.', 'Gerar sugestões',
          () => perform('suggest', 'Sugestões solicitadas.'))));
    }
    if (editable) actions.append(button('Excluir', 'text delete', () =>
      promptAction('Excluir ' + (local ? 'rascunho' : 'anúncio') + '?',
        '“' + title + '” ' + (local ? 'será removido da Vitrine.' : 'será removido do Facebook e da Vitrine.') + ' Esta ação não pode ser desfeita.',
        'Excluir', () => perform('delete', local ? 'Rascunho excluído.' : 'Exclusão solicitada.'), true)));
  }
  const error = element('p', 'error');
  error.hidden = true;
  error.role = 'alert';
  body.append(actions, error);
  article.append(body);
  return article;
}

let revision = 0;

function applyItem(item) {
  revision++;
  const index = model.items.findIndex(other => other.id === item.id);
  if (index < 0) model.items.unshift(item);
  else model.items[index] = item;
  render();
}

function showFilter(filter) {
  selected = filter;
  render();
  byId('inicio').scrollIntoView();
}

function connection(label, online) {
  for (const id of label === 'Facebook' ? ['bridge', 'facebook-status'] : ['astra', 'astra-status']) {
    const line = byId(id);
    line.textContent = label + (online ? ' conectado' : ' indisponível');
    line.className = online ? 'online' : 'offline';
  }
}

function render() {
  const items = model.items.filter(item => item.status !== 'deleted');
  connection('Facebook', model.bridge_online);
  connection('Astra', model.ai_online);
  byId('offline').hidden = model.bridge_online;
  alertText(byId('pending'), model.pending ? (model.pending === 1 ? '1 ação pendente' : model.pending + ' ações pendentes') : '');
  alertText(byId('sync-status'), model.last_message);
  byId('empty').hidden = !!items.length;
  const tabs = byId('filters');
  filters.forEach((filter, index) => {
    let control = tabs.children[index];
    if (!control) {
      control = button(filter[1], 'tab', () => showFilter(filter));
      control.append(element('span'));
      tabs.append(control);
    }
    control.setAttribute('aria-pressed', String(filter === selected));
    control.lastElementChild.textContent = items.filter(filter[2]).length;
  });
  const visible = items.filter(selected[2]);
  byId('filtered').hidden = !items.length || !!visible.length;
  const old = new Map([...feed.children].map(article => [article.dataset.id, article]));
  visible.forEach((item, position) => {
    let card = old.get(item.id);
    old.delete(item.id);
    const signature = JSON.stringify([item, model.ai_online, model.groups, model.items.filter(x => x.product_id && x.product_id === item.product_id).map(x => [x.id,x.version])]);
    if (card?.signature !== signature) {
      if (card) {
        releaseImages(card);
        card.remove();
      }
      card = makeCard(item);
      card.signature = signature;
    }
    if (feed.children[position] !== card) feed.insertBefore(card, feed.children[position] || null);
  });
  for (const card of old.values()) {
    releaseImages(card);
    card.remove();
  }
  if (manage.open || editor.open) fillGroups();
}

function openManage() {
  if (!model) return;
  alertText(manage.querySelector('.error'));
  byId('link-form').reset();
  const parent = byId('parent');
  parent.replaceChildren(new Option('Produto independente', ''));
  for (const item of model.items) {
    if (!item.facebook_id || item.status === 'deleted') continue;
    const label = [item.title || 'Sem título', item.index != null ? 'Variante ' + item.index : null, item.facebook_id]
      .filter(Boolean).join(' · ');
    parent.append(new Option(label, item.id));
  }
  manage.showModal();
  manage.scrollTop = 0;
  fillGroups();
}

function facebookId(value) {
  const text = value.trim();
  if (/^\d+$/.test(text)) return text;
  try {
    const url = new URL(text);
    if (url.protocol === 'https:' && /^(www\.|m\.|web\.)?facebook\.com$/i.test(url.hostname)) {
      return url.pathname.match(/^\/marketplace\/item\/(\d+)\/?$/)?.[1];
    }
  } catch { /* An invalid URL is handled inline. */ }
}

async function sync(path, body) {
  if (busy) return;
  const error = manage.querySelector('.error');
  const current = session;
  busy = true;
  const controls = manage.querySelectorAll('button, input, select');
  controls.forEach(node => { node.disabled = true; });
  alertText(error);
  try {
    await request(path, 'POST', body);
    if (current !== session) return;
    manage.close();
    notify(path === 'sync' ? 'Importação solicitada.' : 'Atualização dos grupos solicitada.');
    if (path === 'sync') showFilter(filters[0]);
    await loadFeed();
  } catch (reason) {
    if (current === session) {
      alertText(error, reason.message);
      error.scrollIntoView({ block: 'nearest' });
    }
  } finally {
    busy = false;
    controls.forEach(node => { node.disabled = false; });
  }
}

for (const id of ['settings', 'connections', 'details', 'import', 'first-import']) byId(id).onclick = openManage;
byId('show-all').onclick = () => showFilter(filters[0]);
byId('sync').onclick = () => sync('sync', {});
byId('get-groups').onclick = () => sync('groups', {});
byId('link-form').onsubmit = event => {
  event.preventDefault();
  const id = facebookId(byId('link').value);
  if (!id) {
    alertText(manage.querySelector('.error'), 'Use o link completo do anúncio no Marketplace ou o ID numérico.');
    byId('link').focus();
    return;
  }
  const body = { facebook_id: id };
  if (byId('parent').value) body.parent_id = byId('parent').value;
  sync('sync', body);
};

function updateGroupCount() {
  const size = edit.groups.size;
  byId('group-count').textContent = size + ' / ' + model.limit;
  for (const checkbox of byId('groups').querySelectorAll('input')) {
    checkbox.disabled = (edit.item.facebook_id && edit.item.groups.includes(checkbox.value))
      || (!checkbox.checked && size >= model.limit);
  }
}

function fillGroups() {
  if (manage.open) {
    byId('group-status').textContent = 'Escolha até ' + model.limit + ' grupos ao editar cada anúncio.';
    byId('known-groups').replaceChildren(...model.groups.map(group => element('li', '', group.name)));
  }
  if (!edit?.item || !editor.open) return;
  const signature = JSON.stringify([model.groups, model.limit]);
  if (edit.groupSnapshot === signature) return;
  edit.groupSnapshot = signature;
  const groups = new Map(model.groups.map(group => [group.id, group.name]));
  for (const id of edit.groups) {
    if (!groups.has(id)) groups.set(id, 'Grupo associado fora da lista (' + id + ')');
  }
  byId('group-hint').textContent = edit.item.facebook_id ? 'Acrescente grupos em uma edição separada. Grupos já vinculados não podem ser removidos aqui.' : groups.size
    ? 'Escolha onde também anunciar este produto.'
    : 'Atualize a lista para escolher onde também anunciar.';
  const options = [];
  for (const [id, name] of groups) {
    const label = element('label', 'choice');
    const box = element('input');
    box.type = 'checkbox';
    box.value = id;
    box.checked = edit.groups.has(id);
    box.onchange = () => {
      if (box.checked) edit.groups.add(id);
      else edit.groups.delete(id);
      updateGroupCount();
    };
    label.append(box, element('span', '', name));
    options.push(label);
  }
  byId('groups').replaceChildren(...options);
  updateGroupCount();
}

byId('reload-groups').onclick = async event => {
  const control = event.currentTarget;
  if (busy) return;
  const current = edit;
  control.disabled = true;
  try {
    await request('groups', 'POST', {});
    if (edit !== current) return;
    byId('group-feedback').textContent = 'Solicitação enviada. A lista será atualizada aqui.';
    await loadFeed();
  } catch (error) {
    if (edit === current) byId('group-feedback').textContent = error.message;
  } finally {
    control.disabled = false;
  }
};

function movePhoto(index, offset) {
  const [source] = edit.photos.splice(index, 1);
  edit.photos.splice(index + offset, 0, source);
  edit.dirty = true;
  renderPhotos();
  byId('pictures').children[index + offset].querySelector('button:enabled')?.focus();
}

function renderPhotos() {
  const pictures = byId('pictures');
  releaseImages(pictures);
  pictures.replaceChildren();
  edit.photos.forEach((source, index) => {
    const row = element('div', 'photo-row');
    const number = index + 1;
    const thumb = element('div', 'thumb');
    thumb.append(photo(source, 'Foto ' + number));
    const fixed = edit.item?.facebook_id ? edit.item.photos.length : 0;
    const up = button('↑', 'icon', () => movePhoto(index, -1), 'Mover foto ' + number + ' para cima');
    const down = button('↓', 'icon', () => movePhoto(index, 1), 'Mover foto ' + number + ' para baixo');
    up.disabled = index <= fixed;
    down.disabled = number === edit.photos.length;
    const remove = button('×', 'icon delete', () => {
      edit.photos.splice(index, 1);
      edit.dirty = true;
      renderPhotos();
      byId('pick').focus();
    }, 'Remover foto ' + number);
    row.append(thumb, element('span', '', index ? 'Foto ' + number : 'Capa'));
    if (index >= fixed) row.append(up, down, remove);
    pictures.append(row);
  });
  byId('pick').hidden = edit.photos.length >= 10;
  byId('count').textContent = edit.photos.length + ' / 10';
}

byId('pick').onclick = () => byId('files').click();
byId('files').onchange = event => {
  const files = [...event.target.files];
  event.target.value = '';
  const error = byId('photo-error');
  alertText(error);
  if (!edit || !files.length || busy) return;
  if (files.length + edit.photos.length > 10) return alertText(error, 'Selecione até 10 fotos por anúncio.');
  if (files.some(file => !/\.(jpe?g|png|webp|heic)$/i.test(file.name) && !['image/jpeg','image/webp','image/png','image/heic'].includes(file.type))) {
    return alertText(error, 'Selecione fotos JPEG, PNG, WebP ou HEIC.');
  }
  if (files.some(file => !file.size || file.size > 15 * 1024 * 1024)) {
    return alertText(error, 'Cada foto deve ter conteúdo e até 15 MB.');
  }
  edit.photos.push(...files.map(file => ({ file })));
  edit.dirty = true;
  renderPhotos();
};

function openEdit(item = null) {
  if (!model || busy) return;
  edit = { item, groups: new Set(item?.groups), photos: (item?.photos || []).map(id => ({ id })), dirty: false };
  const published = Boolean(item?.facebook_id);
  byId('edit-form').reset();
  byId('editor-title').textContent = item ? 'Editar anúncio' : 'Novo anúncio';
  byId('fields').hidden = !item;
  byId('title').value = item?.title || '';
  byId('price').value = !item?.price ? '' : String(item.price).replace('.', ',');
  byId('condition').value = item?.condition || '';
  byId('category').value = item?.category || '';
  byId('description').value = item?.description || '';
  byId('save').textContent = published ? 'Salvar e sincronizar' : item ? 'Salvar rascunho' : 'Criar rascunho';
  byId('group-feedback').textContent = '';
  byId('ai-info').textContent = published ? 'Em anúncios publicados, você só pode acrescentar fotos ao final. As novas fotos serão enviadas ao Facebook.'
    : (item ? 'Novas fotos vão para o Astra e podem gerar outras sugestões.' : 'As fotos serão enviadas ao Astra para sugerir os detalhes do anúncio.')
      + (model.ai_online ? '' : ' O Astra está indisponível agora.');
  byId('edit-info').textContent = published ? 'A edição será enviada ao Facebook pela ponte de conexão.'
    : 'A publicação requer sua aprovação no feed.';
  alertText(byId('photo-error'));
  alertText(editor.querySelector('footer .error'));
  editor.showModal();
  editor.scrollTop = 0;
  renderPhotos();
  fillGroups();
}

for (const id of ['new', 'start']) byId(id).onclick = () => {
  openEdit();
  if (edit) byId('files').click();
};

function closeEdit() {
  editor.close();
  releaseImages(byId('pictures'));
  byId('pictures').replaceChildren();
  edit = null;
}

function dismissEdit() {
  if (busy) return;
  if (edit?.dirty) {
    promptAction('Descartar alterações?', 'As alterações que você fez aqui serão perdidas.', 'Descartar', closeEdit, true);
  } else closeEdit();
}

editor.oncancel = event => {
  if (event.target !== editor) return;
  event.preventDefault();
  dismissEdit();
};
byId('edit-form').oninput = () => { if (edit) edit.dirty = true; };

function editPayload(item) {
  if (!item) return {};
  const raw = byId('price').value.trim();
  const price = /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(raw)
    ? raw.replaceAll('.', '').replace(',', '.') : raw.replace(',', '.');
  if (price && (!/^\d+(\.\d{1,2})?$/.test(price) || !Number.isFinite(Number(price)))) {
    throw new Error('Informe um preço em reais inteiros, como 150.');
  }
  if (edit.groups.size > model.limit) throw new Error('Escolha até ' + model.limit + ' grupos.');
  if (price && !Number.isInteger(Number(price)) && Number(price) !== item.price) {
    throw new Error('Informe o novo preço em reais inteiros, sem centavos.');
  }
  const payload = {
    version: item.version, title: byId('title').value.trim(), description: byId('description').value.trim(),
    category: byId('category').value.trim(), price: Number(price), condition: byId('condition').value, groups: [...edit.groups]
  };
  if (item.facebook_id && payload.groups.length > item.groups.length) {
    const changed = ['title', 'description', 'category', 'price', 'condition'].some(field =>
      payload[field] !== (item[field] ?? ''));
    if (changed || edit.photos.length !== item.photos.length) {
      throw new Error('Salve os novos grupos separadamente das alterações de fotos e dados.');
    }
  }
  return payload;
}

byId('edit-form').onsubmit = async event => {
  event.preventDefault();
  if (!edit || busy) return;
  const current = edit;
  const item = edit.item;
  const error = editor.querySelector('footer .error');
  const save = byId('save');
  const label = save.textContent;
  alertText(error);
  busy = true;
  editor.querySelector('.body').inert = true;
  editor.querySelector('.close').disabled = save.disabled = true;
  try {
    if (!edit.photos.length && !item?.facebook_id) throw new Error('Adicione pelo menos uma foto.');
    const body = editPayload(item);
    const uploads = edit.photos.filter(source => !source.id);
    for (const [index, source] of uploads.entries()) {
      save.textContent = 'Enviando foto ' + (index + 1) + ' de ' + uploads.length + '…';
      const data = new FormData();
      data.set('file', source.file);
      const uploaded = await request('media', 'POST', data);
      if (current !== edit) return;
      if (!uploaded?.id) throw new Error('Não foi possível enviar a foto.');
      source.id = uploaded.id;
    }
    body.photos = edit.photos.map(source => source.id);
    save.textContent = 'Salvando…';
    const result = item ? await request(itemUrl(item), 'PUT', body) : await request('items', 'POST', body);
    if (current !== edit) return;
    closeEdit();
    if (!item) selected = filters[0];
    applyItem(result);
    if (!item) byId('inicio').scrollIntoView();
    notify(item ? item.facebook_id ? 'Alterações salvas para sincronização.' : 'Rascunho salvo.' : 'Rascunho criado.');
  } catch (reason) {
    if (current === edit) alertText(error, reason.message);
  } finally {
    busy = false;
    editor.querySelector('.body').inert = false;
    editor.querySelector('.close').disabled = save.disabled = false;
    save.textContent = label;
  }
};

try { token = localStorage.getItem(key) || ''; } catch { /* Use a session-only key. */ }
if (token) loadFeed();
else login.hidden = false;
setInterval(() => { if (token && !document.hidden) loadFeed(); }, 8000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadFeed(); });
