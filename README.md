# Watlab

Aplicação de biblioteca musical com cadastro por nickname, chat geral em tempo real e ferramentas de gravação/edição de áudio.

## Rodar localmente

Requisitos: Node.js 20+ e Docker Compose.

1. Copie `.env.example` para `.env` e substitua `POSTGRES_PASSWORD` e `SESSION_SECRET`. Gere um segredo de sessão com `openssl rand -base64 48` e não o compartilhe.
2. Inicie o PostgreSQL: `docker compose up -d database`.
3. Instale as dependências: `npm ci`.
4. Inicie a aplicação: `npm run dev`.
5. Abra `http://localhost:3000`. As tabelas são criadas automaticamente na primeira inicialização.

O navegador precisa de HTTPS para liberar o microfone fora de `localhost`. O gravador cria WAV, o editor trabalha com faixas de até 10 minutos e os cortes/divisões são enviados à conta só depois de salvar.

## Hospedagem gratuita para testes

O GitHub Pages publica arquivos estáticos e não executa o servidor Node.js nem o PostgreSQL. Para manter cadastro, chat e biblioteca, o projeto inclui um blueprint para hospedar o app completo no Render Free, usar Neon Free para PostgreSQL e Cloudflare R2 para os arquivos. O Render servirá a interface e a API pela mesma origem, preservando a sessão segura.

Os planos gratuitos têm limites e não oferecem disponibilidade de produção: o Render suspende o app após 15 minutos sem tráfego e pode levar cerca de um minuto para voltar. O sistema de arquivos do Render é temporário; por isso, os uploads ficam em um bucket R2 privado. O limite de armazenamento do app é 500 MB por conta e 8 GB no total. O R2 inclui uma cota gratuita mensal; exceder cotas ou limites dos provedores pode suspender serviços ou gerar cobrança. Confira os termos atuais antes de ativar.

### Preparar contas e implantar

1. Crie um projeto PostgreSQL no [Neon](https://neon.tech/) e copie a string de conexão. Prefira a URL com pooling oferecida pelo Neon.
2. Crie uma conta [Cloudflare R2](https://developers.cloudflare.com/r2/) e um bucket privado. Crie credenciais S3 com acesso somente a esse bucket e anote o Account ID, nome do bucket, Access Key ID e Secret Access Key.
3. No [Render](https://render.com/), conecte este repositório e crie um Blueprint usando `render.yaml`.
4. No painel do serviço Render, preencha `DATABASE_URL`, `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` e `R2_SECRET_ACCESS_KEY`. O blueprint gera `SESSION_SECRET` automaticamente.
5. Aguarde o deploy e abra a URL HTTPS fornecida pelo Render.

Não publique nem envie as chaves do R2 ou a string do banco para o GitHub ou para o chat. Configure-as somente nos painéis dos provedores. O bucket deve permanecer privado; o backend verifica a conta antes de transmitir cada arquivo.

O deploy usa `npm ci` e `npm start`. Mantenha uma única instância do servidor: as sessões de Socket.IO e os rate limits usam memória local. O Neon suspende o banco ocioso no plano gratuito; a primeira requisição após a suspensão pode demorar mais.

Fontes oficiais sobre limites: [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages), [Render Free](https://render.com/docs/free), [Neon](https://neon.com/pricing) e [Cloudflare R2](https://developers.cloudflare.com/r2/pricing/).

## Contas, chat e arquivos

- Senhas são armazenadas com Argon2id; o navegador recebe apenas um cookie de sessão `HttpOnly`, `SameSite=Strict` e `Secure` em produção.
- O servidor valida a origem das operações que alteram dados, limita tentativas de autenticação e valida os arquivos de áudio.
- As faixas são privadas por conta. O limite é 50 MB por arquivo e 500 MB por conta.
- A hospedagem gratuita limita a biblioteca a 8 GB compartilhados, para manter margem dentro da cota gratuita de armazenamento.
- Mensagens do chat são texto simples e aparecem como conteúdo, nunca como HTML.
- Os arquivos são guardados no bucket privado configurado por você; faça backup do PostgreSQL e do R2.