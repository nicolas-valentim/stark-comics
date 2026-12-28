# STARK COMICS

Leitor pessoal de quadrinhos para tablet Android, com virada de página 3D e o assistente J.A.R.V.I.S.

Os quadrinhos são extraídos e guardados no próprio aparelho. O servidor só entrega o app e, se você quiser, faz a ponte com a IA.

## Rodar no computador

Precisa do [Node.js](https://nodejs.org) 20.12 ou mais novo.

```
npm install
npm run build
npm start
```

Abra http://localhost:8787.

O `npm start` já sobe tudo, inclusive contas e nuvem, com um banco e uma pasta de arquivos embutidos em `data/`.

## Colocar no ar e instalar no tablet

O Android só instala o app e só libera o modo offline em endereços **https**. Contas e amigos também só fazem sentido com o servidor sempre ligado.

**GitHub Pages (só o leitor, grátis)**

No repositório, abra *Settings > Pages* e escolha *GitHub Actions* em *Source*. O arquivo `.github/workflows/pages.yml` publica sozinho a cada mudança. Funcionam leitor, instalação no tablet, uso offline, Recap e conquistas. O Pages não roda servidor: contas, nuvem, amigos e IA ficam desligados, e o app avisa.

**Plataforma completa, sem mensalidade: Render + Neon + Gemini**

1. **Neon** (banco e arquivos): crie um projeto na região *AWS US East 2 (Ohio)* e um bucket privado chamado `quadrinhos`. Copie a *connection string*, o endereço S3 e o par de chaves de armazenamento.
2. **Google AI Studio** (IA): crie uma chave de API.
3. **Render** (servidor): *New > Blueprint*, escolha este repositório e preencha `DATABASE_URL`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` e `AI_API_KEY`.
4. Em *Environment*, copie `SIGNUP_CODE` (convite para criar conta) e `JARVIS_ACCESS_CODE` (código da IA, só para quem usa sem conta; quem entra na conta já tem acesso).
5. Opcional: crie na raiz o arquivo `.env.production` com `VITE_FULL_URL=https://seu-app.onrender.com/`. O site do GitHub Pages passa a mostrar um botão para a versão completa.

Limites: o servidor dorme após 15 minutos parado e leva cerca de um minuto para acordar; cabem 5 GB de quadrinhos, somando todas as contas, com 5 GB de download por mês. Os arquivos vão do navegador direto para o Neon, sem gastar o tráfego do Render. O Render grátis bloqueia SMTP: para recuperar senhas por e-mail, use `BREVO_API_KEY` e `MAIL_FROM`.

**Railway, Fly ou outro serviço que use Docker**

1. Envie esta pasta para um repositório no GitHub.
2. Crie um "Web Service" a partir dele. O `Dockerfile` já está pronto.
3. Defina `TRUST_PROXY=1` e `PUBLIC_URL` com o endereço https do app.
4. Escolha onde os dados ficam:
   - **Mais simples:** um disco permanente montado em `/data`. Não precisa de mais nada.
   - **Para mais gente:** PostgreSQL em `DATABASE_URL` e um bucket S3 ou Cloudflare R2 nas variáveis `S3_*`. As tabelas são criadas sozinhas na primeira partida.
   - Sem disco nem banco externo, os dados **somem** a cada nova publicação.
5. Para "Esqueci a senha", preencha `SMTP_URL`. Sem e-mail, gere o link você mesmo: `npm run reset-link -- email@da.pessoa`.
6. Se o app é só para conhecidos, defina `SIGNUP_CODE`.

Depois, no Chrome do tablet: abra o endereço, menu, **Instalar app**.

**Vercel** roda só o leitor e o J.A.R.V.I.S. (`vercel.json`). Contas e nuvem precisam de um servidor contínuo.

Todas as variáveis estão explicadas em `.env.example`.

## Contas, nuvem e privacidade

- Sem conta, o app funciona como antes, só neste aparelho.
- Senhas guardadas com scrypt; sessão em cookie que o JavaScript não lê; toda operação confere o dono.
- O bucket deve ser **privado**. Os arquivos passam pelo servidor, que só entrega ao dono. Não existe compartilhamento de HQs.
- Envio em partes de 8 MB, com retomada e conferência por SHA-256. Arquivo repetido na mesma conta não é reenviado.
- HQs importadas antes da conta não têm mais o arquivo original: elas sobem como um CBZ montado com as mesmas imagens.
- Perfis, estatísticas, atividades e nomes de HQs começam escondidos. A busca só encontra o @ exato.
- Denúncias ficam no banco: `npm run reports`.
- Faça cópia de segurança do banco e do bucket, ou da pasta `data/`.

## STARK INSIGHTS

Botão no leitor. Usa a ficha `ComicInfo.xml` do arquivo, se houver, e a IA. Na Anthropic, a IA busca na web e cada cartão mostra a fonte; só vale como fonte um endereço que a busca devolveu. Nos outros provedores, os cartões saem marcados como "sem fonte conferida".

## Ligar a IA do J.A.R.V.I.S.

Sem chave, ele funciona em modo limitado: abre HQs, busca, informa progresso e controla o leitor. Para conversas, explicações e resumos:

1. Copie `.env.example` para `.env` (ou use as variáveis de ambiente do serviço).
2. Preencha `AI_API_KEY`.
3. Preencha `JARVIS_ACCESS_CODE` com uma senha sua. Sem ela, quem souber o endereço pode gastar a sua chave.
4. Reinicie o servidor. No app, digite a mesma senha em **Ajustes > J.A.R.V.I.S.**

| Provedor | `AI_PROVIDER` | `AI_MODEL` | `AI_BASE_URL` |
| --- | --- | --- | --- |
| Anthropic | `anthropic` | opcional | vazio |
| OpenAI | `openai` | obrigatório | vazio |
| Compatível com OpenAI (OpenRouter, Groq, Ollama...) | `openai` | obrigatório | endereço da API |

Para ler páginas, o modelo precisa aceitar imagens. Para criar outro provedor, implemente `Provider` em `server/providers.ts` e registre-o no fim do arquivo.

### Privacidade e spoilers

- A chave fica só no servidor.
- Páginas só são enviadas com autorização (Ajustes > Privacidade), em cópia reduzida.
- O app nunca envia páginas depois da atual, e o servidor descarta qualquer anotação ou imagem além dela.
- A IA pode pedir comandos de leitura e navegação. Excluir, renomear e reiniciar só pelo usuário, com confirmação.

## Atalhos de teclado

Setas e espaço viram a página, `I` abre o Stark Insights, `Home`/`End` vão ao início e ao fim, `G` vai para uma página, `T` abre as miniaturas, `D` alterna uma ou duas páginas, `F` tela cheia, `+` `-` `0` zoom, `J` J.A.R.V.I.S., `Esc` controles e sair.

## Estrutura

```
src/lib/       banco local, importação (worker), backup, PWA, ajustes
src/reader/    leitor, disposição das páginas e motor da folha 3D
src/jarvis/    comandos locais, conversa e ligação com a IA
src/views/     início, biblioteca, histórico, ajustes
src/cloud/     conta, sincronização, envio e download
src/social/    entrada, perfil, amigos, feed, migração
src/recap/     Stark Recap: apresentação, histórico e imagens
src/insights/  Stark Insights
server/        servidor, contas, banco e migrações, arquivos, amigos, IA
shared/        contratos, estatísticas e conquistas usados pelos dois lados
api/           a mesma API como função da Vercel
tests/         e2e.py (leitor), api.py (servidor), social.py (duas pessoas, três aparelhos)
```

A folha 3D é um motor próprio em WebGL (`src/reader/flip-engine.ts`). As bibliotecas de page flip conhecidas dobram um retângulo plano, sem curvatura. Sem WebGL, o leitor usa o efeito Slide.

## Limites conhecidos

- CBR é carregado inteiro na memória durante a importação. Para arquivos perto de 1 GB, prefira CBZ, que é lido aos poucos.
- CB7 (7-Zip) e PDF não são aceitos; o app avisa.
- Os dados pertencem ao navegador. Limpar os dados do Chrome apaga a biblioteca: faça backup em **Ajustes > Backup**.

## Desenvolvimento

`npm run dev` (app) e `npm run dev:server` (API) em dois terminais. `npm run typecheck` confere os tipos. `npm test` roda os testes; as instruções estão no início de `tests/e2e.py`.

Projeto pessoal, de fã. Os nomes J.A.R.V.I.S. e Stark pertencem à Marvel; para abrir o app ao público, troque nomes e logotipo. Com contas de outras pessoas, você também passa a responder pelos dados delas (LGPD) e pelo que elas guardam.
