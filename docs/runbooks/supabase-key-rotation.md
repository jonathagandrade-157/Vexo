# Separação do Preview e rotação das chaves Supabase do VEXO

Estado: procedimento preparado, nada executado. Nenhuma chave foi criada,
substituída ou revogada, e nenhuma variável da Vercel foi alterada por este
documento. Cada etapa marcada com 🔒 exige autorização expressa do
proprietário, dada para aquela etapa. Projeto esperado: `vqbiurnfqkjkrenigxzv`.
Uma exposição potencial mantém o beta bloqueado até a revogação ser comprovada.

Somente **nomes** de variáveis e IDs de chaves aparecem aqui. Valores são
copiados do painel do Supabase direto para o cofre da Vercel ou do executor,
nunca para chat, commit, issue, log ou captura de tela.

## Estado conferido em 12/12/2026 (somente metadados)

| Item | Estado |
| --- | --- |
| Produção | `main` `de30276` desde 02/01/2027 (informado pelo CEO; **o ID do deployment novo não foi informado: anotar aqui, lido na Vercel**). Antes (24/12/2026): `main` `1630a29`, deployment `dpl_Pu5KqkScEJQG6K4bCBWKtqQcMeH8` |
| Supabase, `anon` legada | **ativa** (`disabled=false`) |
| Supabase, publishable moderna | `29900830-208d-4288-98ef-a68527825db7`, ativa |
| Supabase, secret moderna | `f2a85b58-485d-4965-bf76-9f97a33eb9bc`, vista em 05/11 (o ID não comprova validade) |
| Vercel Production e Preview | só nomes legados, **compartilhados**: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `TRIAL_HASH_SECRET`, `OAUTH_STATE_SECRET`, `MERCADO_PAGO_*`, `NEXT_PUBLIC_STOREFRONT_DOMAIN_SUFFIX` |
| Vercel, nomes modernos | ausentes nos dois alvos |
| Edge Functions | zero (05/11) |
| Workflows do GitHub | nenhum lê `secrets.*`; a lista de segredos do repositório não foi acessível nesta sessão |

## O que o código já garante

- `lib/env.ts` e `lib/supabase/client.ts` preferem
  `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` e `SUPABASE_SECRET_KEY` e só usam
  os nomes legados como fallback (`pickConfiguredKey`, `lib/env-keys.ts`).
  Desde 12/12, uma variável moderna **vazia ou só com espaços** conta como
  ausente: não derruba o cliente nem impede o fallback. Espaços e quebras de
  linha nas pontas da chave escolhida são removidos.
- `next.config.ts` falha o build quando qualquer `NEXT_PUBLIC_*` contém uma
  `sb_secret_…` ou o JWT legado de `service_role`. A mensagem cita só o nome
  da variável. Isso impede publicar a chave secreta no JavaScript do
  navegador por troca de nomes durante a rotação.
- `assertNotPreviewOnProductionData` (`lib/env.ts`): um Preview que aponte
  para o ref de produção não recebe segredos de servidor.
- Um build sem `NEXT_PUBLIC_SUPABASE_URL` e sem chave pública falha em
  "Collecting page data" com `Invalid public environment variables`.
  Depois da etapa A, Previews **não chegam a ser publicados**. Esse é o
  estado esperado até existir homologação hospedada.
- `scripts/operations/verify-key-cutover.mjs` só pede `limit=0`, descarta o
  corpo e imprime nomes de checagem e status HTTP. Desde 12/12 ele recusa,
  antes de qualquer requisição, chaves legadas de outro projeto ou com
  papéis trocados: um JWT de outro projeto recebe 401 por assinatura e
  pareceria uma revogação bem-sucedida.

## Pré-requisitos (antes da etapa A)

