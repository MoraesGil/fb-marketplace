# Vitrine · Facebook Marketplace

Painel privado para uma pessoa e um perfil do Chrome. O servidor em Rust reúne o feed, os rascunhos, as mídias e a fila. A extensão Manifest V3 usa a interface do Marketplace em uma aba inativa. A sessão do Facebook permanece no perfil em que a extensão foi instalada.

```text
Fotos no celular ou no CLI → Vitrine → sugestão do Astra → rascunho
                                                            ↓
                              revisão de preço, estado e grupos + ♡
                                                            ↓
Feed e MySQL ← releitura do item ← Facebook ← Chrome ← fila local
```

## Primeiro acesso no Mac

1. Use Docker Compose v2, OpenSSL e Rust com edição 2024. Execute `./scripts/setup.sh` na raiz. O instalador cria as chaves no primeiro uso, compila a imagem e inicia a API com MySQL. A porta 38471 fica em loopback. O banco não expõe porta no host.
2. No Mac com OrbStack, abra [Vitrine local](https://fb-marketplace.local/). O endereço de loopback é `http://127.0.0.1:38471/`. Para o celular com acesso à rede privada, DNS e certificado da ponte, use [Vitrine na Tailnet](https://fb-marketplace.tail/) depois de configurar a rota.
3. Abra `scripts/copiar-chave.command` e escolha **1**. Cole a chave no feed. O navegador a mantém no armazenamento local até você sair. Use apenas dispositivos confiáveis. A chave dá controle sobre publicações e exclusões.
4. No perfil **Default**, confira a conta ativa no Facebook. Em `chrome://extensions`, ative o modo do desenvolvedor e use **Carregar sem compactação**. Selecione a pasta `extension` deste projeto. Abra a extensão **Marketplace local**. Rode o mesmo arquivo de cópia, escolha **2**, cole o código, ative a fila e salve. A extensão processa uma tarefa por minuto. Para interromper, desative a fila em suas opções. Confira a conta antes de retomar. Só conecte um perfil por servidor.
5. Para sugestões, leia [Assistente](docs/assistant.md) e execute `scripts/install-assistant.sh`. O serviço usa `gpt-6.3-astra` em esforço baixo via Codex CLI autenticado com ChatGPT. As fotos dos rascunhos vão ao modelo e consomem a cota da conta. O assistente não recebe os dados do Facebook. Pode levar alguns minutos. Revise inclusive a categoria. O formulário pode exigir o nome exato exibido na conta.
6. Para usar a [skill](docs/skill.md), execute `cargo build --locked --bin vitrine`. Confira a conexão com `./target/debug/vitrine feed | jq '{ai_online,bridge_online,pending}'`.

O servidor usa três chaves independentes para a interface, a extensão e o assistente. Não compartilhe o arquivo `.env` ou a saída de `docker compose config`. Para trocar uma chave de aplicação, atualize a entrada correspondente, recrie o serviço app e configure de novo o cliente afetado. Se trocar a chave de IA, rode o instalador de novo.

## Teste seguro

- Entre no feed, abra **•••** e confira o estado das conexões. Comece com **Importar anúncio** pelo link de um item seu e confira o resultado com o Facebook. Em seguida, use **Atualizar grupos**. Esse fluxo só lê dados.
- Use **Novo anúncio** e envie as fotos de um único produto. O servidor converte JPEG, HEIC, WebP e PNG em JPEG orientado sem metadados, com até 2400 pixels no maior lado. São até dez fotos de 15 MiB por arquivo. A ponte limita o total de fotos novas por envio a 28 MB após conversão.
- Confira título, preço, descrição, condição, fotos, categoria e destinos. **Aprovar publicação** envia o rascunho para a fila. Em anúncio já publicado, **Salvar** envia a edição. Uma tarefa que ainda aguarda execução pode ser cancelada. Se a conexão cair depois do envio, confira o Facebook antes de vincular o item pelo ID. Não repita a publicação às cegas.
- Use **Atualizar** para reler o anúncio. A extensão consulta também itens publicados com mais de 15 minutos desde a última leitura, um por vez, com intervalo mínimo de dois minutos entre consultas automáticas e prioridade para ações manuais. Uma divergência com edição pendente exige revisão. O status publicado indica que o anúncio foi localizado no painel do vendedor. A moderação e a visibilidade pública dependem do Facebook.
- **Excluir** pede confirmação. A exclusão de um rascunho é local. A de um anúncio publicado requer confirmação do Marketplace. **Renovar** usa a opção nativa, quando disponível.

## Grupos e variantes

A extensão procura **Anunciar em mais locais** no primeiro anúncio visível do vendedor. Só lista grupos visíveis com identificador verificável. O teto local é 20 destinos por anúncio ou um limite menor indicado pela tela. A confirmação dos destinos é feita no formulário. A lista no feed registra os grupos escolhidos pela Vitrine. Alterações de grupos externas podem não aparecer. Para acrescentar destinos a um anúncio publicado, salve os grupos em uma edição separada.

Ao importar um novo link, use **Vincular como variante de** para associar outro anúncio existente ao produto. Cada entrada mantém UUID local, índice inteiro, ID do Facebook e link. O cartão permite conferir os grupos por variante. Alterações locais de preço entre variantes vinculadas admitem diferença de até R$ 10. Uma leitura externa preserva o preço encontrado. Não há geração de duplicatas, variação automática de preço ou título, ou exclusão para republicar.

## Disponibilidade e limites

- Deixe o Mac acordado, o OrbStack em execução e a sessão do macOS aberta. A fila do Facebook depende de uma janela normal do Chrome com a conta correta conectada. O painel e o banco reiniciam pelo Compose. O assistente reinicia no login do usuário. A fila persiste se o Chrome fechar.
- O perfil mantém a sessão. A aplicação não pede senha, cookie, chave da Meta ou permissão de depuração. A extensão tem acesso às páginas Facebook autorizadas e às imagens do CDN. Se a aba for ativada, ela interrompe os próximos passos. Mudanças de layout, falta de identificação segura, oferta paga ou pedido de verificação podem impedir uma ação. Confira os termos aplicáveis à conta antes de usar a automação.
- A importação coletiva examina até dez itens visíveis por consulta. Para outros itens, importe pelo link. Uma galeria remota pode conter apenas miniaturas. Sem galeria completa, a Vitrine preserva as fotos já conhecidas. Em anúncio publicado, o envio aceita acrescentar fotos mantendo a ordem anterior. Remoção ou reordenação de fotos publicadas deve ser feita no Facebook e conferida após atualizar. Uma exclusão externa não é inferida pela ausência de um resultado.
- O Lightpanda pode testar a interface web. A extensão depende das APIs do Chrome. O projeto dispensa o CuaDriver. O fluxo usa classificados orgânicos. Não inclui anúncios pagos, monitor de mensagens, respostas automáticas ou negociação.
- Os diretórios `data/mysql` e `data/media` persistem ao lado de `compose.yaml`. O banco usa uma linha de estado transacional para este uso pessoal. As mídias são deduplicadas por conteúdo. Itens excluídos saem do feed, mas os arquivos permanecem em disco. Para backup consistente pare os serviços e copie de forma protegida os dois diretórios e o arquivo `.env`. Não envie essas cópias ao Git.
- A adoção permanente do contêiner `fb-marketplace` na porta interna 8080 e a publicação privada são geridas por local-mcp e Tail Bridge. Depois de recriar o contêiner, confira o ID, adote o novo contêiner, planeje e confirme a rota novamente. Nenhum túnel público é necessário.

## Testes

```sh
cargo test --locked
cargo clippy --all-targets --locked -- -D warnings
./scripts/check-api.sh
npm install --prefix .temp --ignore-scripts jsdom@29.1.1 playwright-core@1.62.1
.temp/node_modules/.bin/playwright-core install chromium
export NODE_PATH="$PWD/.temp/node_modules"
node --test extension/tests/*.test.*
node tests/feed.cjs
node tests/chromium.cjs
```

Os testes Node usam Node 26 e páginas simuladas. O teste da extensão carrega um perfil descartável offline. A integração da API usa um projeto Compose temporário na porta 38472 com chaves e volumes próprios. Execute uma vez por vez. O teste de persistência recria os contêineres antes de remover somente os volumes de teste. A aprovação e a edição reais no Facebook dependem de validação no perfil do vendedor.

Fluxos inspirados no [marketplace-skill](https://github.com/maverickmaltin/marketplace-skill). Consulte também [como carregar uma extensão local](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world).
