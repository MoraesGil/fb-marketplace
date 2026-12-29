const code = document.querySelector('#code');
const enabled = document.querySelector('#enabled');
const next = document.querySelector('#next');
const output = document.querySelector('output');
const store = chrome.storage.local;
async function refresh() {
  const state = await store.get(['enabled','code','status','updated']);
  enabled.checked = Boolean(state.enabled);
  code.placeholder = state.code ? 'Código salvo neste perfil' : 'Cole o código do painel';
  next.disabled = !state.enabled || !state.code;
  output.textContent = !state.enabled ? 'Fila pausada.' : state.status ?
    new Date(state.updated).toLocaleTimeString('pt-BR') + ' · ' + state.status : 'Aguardando a próxima consulta.';
}
document.querySelector('form').onsubmit = async event => {
  event.preventDefault();
  const secret = code.value.trim() || (await store.get('code')).code;
  if (!secret && enabled.checked) {
    output.textContent = 'Informe o código para ativar a fila.';
    return;
  }
  await store.set({enabled:enabled.checked,code:secret || '',status:''});
  code.value = '';
  await refresh();
};
next.onclick = async () => {
  next.disabled = true;
  try { await chrome.runtime.sendMessage('next'); }
  finally { await refresh(); }
};
document.querySelector('#clear').onclick = async () => {
  code.value = '';
  await store.remove(['enabled','code','status','updated']);
  await refresh();
};
chrome.storage.onChanged.addListener(refresh);
await refresh();