1. PR da Unidade 1 (#20) mesclado, PR #19 atualizado com a `main`, CI
   completo verde na `main`.
2. PR desta unidade mesclado na `main`, com CI verde. O build de produção
   da etapa C precisa conter a trava de build e o tratamento de valor vazio.
3. Executor, janela e responsável pelos alertas definidos. Registrar
   horário de início e fim de cada etapa, sem valores.
4. Proprietário confirma que nenhum consumidor fora deste repositório usa as
   chaves legadas: jobs, automações, integrações, segredos de repositório no
   GitHub, ferramentas locais.
5. Deployment atual de produção anotado como ponto de retorno:
   `dpl_Pu5KqkScEJQG6K4bCBWKtqQcMeH8` (`main` `1630a29`; antes de
   24/12/2026 era `dpl_4gAcVPFW8P21dd7rNaxDAWeZcp6g`, `c03cca3`). Se o
   release da candidata for publicado antes desta troca, o ponto de retorno
   passa a ser o deployment da candidata: anotar o novo ID aqui. Ele só serve de retorno **antes** da
   etapa F, porque depende das chaves legadas.

## Sequência exata

### Etapa A 🔒: tirar produção do alvo Preview (Vercel)

Ação, no painel da Vercel, projeto `vexo.ecommerce`, em Settings >
Environment Variables. Editar cada variável abaixo e **desmarcar só o alvo
Preview**, sem editar valores:
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY`, `TRIAL_HASH_SECRET`, `OAUTH_STATE_SECRET`,
`MERCADO_PAGO_CLIENT_ID`, `MERCADO_PAGO_CLIENT_SECRET` e
`MERCADO_PAGO_WEBHOOK_SECRET`. `NEXT_PUBLIC_STOREFRONT_DOMAIN_SUFFIX` pode
ficar, porque não é segredo nem dá acesso a dados.

Critérios de sucesso, todos obrigatórios:
- A listagem de variáveis, só nomes e alvos, mostra essas oito apenas em
  `production`. Nenhuma variável com alvo `preview` dá acesso ao Supabase
  de produção.
- Production não muda: nenhum deployment novo é criado, e `/` e a vitrine
  publicada respondem 200.
- O próximo Preview, de um PR qualquer, termina em erro de build com
  `Invalid public environment variables`, e nenhuma URL de Preview fica
  servindo o app.

Rollback: marcar de novo o alvo Preview nas mesmas variáveis. Os valores
não foram tocados. Só fazer isso se a produção for afetada, o que não deve
acontecer, já que o deployment de produção não é refeito.

### Etapa B 🔒: cadastrar as chaves modernas só em Production (Vercel)

Ação: obter as chaves já existentes na área API Keys do projeto Supabase
(não criar outras) e cadastrar, **somente no alvo Production**:
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` = a publishable `sb_publishable_…`;
- `SUPABASE_SECRET_KEY` = a secret `sb_secret_…`, tipo **Sensitive**, nunca
  com prefixo `NEXT_PUBLIC_`.

Não remover as legadas nesta etapa.

Critérios de sucesso:
- Os dois nomes aparecem, só em `production`. `SUPABASE_SECRET_KEY` aparece
  como `sensitive`.
- Nenhum deployment novo foi criado. As variáveis só valem no próximo build.

Rollback: excluir as duas variáveis. O código volta a usar as legadas, que
continuam ativas.

### Etapa C 🔒: novo build de produção

Ação: publicar em produção um build **novo** do commit aprovado da `main`
(redeploy sem reaproveitar o artefato anterior, ou deploy do commit). Uma
simples promoção de deployment antigo não serve: `NEXT_PUBLIC_*` é
embutido no build.

Critérios de sucesso:
- O build termina `READY`. Se falhar com "Chave Supabase privilegiada em
  variável pública", a etapa B foi feita com nomes trocados: corrigir a
  variável e refazer o build.
- `get_runtime_errors` não mostra erro novo de ambiente
  (`Invalid … environment variables`) nos primeiros 15 minutos.

Rollback: promover `dpl_Pu5KqkScEJQG6K4bCBWKtqQcMeH8`. Isso funciona porque
as chaves legadas continuam ativas. Se necessário, voltar à etapa B.

### Etapa D 🔒: smoke e linha de base da troca (somente leitura)

Ações, sem criar dados em produção:
1. Navegador anônimo: `/`, uma vitrine publicada, um produto e a página de
   login respondem e renderizam.
2. Proprietário faz login com a própria conta, abre o painel (pedidos e
   produtos) e o master, renova a página e sai.
3. No executor (máquina do proprietário ou cofre aprovado, nunca o chat),
   configurar `KEY_PROBE_PROJECT_REF=vqbiurnfqkjkrenigxzv`,
   `KEY_PROBE_APPROVED_PROJECT_REF=vqbiurnfqkjkrenigxzv`,
   `KEY_PROBE_API_URL=https://vqbiurnfqkjkrenigxzv.supabase.co` e as quatro
   chaves (`KEY_PROBE_PUBLISHABLE_KEY`, `KEY_PROBE_SECRET_KEY`,
   `KEY_PROBE_LEGACY_ANON_KEY` e `KEY_PROBE_LEGACY_SERVICE_KEY`). Rodar:
   `node scripts/operations/verify-key-cutover.mjs --execute --before-revoke`.

Critérios de sucesso:
- Smokes 1 e 2 sem erro.
- O probe termina com `"verified":true` e exatamente estes status:
  `modern-public-catalog` 200, `modern-public-cart-denied` 401 ou 403,
  `modern-server-cart` 200, `legacy-public` 200 e `legacy-privileged` 200.
- Guardar só a linha JSON do probe, que contém nomes e status.

Rollback: qualquer falha interrompe a sequência. Se o problema for de
produção, promover o deployment anterior (etapa C). Se for do probe, não
seguir para a revogação.

### Etapa E: inventário final de consumidores (confirmação do proprietário)

Confirmar por escrito, com data e responsável, que nenhum consumidor
restante usa `anon` ou `service_role` legadas. Inclui Previews antigos,
scripts locais, `.env` de máquinas, segredos do GitHub, automações e
integrações de terceiros. Sem essa confirmação, não seguir.

Evidência objetiva: em Settings > API Keys, o indicador de último uso das
chaves legadas, recomendado pela documentação do Supabase, não deve mostrar
uso **depois** do build da etapa C, exceto as chamadas do próprio probe da
etapa D. Uso recente sem explicação aponta um consumidor esquecido: não
seguir para a etapa F.

### Etapa F 🔒: revogar as chaves legadas (Supabase)

Ação: no painel do Supabase, em Project Settings > API Keys, desativar as
API keys legadas baseadas em JWT. Isso atinge `anon` e `service_role`
juntas. Não mexer nas signing keys do Auth, que são outra configuração e
não fazem parte desta mudança.

Critérios de sucesso:
- Metadados das chaves: `anon` legada com `disabled=true`. A publishable
  moderna continua `disabled=false`.

Rollback (só de emergência; a documentação do Supabase confirma que a
desativação é reversível): reativar as chaves legadas pelo mesmo painel,
registrar horário e motivo, e voltar à etapa D. Reativar uma chave
potencialmente exposta não é procedimento rotineiro. Repetir a revogação
assim que o consumidor esquecido for corrigido.

### Etapa G 🔒: comprovar a revogação (somente leitura)

Ações:
1. `node scripts/operations/verify-key-cutover.mjs --execute --after-revoke`,
   com as mesmas variáveis da etapa D.
2. Repetir os smokes 1 e 2 da etapa D com sessão nova e página recarregada.
3. `get_runtime_errors` da produção nos 30 minutos seguintes.

Critérios de sucesso:
- O probe termina com `"verified":true` e: `modern-public-catalog` 200,
  `modern-public-cart-denied` 401 ou 403, `modern-server-cart` 200,
  **`legacy-public` 401** e **`legacy-privileged` 401**. Qualquer outro
  status é falha, não evidência de revogação.
- Smokes sem erro, e nenhum erro novo de autenticação com o Supabase.

Rollback: se a produção quebrar, seguir o rollback da etapa F. Promover o
deployment antigo **não** resolve depois da revogação, porque ele depende
das legadas.

### Etapa H 🔒: limpeza

Ação: excluir `NEXT_PUBLIC_SUPABASE_ANON_KEY` e `SUPABASE_SERVICE_ROLE_KEY`
da Vercel e fazer um novo build de produção. Depois, num PR separado,
remover o fallback legado do código.

Critérios de sucesso:
- O build fica `READY`, os smokes da etapa D passam, e a listagem mostra só
  os nomes modernos.

Rollback: não há retorno para as legadas, que já foram revogadas. Uma falha
aqui indica um consumidor que ainda lia o nome legado: cadastrar o valor
moderno nesse nome e corrigir o consumidor.

## Fora desta unidade

- Homologação hospedada (Passo B de
  [credentials-and-payments.md](credentials-and-payments.md)). Depende de
  um projeto Supabase separado, cuja criação o proprietário precisa aprovar.
  Até lá, Previews ficam sem banco por desenho.
- `TRIAL_HASH_SECRET` e `OAUTH_STATE_SECRET` não são rotacionados aqui. Eles
  ficaram visíveis só para Previews protegidos por SSO da Vercel. Trocar
  `TRIAL_HASH_SECRET` invalida os hashes de CPF/CNPJ e os links de pedido
  emitidos, e exige avaliação própria.
- `CRON_SECRET` com alerta `readable-secret`: recriar como Sensitive é uma
  ação separada, com autorização própria.

## Registro de conclusão

Commit e deployments (anterior e novo), horários de cada etapa, linhas JSON
do probe antes e depois, resultado dos smokes, confirmação de consumidores,
responsável e executor. Nunca valores.

Referência: [migração oficial das API keys](https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys).
