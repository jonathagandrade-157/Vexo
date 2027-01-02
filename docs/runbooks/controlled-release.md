# Release controlado — candidato consolidado (PR #3 + PR #4)

Atualizado em 08/11/2026. **Este documento não autoriza** merge na `main`,
deploy, migration, troca ou revogação de credenciais, nem qualquer mutação
em produção. Cada etapa marcada com 🔒 exige o GO específico do proprietário,
registrado antes da execução. GO técnico (hotfix), beta e comercial são
decisões distintas.

## Produção depois da 1ª janela (02/01/2027)

**A 1ª janela está publicada.** O dono aplicou as 39 migrations em produção às 14:06 UTC de 02/01/2027 e a `main` foi
publicada às 17:09 UTC com a árvore da candidata da PR #34. Os números abaixo foram **informados pelo CEO** depois da
publicação; esta sessão não tem credencial de produção e não os releu no catálogo remoto: reconfirme (somente leitura)
antes do GO da janela 2. As seções seguintes deste arquivo descrevem a 1ª janela e ficam como histórico e evidência.

| Item | Valor |
| --- | --- |
| Código em produção | `main` `de30276` (árvore igual a `b2939eb`, candidata da PR #34); substitui `1630a29` |
| Banco de produção | **167** migrations, última `20261227140000` (as 128 de antes mais as 39 da 1ª janela) |
| Base da homologação | `scripts/operations/release-migrations.mjs`: `PRODUCTION_APPLIED_COUNT = 167`, `PRODUCTION_LAST_APPLIED = "20261227140000"`; o que vier depois é "pendente" |
| Volta | job `rollout-replica-way-back`: o código de produção (`main` `de30276`, fixado em `.github/workflows/homologation.yml`) roda sobre a réplica já migrada com as pendentes; trocar o SHA junto com esta tabela quando a produção mudar |
| Migrations pendentes hoje no repositório | **15** (a janela 2, promovida dos rascunhos em 02/01/2027 e **não aplicada**; seção abaixo) |

Mudanças da homologação com a produção nova: a réplica parte das 167 (com a mídia já fechada e o financeiro presentes, então
o "antes" deixou de reproduzir esses defeitos e passou a exigi-los como já corrigidos); e, como a `main` de produção já tem a
rota `/auth/confirm`, a volta usa o modelo de e-mail novo que a pilha já traz, sem o reinício com o modelo antigo.

## Janela 2 (promovida dos rascunhos, não aplicada)

As 15 migrations abaixo eram rascunhos em `docs/drafts/` e foram **movidas** (`git mv`) para `supabase/migrations/` em 02/01/2027,
por ordem do CEO, **sem aplicar nada em produção nem tocar na `main`**. Continuam exigindo o 🔒 GO do dono, banco antes do código,
e a mesma rotina da 1ª janela (backup, lista remota exatamente igual à base acima, `--dry-run` mostrando exatamente estas 15).
Ficaram de fora de propósito: `own-delivery-route.sql` (F-1c, ainda rascunho: não estava na ordem) e os `.md` de desenho.

| # | Versão | Efeito | Muda algo que a produção já usa? |
| --- | --- | --- | --- |
| 1 | `20270102120000_k0_auth_lockout` | tabela de configuração e funções do bloqueio de login (`auth_lockout_*`) | não: só acrescenta; o código já usa `check_rate_limit` sem elas |
| 2 | `20270102121000_platform_settings` | paleta padrão de cada painel definida pelo MASTER (`platform_settings`) | não |
| 3 | `20270102122000_bulk_import` | importação de produtos por planilha (lotes, itens, chave `bulk_import`) | não |
| 4 | `20270102123000_mfa` | códigos de recuperação do 2FA, `list_my_sessions()`, `record_mfa_event()` | não (a exigência de `aal2` no banco continua fora) |
| 5 | `20270102124000_logo_color` | chaves `logo_color_suggestion` e `soft_background` em `features` | não: só linhas de dados |
| 6 | `20270102125000_master_domains` | leitura de `tenant_domains` pelo MASTER com RLS e registro do "verificar de novo" | adiciona policy de SELECT (corrigido na promoção: chamava `public.is_platform_admin()`, que não existe; o certo é `private.is_platform_admin()`) |
| 7 | `20270102130000_platform_vault` | cofre das chaves da plataforma (só-escrita para o MASTER) | não |
| 8 | `20270102131000_catalog_feed` | chave `catalog_feed` e `catalog_feed_enabled(tenant)` | não |
| 9 | `20270102132000_price_calculator` | chave `price_calculator` | não |
| 10 | `20270102133000_abandoned_carts` | carrinhos abandonados (tabela com RLS, chave, purga de 30 dias) | não |
| 11 | `20270102134000_storefront_appearance` | modelos novos no CHECK de `tenants.storefront_template` e `tenants.appearance_settings` | **sim**: troca o CHECK de `storefront_template` (só alarga) e cria gatilho de auditoria em `tenants` |
| 12 | `20270102135000_panel_accent` | paleta do painel por loja (`tenants.panel_accent`) | acrescenta coluna e gatilho de auditoria em `tenants` |
| 13 | `20270102140000_own_delivery_zones` | zonas da entrega própria e cotação no banco | **sim**: redefine `apply_shipping_to_order` e `get_order_confirmation`; loja com entrega própria e **sem zona** passa a ser recusada no checkout (fail-closed) |
| 14 | `20270102141000_own_delivery_scheduling` | dia e faixa de horário da entrega própria | **sim**: redefine as mesmas duas funções a partir da versão da zona; só age em loja que ligar o agendamento |
| 15 | `20270102142000_own_delivery_distance` | preço por distância entre cidades | acrescenta tabelas e uma rota de cotação; só age em loja que ligar |

Ordem: a de dependência, não a alfabética (as três de entrega própria em cadeia; `panel_accent` depois de `platform_settings`).
`release-migrations.mjs` continua com a base de 167; estas 15 são "pendentes" para a réplica.

## Release da 1ª janela (histórico) — candidata da PR #34 (JON-222, JON-237)

Atualizado em 30/12/2026. Substitui, para este release, as seções abaixo
(mantidas como histórico do hotfix de novembro). Os 🔒 continuam valendo.
**A publicação do banco é uma janela só**, com todas as migrations que a
produção ainda não tem. Antes eram duas (28 e depois 11); a volta do código da
`main` só tinha sido provada com 156, então a segunda janela deixava um
estado intermediário e uma volta não ensaiada.

| Item | Valor |
| --- | --- |
| Branch candidata | `claude/charming-ride-d4le4e` (PR #34, rascunho): candidata do PR #31 + visual 6 + integração de 27/12; evidência em `docs/RELEASE_READINESS.md` e na JON-237 |
| Código em produção | `main` `1630a29`, deployment `dpl_Pu5KqkScEJQG6K4bCBWKtqQcMeH8` (READY, produção; lido na Vercel em 24/12) |
| Banco de produção (lido em 24/12, só catálogo) | `vqbiurnfqkjkrenigxzv`, **128** migrations, última `20261107123000` |
| Migrations do release | **39**, de `20261214120000` a `20261227140000`, numa janela só, na ordem dos nomes: 28 da candidata (mídia de 14/12 e as 27 de `20261222120000` a `20261222420000`) e 11 da integração (`20261225100000` a `20261227140000`). Total no repositório: **167**. `node scripts/operations/release-migrations.mjs list` mostra exatamente estas 39 |
| Conferência automática | `release-migrations.mjs` confere a contagem (128) **e** a última versão aplicada; a réplica de rollout compara a sequência inteira de versões antes e depois; `tests/unit/release-window.test.ts` trava as contagens (39 e 167) e este texto, então uma migration nova obriga a rever a janela |

### Merge na `main` publica

A Vercel publica em produção todo push na `main`. Por isso **nenhum merge
na `main` — nem só de documentação — antes de as 39 migrations estarem
aplicadas e conferidas** (passo 3). Um merge antecipado colocaria o código
novo sobre o banco antigo, combinação que não é suportada. Depois da
publicação, conferir na Vercel que o deployment de produção carrega
exatamente o SHA da candidata (`githubCommitSha`); SHA diferente →
interromper e voltar ao ponto de retorno.

### Ordem: banco antes do código

1. 🔒 Backup da janela (gate 2 abaixo) e lista remota: exatamente 128,
   última `20261107123000`. Qualquer diferença → interromper.
2. 🔒 Aplicar as 39 migrations de uma vez, na ordem das tabelas abaixo (a
   dos nomes), com o código da `main` ainda no ar (`supabase db push`
   vinculado ao projeto, depois de `--dry-run` mostrar exatamente as 39,
   nesta ordem, e nenhuma outra).
3. Conferir: 167 migrations, última `20261227140000`; smoke de leitura; a
   chave pública não lista `storage.objects` de `product-media` nem de
   `tenant-media`, e as imagens da vitrine continuam abrindo pela URL.
4. 🔒 Promover o código da candidata (merge na `main`) e conferir o SHA do
   deployment publicado.
5. Smoke do PDV pós-deploy (abaixo).
6. 🔒 Só agora, e só se a confirmação por e-mail for ligada: colar o modelo
   de confirmação no painel do Auth (o link aponta para `/auth/confirm`, que
   só o código novo tem). Antes do passo 4 isso quebraria o cadastro.

### Migrations da integração (parte B da janela única)

A tabela das 28 (parte A, mais abaixo) é a release da candidata. A integração
(vendas 1, visual 5 e comprador 1 sobre a candidata `efff0a2`) traz mais 11,
**167 no total**, última `20261227140000`. **Entram na mesma janela das 28**,
depois delas, na ordem dos nomes: o `--dry-run` do passo 2 mostra as 39. Dez
são só adição; a décima primeira também troca o corpo de `check_rate_limit` (mesma
assinatura e grants) e cria um índice em `rate_limit_counters`, descrita
abaixo. A ordem é a dos nomes: a `20261227130000` (visual 5 D) vem antes da
`20261227140000` (comprador 1) num reset do zero ou na publicação; as duas
não dependem uma da outra.

| # | Migration | Origem |
| --- | --- | --- |
| 1 | `20261225100000_storefront_templates_mercado_tecnologia_beleza` | visual 4 |
| 2 | `20261225110000_products_effective_price` | visual 4 |
| 3 | `20261225120000_products_search_name` | visual 4 |
| 4 | `20261226100000_coupons` | vendas 1 |
| 5 | `20261226110000_coupon_readers` | vendas 1 |
| 6 | `20261226120000_audit_order_created_on_commit` | vendas 1 (ORDER_CREATED com o total final) |
| 7 | `20261227100000_buyer_order_timeline` | visual 5 (datas da linha do tempo do comprador, só service_role) |
| 8 | `20261227110000_buyer_order_access` | comprador 1 ("Meus pedidos": códigos, sessões e índice em `orders`; ver abaixo o bloqueio de gravação durante o índice) |
| 9 | `20261227120000_terms_acceptances` | visual 5 C (aceite dos Termos e da Política no cadastro, com a versão aceita na etapa 1; só inclusão; conta, documento, versão, hora e origem, sem IP nem navegador). O código novo não cria loja sem gravar o aceite: esta migration vai antes do código. Por quanto tempo guardar as linhas de uma conta apagada é decisão do responsável pelos dados (a tabela não apaga sozinha). |
| 10 | `20261227130000_products_out_of_stock_count` | visual 5 D (conta no banco os produtos ativos sem estoque do card "Para fazer agora", sem parar no limite de 1.000 linhas da API; só função, exige `products.view`) |
| 11 | `20261227140000_buyer_code_resend_wait` | comprador 1 (espera entre códigos que começa na emissão; `check_rate_limit` passa a guardar 25 h em vez de 1 h, para o teto diário valer; índice `rate_limit_counters_window_start_idx` para a limpeza) |

#### "Meus pedidos" (comprador 1)

`20261227110000_buyer_order_access` (aditiva) cria
`orders_tenant_customer_email_idx` em `orders`. A migration roda numa
transação, sem `CONCURRENTLY`: **gravações em `orders` ficam bloqueadas até o
índice terminar**, ou seja, um checkout nesse intervalo espera. Medição no
ensaio (27/12/2026, Postgres 16 local, 4 CPUs, tabela sintética com as mesmas
três colunas): 1.000.000 de linhas em ~1,0 s. O tempo cresce com o número de
pedidos; aplicar fora do horário de venda e conferir antes o tamanho da tabela
pelo catálogo (`pg_class.reltuples`), sem ler dados.

Variáveis (na Vercel, nunca no Git): o "Meus pedidos" só aparece com
`RESEND_API_KEY` e `EMAIL_FROM`. `TURNSTILE_SECRET_KEY` (só no servidor) é
opcional e vale junto com `NEXT_PUBLIC_TURNSTILE_SITE_KEY`. Os limites para
pedir código, na ordem: IP (10 em 15 minutos sem verificação, teto de 30 por
hora; recusado aqui, nada do e-mail é contado), espera de 60 s por navegador e
e-mail (só lida aqui; começa quando o código é emitido, então um pedido
recusado depois não faz ninguém esperar), e-mail na loja: primeiro o limite
suave (3 em 15 minutos sem verificação) e, só depois dele liberado ou do
Turnstile resolvido, os tetos de 10 por hora e 20 por dia. Quem é barrado no
Turnstile não gasta o teto de outra pessoa. A espera e a limpeza dos
contadores vêm da migration `20261227140000_buyer_code_resend_wait.sql`, que
também corrige a limpeza de `check_rate_limit`: antes ela apagava a janela de
24 h uma hora depois de começar, e o teto do dia não valia. Com 25 h
guardadas, a mesma migration cria `rate_limit_counters_window_start_idx` e a
função passa o corte como valor: a limpeza feita a cada chamada lê só o trecho
velho em vez da tabela inteira (laboratório, 100 mil linhas: 26 blocos lidos
em vez de 734; 200 chamadas em 24 ms em vez de 720 ms). O `create index` é
comum (sem `concurrently`): a tabela é interna e pequena hoje.

- **Com as duas chaves do Turnstile:** passou do limite suave, a tela mostra a
  verificação e o pedido segue depois dela.
- **Sem `TURNSTILE_SECRET_KEY`:** passou do limite suave, a tela diz para
  aguardar 15 minutos; nada é enviado e o banco não é chamado. Comportamento
  coberto em `tests/unit/buyer-orders-actions.test.ts`.

Nos dois casos os tetos valem sempre. Conferir na Vercel só se a variável
existe, sem ler o valor.

O que os limites ainda deixam passar (aceito para o piloto): quem não resolve
o Turnstile ainda faz 3 pedidos sem verificação a cada 15 minutos; ao longo do
dia, isso chega ao teto de 20 do e-mail e bloqueia a dona dele até a janela
virar. Nesse caso o link de acompanhamento do pedido, que vai no e-mail da
compra, continua funcionando; só o "Meus pedidos" espera.

Pendência: ainda não existe fluxo de exclusão ou anonimização do comprador
(atendimento ao titular). Quando existir, ele deve chamar
`public.buyer_access_forget(tenant_id, email)`, que encerra as sessões e apaga
os códigos desse e-mail na loja.

**O código da `main` funciona sobre o banco migrado** — provado com as 167
(ver "Ensaio da janela única", abaixo): `main` `1630a29` contra o banco com as
39 migrations aplicadas, testes HTTP e navegador. Então a janela entre o
passo 2 e o passo 4 não quebra a loja. (A prova anterior, de 24/12, era com
156 e está em `docs/RELEASE_READINESS.md`, "Revisão 3".) O contrário (código
novo sobre o banco antigo) **não** é suportado: nunca promover o código antes
do passo 3.

A homologação de rollout (`tests/homologation/production-replica.mjs`, jobs
`rollout-replica-shard` (4 partes), `rollout-replica-way-back` e o agregador
`rollout-replica`, que é o check exigido) ensaia isto numa réplica descartável: base de 128 com
dados sintéticos, conferências "antes" (inclui: a chave pública ainda lista a
mídia), `migration up` das 39 de uma vez, conferências "depois" (167 versões
na ordem dos arquivos, nenhuma policy anônima de SELECT em `storage.objects`,
impressão digital dos dados sintéticos intacta) e, no fim, o código da `main`
de produção (`1630a29`, fixado no workflow) rodando os testes HTTP e a
jornada de navegador sobre o banco já migrado.

| # | Versão | Efeito |
| --- | --- | --- |
| 1 | `20261214120000_storage_media_select_staff_only` | anon e usuários de outra loja deixam de listar `storage.objects` de `product-media`/`tenant-media`; buckets seguem públicos (vitrine abre as imagens pela URL); a equipe continua lendo, substituindo e apagando a própria mídia |
| 2 | `20261222120000_sales_channels` | Canais de venda (conexões, anúncios, vínculos) |
| 3 | `20261222150000_pdv_balcao` | PDV de balcão (cria `pos_cash_movements`) |
| 4 | `20261222180000_sales_channel_stock` | Estoque por canal e reserva |
| 5 | `20261222190000_shopee_channel` | Shopee |
| 6 | `20261222200000_sales_summary` | Resumo de vendas do painel e `live_signals` |
| 7 | `20261222210000_tiktokshop_channel` | TikTok Shop |
| 8 | `20261222220000_channel_stock_publish` | Publicação de saldo nos canais |
| 9 | `20261222230000_channel_stock_reconcile` | Conciliação de saldo do canal |
| 10 | `20261222240000_channel_listing_import` | Importação de anúncios |
| 11 | `20261222250000_erp_modes` | Modos de operação (ERP) |
| 12 | `20261222260000_purchases` | Compras (cria `inventory_movements`) |
| 13 | `20261222270000_inventory_control` | Controle de estoque; cria `inventory_operations`; **preenche dados** (ver abaixo) |
| 14 | `20261222280000_after_sales` | Pós-venda (troca e devolução, inclusive parcial) |
| 15 | `20261222290000_finance` | Financeiro (títulos, baixas, `finance_today()` em Brasília) |
| 16 | `20261222300000_fiscal` | Fiscal |
| 17 | `20261222310000_fulfillment` | Separação e expedição |
| 18 | `20261222320000_erp_connector` | Conector de ERP |
| 19 | `20261222330000_profitability` | Margem e rentabilidade |
| 20 | `20261222340000_branches_sales_team` | Filiais, caixas, equipe de vendas |
| 21 | `20261222350000_serials_warranty` | Número de série e garantia (datas de Brasília) |
| 22 | `20261222360000_anon_inventory_columns` | Colunas de estoque visíveis ao anônimo (vitrine) |
| 23 | `20261222370000_inventory_movement_sources` | Origem dos movimentos de estoque |
| 24 | `20261222380000_payment_paid_at_first_confirmation` | `paid_at` na primeira confirmação |
| 25 | `20261222390000_channel_order_finance_after_stock` | Pedido de canal gera financeiro depois do estoque |
| 26 | `20261222400000_payment_refund_is_final` | Reembolso é final |
| 27 | `20261222410000_payment_preference_id` | Preferência de pagamento ("Pagar agora") |
| 28 | `20261222420000_finance_site_order_paid_after_retry` | Pedido recusado/cancelado e pago depois: título reabre (inclusive via PENDING). Título do pedido do checkout nasce no commit com o total final; aprovado sem título cria e liquida; cancelado sem pagamento fecha o título |

### Dados e constraints que mudam

Nem todas as migrations são só de estrutura nova:

- `20261222270000_inventory_control` adiciona `available_delta`
  (`not null default 0`) em `inventory_movements` e **preenche**
  `available_delta = delta` nas linhas de compra
  (`purchase_receipt`/`purchase_return`). Troca as constraints
  `inventory_movements_reason_check` e `inventory_movements_delta_check`
  por `inventory_movements_reason_check` (lista ampliada) e
  `inventory_movements_some_change`.
- `20261222280000_after_sales` troca `pos_cash_movements_kind_check` e
  `pos_cash_movements_kind_shape` (entra o tipo `after_sales`) e amplia de
  novo `inventory_movements_reason_check`.
- `20261222350000_serials_warranty` troca `inventory_operations_kind_check`
  e amplia `inventory_movements_reason_check` (`warranty_replacement`).
- `20261222370000_inventory_movement_sources` amplia mais uma vez
  `inventory_movements_reason_check` (`sale`, `sale_reversal`).

As três tabelas (`inventory_movements`, `pos_cash_movements`,
`inventory_operations`) são **criadas dentro deste mesmo release** (12, 3 e
13 da tabela). Na produção elas não existem antes do passo 2; o
preenchimento e as trocas de constraint rodam sobre tabelas recém-criadas
na mesma aplicação. Cada nova lista de motivos contém a anterior inteira,
então nenhuma linha gravada entre uma migration e a seguinte fica fora da
constraint.

### Smoke do PDV pós-deploy (loja sintética)

Só com uma loja sintética criada para o smoke, nunca com loja de cliente:

1. Produto sintético com saldo **3**.
2. Vender **1** pelo PDV.
3. Reprocessar a mesma venda (repetir o envio / atualizar a tela).
4. Conferir: **1** venda, **1** baixa de estoque, saldo **2**. Duas vendas,
   duas baixas ou saldo 1 → interromper e voltar ao ponto de retorno.
5. Remover ou desativar os dados sintéticos do smoke conforme o checklist
   de produção.

### Recuperação

- **Ponto de retorno do código:** `dpl_Pu5KqkScEJQG6K4bCBWKtqQcMeH8`
  (`main` `1630a29`). Ele só serve de retorno **enquanto as chaves legadas
  do Supabase estiverem ativas**: esse deployment usa as chaves legadas.
  Depois da revogação (ver [supabase-key-rotation.md](supabase-key-rotation.md)),
  promover esse deployment derruba a loja; o retorno passa a ser um novo
  deployment da `main` com as chaves modernas.
- **Código:** promover o ponto de retorno não exige mexer no banco: a
  `main` roda sobre o banco migrado.
- **Código da `main` sobre dados gravados pelo código novo:** ensaiado
  localmente (resultado em `docs/RELEASE_READINESS.md`, "Revisão 3", linha
  "rollback com dados novos"). O ensaio grava com a candidata (E2E
  completo: PDV, pós-venda, financeiro, estoque, canais) e depois roda os
  testes HTTP e E2E da `main` sobre esse mesmo banco. Na réplica
  hospedada isso ainda **não foi verificado**.
- **Banco:** as 39 migrations criam tabelas, funções, policies e grants
  novos; não apagam colunas nem dados existentes (as exceções de dados
  estão acima). Não há "down" automático: desfazer é uma nova migration de
  compensação, com GO próprio, ou restauração do backup da janela conforme
  [backup-recovery.md](backup-recovery.md) (restauração **nunca** aponta
  para produção sem GO específico). Compensação da 1:
  recriar `anyone can view product-media objects` e
  `anyone can view tenant-media objects`
  (`for select to anon, authenticated using (bucket_id = '…')`) e remover
  as duas policies novas, o que reabre a listagem.
- **Se qualquer migration falhar**, interromper antes do passo 4: o código no
  ar continua o da `main`. Cada migration roda na própria transação: a que
  falhou é desfeita por inteiro, mas **as anteriores continuam aplicadas**; o
  banco **não** volta sozinho ao estado de antes da janela (ensaiado: falha
  na 20ª de 39 deixou 147 aplicadas; corrigida a causa, o `migration up`
  seguinte aplicou as 20 restantes e chegou a 167). A compatibilidade da
  `main` foi provada com as 39 aplicadas, não com um estado parcial: conferir
  a lista remota e decidir, com GO, entre completar a sequência (preferível,
  depois de corrigir a causa) ou restaurar o backup da janela.

### Ensaio da janela única (30/12/2026, JON-237)

Laboratório local descartável (Supabase CLI 2.115.0, Postgres 17 do Supabase,
4 CPUs, dados sintéticos, nada fora do loopback), no SHA da PR #34
(`8c1f60a`): base de 128 com dados e depois as 39.

| O que | Resultado |
| --- | --- |
| Janela limpa: `supabase migration up` das 39 sobre a réplica com dados | **2,1 s** no total; a mais lenta (`20261222180000_sales_channel_stock`) 0,11 s; a maioria entre 0,04 e 0,07 s |
| Depois: `assert-after` | 167 versões na ordem dos arquivos, última `20261227140000`; policies de mídia fechadas; dados sintéticos intactos |
| Falha simulada na 20ª de 39 (`select 1/0` depois de um `create table`) | 147 aplicadas; a tabela criada pela migration que falhou **não existe**; retomada: +20, 167, `assert-after` aprovado |
| Índice de `orders` (`20261227110000`), tabela sintética com as 3 colunas do índice | 100 mil linhas: 0,17 s; 1 milhão: 1,9 s. Gravações em `orders` ficam bloqueadas enquanto o índice é criado |
| `main` `1630a29` sobre as 167, com o modelo de e-mail de produção | testes HTTP **17/17** e navegador **108/108** (36 por perfil: desktop, Pixel 7, 360 px) |
| `main` `1630a29` sobre as 167, com o modelo de e-mail **novo** | 105/108: só o cadastro falha nos três perfis (ver abaixo); HTTP 17/17 |

Os tempos da réplica são de tabelas pequenas: o tempo real depende do volume
da produção. Antes da janela, ler o tamanho de `orders` e de
`rate_limit_counters` pelo catálogo (`pg_class.reltuples`), sem ler dados, e
refazer a conta do índice (cerca de 2 s por milhão de linhas neste ensaio).

**Achado: o modelo de e-mail novo só pode entrar com o código novo.** O
`supabase/templates/confirmation.html` manda o link de confirmação para
`/auth/confirm`, rota que a `main` de produção (`1630a29`) não tem. Esse
modelo é configuração do Auth, aplicada à parte das migrations (no projeto
hospedado, pelo painel; ver [auth-email-release.md](auth-email-release.md)).
Se ele for colado antes do código novo estar no ar, o cadastro novo recebe um
link que dá 404. Hoje a confirmação por e-mail está **desligada** em produção
(`mailer_autoconfirm=true`), então não há e-mail de confirmação a quebrar, mas
a ordem vale no dia em que for ligada: **código novo no ar, depois o modelo**.
Na 1ª janela o job `rollout-replica-way-back` provou a volta com o modelo de produção (reiniciava a
pilha sem o modelo novo, mantendo o banco migrado). Desde 02/01/2027 a produção tem a rota e esse reinício saiu do job.

**Critério de interrupção da janela:** parar no primeiro erro de
`migration up`, sem repetir às cegas; a lista remota difere da esperada
(128 antes, 167 depois); passa de 5 minutos no total (dez vezes o ensaio);
qualquer migration fora das 39 aparece no `--dry-run`.

**O que este ensaio não prova:** o volume e a carga reais da produção (um
checkout durante o índice de `orders` espera até ele terminar); a restauração
do backup real (JON-136 e JON-137 seguem com o dono); a versão do Postgres da
produção (o ensaio usa a do Supabase local); o que acontece com tráfego de
verdade entre a migration e o deploy do código.

---

## Histórico — hotfix de novembro (PR #3 + PR #4)

## Candidato

| Item | Valor |
| --- | --- |
| Branch candidata | `codex/vexo-launch-blockers` (PR #3); PR #4 incorporada por fast-forward |
| SHA candidato | ver PR #3 / `docs/RELEASE_READINESS.md` (SHA integral, CI e homologação do mesmo SHA) |
| Produção atual | deployment `dpl_AJnRSLMhKw959n5DtwtemJ52ZkJ1`, commit `da1ab1d` (rollback de código) |
| Banco de produção | `vqbiurnfqkjkrenigxzv`, 123 migrations, última `20261026210716` |
| Migrations do release | 5, listadas abaixo; `node scripts/operations/release-migrations.mjs list` |

## Migrations do release, na ordem

Todas são de privilégio (GRANT/REVOKE) e comentário; **nenhuma altera
dados, RLS, funções ou tabelas**. A homologação de rollout aplica exatamente
esta sequência sobre uma réplica no estado da produção, com dados.

| # | Versão | Efeito | Compensação (só com GO, como nova migration) |
| --- | --- | --- | --- |
| 1 | `20261027150000_cart_product_read_grant` | service_role lê `products` → carrinho volta a funcionar | `revoke select on public.products from service_role;` (carrinho volta a falhar) |
| 2 | `20261107120000_order_confirmation_service_role_only` | RPC da confirmação sai de anon e vai para service_role | `grant execute on function public.get_order_confirmation(uuid, uuid) to anon;` (reabre exposição) |
| 3 | `20261107121000_anon_minimal_column_privileges` | anon só lê colunas da vitrine; sem DML anônimo | `grant select on public.tenants, public.tenant_domains to anon;` (reabre PIX/endereço) |
| 4 | `20261107122000_team_invite_service_role_grants` | convite de equipe funciona | `revoke insert, select on public.tenant_members from service_role; revoke select on public.roles from service_role;` |
| 5 | `20261107123000_team_management_authenticated_grants` | troca de função (só `role_id`) e remoção funcionam | `revoke update (role_id), delete on public.tenant_members from authenticated;` |

Compatibilidade de ordem: o código candidato funciona **antes e depois** de
cada migration (confirmação cai para o contrato antigo só em `42501`; PIX e
endereço já são lidos com service_role, que tem SELECT em `tenants`).
Ainda assim, o roteiro aplica migrations **antes** de promover o código para
que a janela de exposição termine junto com o deploy.

## Gates antes de pedir o GO técnico

1. CI e homologação de rollout **verdes no SHA integral** do candidato;
   `main` inalterada desde `da1ab1d` (senão refazer merge-tree e CI).
2. 🔒 Backup externo cifrado **da produção tirado na própria janela**, com
   readback íntegro e critérios de [backup-recovery.md](backup-recovery.md#critérios-verificáveis-de-aceite).
   O piloto de restore aceito é gate de **beta**; para o hotfix, exigir no
   mínimo o export + readback da janela (o free plan não tem PITR nem backup
   diário da plataforma — não há outro ponto de retorno de dados).
3. Lista remota de migrations imediatamente antes da janela: exatamente
   123, última `20261026210716`. Qualquer diferença → interromper.
4. Chaves modernas configuradas e testadas conforme
   [credentials-and-payments.md](credentials-and-payments.md); Preview já
   separado de Produção (sem `SUPABASE_SERVICE_ROLE_KEY`/`SUPABASE_SECRET_KEY`
   de produção no alvo Preview).
5. Registro da janela: operador, horário, deployment atual e candidato,
   critérios de interrupção abaixo e GO explícito.

## Roteiro de publicação (ordem exata, após GO)

1. 🔒 Congelar: desligar merges na `main` fora do operador; anotar
   deployment atual (`dpl_AJnRSLMhKw959n5DtwtemJ52ZkJ1`) como rollback.
2. 🔒 Backup da janela (gate 2). Sem bundle íntegro, **parar**.
3. 🔒 Conferir migrations remotas (gate 3).
4. 🔒 Aplicar as 5 migrations **somente** pelo mecanismo com histórico
   (`supabase db push` vinculado ao projeto, após `--dry-run` mostrar
   exatamente as 5, nesta ordem). Nunca `reset`, seed ou SQL avulso.
5. Verificar privilégios (SQL somente leitura do checklist "pós-migration"
   abaixo). Divergência → interromper e decidir compensação.
6. 🔒 Configurar na Vercel Production `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` e
   `SUPABASE_SECRET_KEY` (valores direto do painel Supabase para o cofre da
   Vercel, nunca por chat/commit). As legadas permanecem até o passo 10.
7. 🔒 Merge do PR #3 na `main` (dispara o build de produção). Conferir que o
   deployment promovido tem o **SHA candidato**; READY não basta.
8. Smoke de produção (abaixo), com o escopo sintético aprovado.
9. Observar 30 min: runtime errors, cron (deve parar de falhar sem MP
   configurado), Sentry sanitizado.
10. 🔒 Revogação das chaves legadas (seção própria) e probe after-revoke.

## Smoke de produção pós-deploy

Leitura (sem dados novos): home, `/loja/superbrands` com 4 produtos,
produto com variantes, `/api/health`, painel sem sessão → login, cron sem
token → 401, `/loja/superbrands/pedido/<uuid>` sem prova → "não encontrado".

Com escopo sintético aprovado (loja e conta de teste do proprietário, nunca
clientes reais): adicionar ao carrinho e **ver o item após reload**;
checkout WhatsApp até a confirmação; confirmação abre só com o link
recebido; URL sem `?acesso=` → "não encontrado"; cancelar o pedido sintético
e conferir devolução única do estoque; convidar, trocar função e remover um
membro sintético.

Probes de exposição (chave pública, sem sessão):
`POST /rest/v1/rpc/get_order_confirmation` → 401/403;
`GET /rest/v1/tenants?select=pix_key` → 401/403;
`GET /rest/v1/tenants?select=name,slug` → 200.

## Critérios de interrupção

Interromper e não seguir para o próximo passo se ocorrer qualquer um:
- migration remota diferente do esperado, ou `db push --dry-run` com algo
  além das 5 migrations;
- backup da janela incompleto ou readback divergente;
- deployment promovido com SHA diferente do candidato;
- carrinho vazio após adicionar, divergência de total/estoque, pedido
  duplicado, acesso cruzado entre lojas;
- chave pública lendo PIX, endereço ou pedido após as migrations;
- erro de autenticação/sessão generalizado, ou taxa de erro de runtime
  acima da linha de base de antes da janela;
- qualquer chamada a provedor externo (Mercado Pago, Asaas, e-mail) fora do
  escopo aprovado.

## Rollback

- **Código, antes da revogação**: promover de volta `dpl_AJnRSLMhKw959n5DtwtemJ52ZkJ1`.
  As migrations 1, 4 e 5 podem permanecer. O código antigo lê confirmação,
  PIX e endereço de retirada **com a chave pública**; com as migrations 2 e 3
  aplicadas, essas três telas deixam de funcionar. Decidir na hora, com GO:
  manter (loja sem confirmação/PIX/retirada até corrigir o candidato) ou
  aplicar as compensações 2 e 3 (reabre a exposição). Preferir corrigir e
  republicar o candidato.
- **Código, depois da revogação**: o deployment antigo usa as chaves legadas
  e **não serve**; o rollback é um build do SHA anterior com chaves modernas,
  preparado antes da revogação.
- **Banco**: compensações por migration na tabela acima, sempre como nova
  migration com GO. Restore de dados só para perda/corrupção, pelo
  procedimento de backup-recovery.md — nunca para falha visual.

## Troca e revogação das chaves antigas

Detalhes e probes em [supabase-key-rotation.md](supabase-key-rotation.md).
Resumo após o passo 9 estável:
1. 🔒 Confirmar que nenhum consumidor usa o JWT legado (Vercel Production e
   Preview, jobs, automações; Edge Functions: zero em 05/11).
2. 🔒 Desativar no painel Supabase as API keys legadas `anon` e `service_role`.
3. Probe `scripts/operations/verify-key-cutover.mjs` modo after-revoke:
   publishable lê catálogo, não lê carrinho; secret lê carrinho; **ambas as
   legadas 401**. Repetir smoke de leitura e login.
4. Remover os nomes legados da Vercel e rebuild. Registrar IDs e horários,
   nunca valores.
