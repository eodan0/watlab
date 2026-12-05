# Watlab

Biblioteca de áudio com reprodução, gravação e edição simples no navegador.

## Publicar gratuitamente no GitHub Pages

Esta versão é um site estático. O GitHub Pages não executa o servidor Node.js: cadastro/login, chat geral e sincronização entre dispositivos ficam desativados. As faixas são guardadas no IndexedDB do mesmo navegador e dispositivo; limpar os dados do site pode apagá-las.

1. Envie as alterações para a branch `main`.
2. No repositório, abra **Settings → Pages** e selecione **GitHub Actions** como fonte de publicação.
3. Abra **Actions**, aguarde a execução de **Deploy GitHub Pages** e clique no endereço publicado. O endereço esperado para este repositório é `https://eodan0.github.io/watlab/`.

O workflow publica somente a pasta `docs/`. Não são necessárias contas no Neon, Cloudflare ou Render para esta versão.

## Recursos disponíveis

- Biblioteca local com busca, reprodução, edição e exclusão de faixas.
- Gravação pelo microfone em WAV.
- Cortes, divisão em duas partes, volume e fades; arquivos editados podem ser salvos na biblioteca local ou baixados.
- Faixas de até 50 MB e edição de até 10 minutos. O navegador também pode impor limites de armazenamento menores.

O microfone exige HTTPS (fornecido pelo GitHub Pages) ou `localhost` durante o desenvolvimento. Os dados não são enviados a um servidor e não acompanham o usuário para outro navegador ou dispositivo.

## Desenvolvimento local

Sirva `docs/` por HTTP em vez de abrir o HTML diretamente:

```sh
python -m http.server 8000 --directory docs
```

Depois abra `http://localhost:8000`. Os testes das utilidades de áudio e do armazenamento local podem ser executados com `npm test`.

Os arquivos em `server/` preservam uma possível versão futura com backend, mas não fazem parte do deploy estático do GitHub Pages.
