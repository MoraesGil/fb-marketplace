# Assistente de rascunhos no Mac

Fotos do produto → fila local → Codex CLI → rascunho → revisão manual

Ao ativar o assistente, as tarefas pendentes e as novas tarefas de sugestão enviam as fotos do produto ao Codex da conta ChatGPT. Use somente fotos autorizadas e sem dados pessoais. Cada tarefa pode consumir a cota da conta. O assistente nunca publica anúncios.

O worker lê a fila a cada quatro segundos. Usa apenas os IDs de fotos do produto e um pedido fixo em PT-BR. O servidor fornece JPEG sem metadados e preenche apenas os campos vazios. Sem indicação explícita, a condição fica em branco e o preço fica em zero. Revise todos os campos antes de aprovar.

## Ativação opcional

1. Inicie a API local. Confira a sessão com `codex login status`. A integração usa o login ChatGPT e requer o Codex CLI com os recursos da versão 0.171.0.
2. Na raiz do projeto, proteja o arquivo `.env` com `chmod 600 .env`. Use o mesmo `MARKETPLACE_AI_TOKEN` configurado no servidor. A URL padrão é `http://127.0.0.1:38471`. Para mudar a porta, defina `MARKETPLACE_AI_URL` no mesmo arquivo. O worker só aceita esse endereço de loopback.
3. Execute `scripts/install-assistant.sh` para compilar e iniciar o LaunchAgent da sua conta. Ele volta a iniciar ao entrar no macOS. Execute `scripts/install-assistant.sh --remove` para parar e remover o agente.

Para processar **uma tarefa real** sem instalar o serviço, execute `cargo run --locked --bin assistant -- --once`. Para testar sem consultar a fila ou o modelo, execute `cargo test --locked --bin assistant`.

## Privacidade e falhas

O worker pede exclusivamente `gpt-6.3-astra` com esforço `low`. Ele exige o login ChatGPT, limpa o ambiente do subprocesso, desativa shell, recursos de apps, plugins e MCP do usuário e executa em diretório temporário privado, com sandbox de leitura. Descarta respostas inválidas, eventos de ferramenta e redirecionamentos de modelo informados pelo CLI. O servidor recebe uma mensagem genérica em caso de erro. O limite para a geração é de três minutos.

O CLI compartilha a sessão do usuário. Mesmo com `--ignore-user-config`, ele pode incluir as instruções globais de `~/.codex/AGENTS.md`. Confira esse arquivo antes de ativar. O worker não copia nem altera o login e não registra as imagens ou as respostas brutas. Os arquivos temporários são removidos no encerramento normal da tarefa.

O instalador copia o executável e somente a configuração MARKETPLACE_AI_* para `~/.local/share/fb-marketplace` com acesso restrito ao usuário. Depois de rotacionar a chave, rode o instalador de novo. A remoção apaga essa cópia.
