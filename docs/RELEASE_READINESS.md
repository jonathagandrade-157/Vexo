# VEXO — relatório de prontidão comercial

Atualizado em 2026-12-27. **Sem liberação de produção, beta com dados reais
ou operação comercial.** Nenhum merge, migration de produção, deploy,
revogação, exportação real, carga ou mutação de teste em produção foi
executado nas rodadas abaixo.

## Integração JON-222: `claude/jon-222-integracao`, 27/12 (PR em rascunho com base na candidata; sem merge, deploy nem migration remota)

A partir da candidata `efff0a2`, por merge, sem rebase: vendas 1
(`3b249e7`), visual 5 (`673bdd6`, com as fontes do painel) e comprador 1
(`c96f319`, "Meus pedidos"); depois, comprador 1 `d747fec` (índice do
limiter) e visual 5 `38457fb` (parte D: início, Pedidos, loja suspensa,
estoque contado no banco). A candidata e a PR #31 ficam intactas. **11
migrations além da candidata, 167 no total**, última `20261227140000`; lista
e ordem em `docs/runbooks/controlled-release.md`. Nenhuma foi aplicada fora
do laboratório local. Testes automatizados **não** declaram o VEXO pronto.

## Vendas 1, cupom de desconto: `claude/jon-222-vendas-1` (JON-222), 27/12 (sem PR, merge, deploy nem migration remota)

Branch a partir da visual 4 (`7b5adac`), com o financeiro do checkout
(`26761c4`) trazido por merge, sem rebase. A candidata e a PR #31 ficam
intactas. O código testado é o de **`e18f66c`**; o commit seguinte muda só
este documento. `main` e produção seguem em `1630a29`. Testes automatizados
**não** declaram o VEXO pronto: faltam homologação hospedada (JON-181),
aparelho físico e piloto (JON-150).

**O que entra**
- Cupom percentual, fixo ou de frete grátis, com pedido mínimo, validade, limite total e por cliente, pausa e contagem de usos.
- Campo do cupom no carrinho e no checkout, com o pedido do site e do WhatsApp; o desconto vai para a nota, o ERP, o reembolso e a confirmação.
- Link do cupom: guarda o cupom no navegador (cookie httpOnly) e leva ao início, a um produto ou a uma categoria. O GET não grava no banco.
- Abaixo do pedido mínimo, aviso neutro: "Faltam R$ 80,00 em produtos para usar o cupom VERAO10." O vermelho fica para cupom inválido, vencido ou esgotado.
- Painel: aviso quando um cupom de frete grátis não serve. Isso acontece com o frete desligado ou com todas as formas ativas a R$ 0. O frete calculado pela transportadora conta como pago.
- "Copiar link" de cupom pausado, vencido, esgotado ou agendado avisa que o link não dá desconto agora.
- Destino do link:
  - listas de até 200 produtos e 200 categorias ativos;
  - acima disso, busca no servidor, aplicando só a resposta da última busca;
  - sem resultado, o link não é gerado e a cópia fica desligada.
- Domínio próprio: link, cookie, redirect e desconto no mesmo host; o painel copia o link já no domínio.
- `ORDER_CREATED` grava o total final do pedido (antes gravava 0 quando o total era calculado depois da inserção).

**Migrations além da candidata: 6, todas aditivas, 162 no total.** Nenhuma foi aplicada fora do laboratório local.

| Migration | O que faz |
| --- | --- |
| `20261225100000` a `20261225120000` | as 3 da visual 4 (seção abaixo) |
| `20261226100000_coupons` | tabelas de cupom e de uso, RLS e validação/reserva no checkout |
| `20261226110000_coupon_readers` | desconto do cupom para nota, ERP, reembolso e confirmação |
| `20261226120000_audit_order_created_on_commit` | `ORDER_CREATED` adiado para o commit, relendo `orders`: um registro por pedido, ator mantido; registros antigos não são alterados |

**Financeiro com cupom:** testes Postgres com cupom percentual, fixo e de frete grátis no gateway e no externo. Em todos, o título tem o valor de `orders.total` e o `ORDER_CREATED`, o mesmo total. Uma transação desfeita não deixa registro de auditoria.

**Validação completa no SHA congelado `e18f66c`** (27/12, horário UTC, banco novo, build novo)

| Suíte | Resultado |
| --- | --- |
| tsc | 0 erros |
| eslint | 0 erros (1 aviso em arquivo local fora do Git) |
| Unitários | 2.074/2.074 |
| PostgreSQL | 992/992 (82 arquivos) |
| E2E, 3 perfis (desktop, Pixel 7, 360 px) | **298 aprovados, 0 falhas**, 92 pulados pelos perfis (24,0 min) |

**Limitação registrada**
- Sem JavaScript, aplicar ou remover o cupom no checkout recarrega a página e apaga os dados já preenchidos. Um aviso aparece antes (`<noscript>`): "Use o cupom antes de preencher." No carrinho não há dado a perder.
- O teste de domínio próprio roda em http local, com o Chromium tratando a origem como segura (o cookie de `next start` é `Secure`). Em produção o domínio é https.

**Dependem de autorização do dono**
- As 6 migrations acima, em janela própria depois do passo 5 do runbook, com `--dry-run` mostrando exatamente estas.
- Qualquer PR, merge, deploy ou migration remota.

## Ordem visual 4 — `claude/jon-222-visual-4` (JON-222) — 26/12 (sem PR, merge, deploy nem migration remota)

Branch a partir da candidata `3de91bd`, que fica intacta, assim como a PR
#31. O código testado é o de **`7b5adac`**; o commit seguinte muda só este
documento. `main` e produção seguem em `1630a29`. Testes automatizados
**não** declaram o VEXO pronto: faltam homologação hospedada (JON-181),
aparelho físico e piloto (JON-150).

**O que entra**
- Resultados de busca e categoria, com caminho e botão no celular.
- Três modelos novos de vitrine (Mercado, Tecnologia, Beleza), escolhidos em Aparência.
- Lista paginada no servidor (24 por página).
- Busca sem diferença de acento e de caixa.
- Cadastro do lojista em duas etapas (link `token_hash`, aceite dos termos na etapa 2).
- Prévia Computador/Celular em Aparência.
- Cabeçalho do celular nos 8 modelos.
- 21 capturas.

**Migrations novas: 3, todas aditivas, 159 no total.** Nenhuma foi aplicada fora do laboratório local.

| Migration | O que faz |
| --- | --- |
| `20261225100000_storefront_templates_mercado_tecnologia_beleza` | amplia a lista aceita em `tenants.storefront_template` (NOT VALID, validada em seguida); default segue `commerce` |
| `20261225110000_products_effective_price` | coluna gerada com o preço pago (promocional ou preço), para ordenar antes do corte de página |
| `20261225120000_products_search_name` | coluna gerada com o nome normalizado (minúsculas, sem acento) para a busca |

**Validação completa no SHA congelado `7b5adac`** (26/12, hora de Brasília, banco novo, build novo)

| Suíte | Início → fim | Resultado |
| --- | --- | --- |
| tsc | 14:42 → 14:43 | 0 erros |
| eslint | 14:43 → 14:43 | 0 erros (1 aviso em arquivo local fora do Git) |
| Unitários | 14:43 → 14:43 | 2.019/2.019 |
| PostgreSQL | 14:44 → 14:44 | 949/949 |
| E2E, 3 perfis (desktop, Pixel 7, 360 px) | 14:44 → 15:10 | **263 aprovados, 0 falhas**, 70 pulados por perfil (26,0 min) |

O E2E anterior, em `2b127a4`, terminou com 2 falhas e não conta. Os dois testes estavam desatualizados; nenhum era defeito de tela.

- **signup-two-steps**
  - O teste esperava o PKCE (link inválido em outro navegador e login manual).
  - A pilha local só passou a usar o modelo `token_hash` de `0f6b674` ao reiniciar com o `config.toml`.
  - Agora o link confirma e abre a sessão no outro navegador, direto em `/cadastro?confirmed=1`.
- **master-motion**
  - O botão duplicado nunca fica visível para a pessoa. Medido com observador de DOM e amostragem por quadro: no máximo 1 linha visível.
  - A cópia existe por cerca de 1 ms dentro dos segmentos ocultos de streaming do React (`<div hidden id="S:n">`).
  - O modo estrito do Playwright conta elementos ocultos. O teste agora espera a lista assentar (uma linha) antes de agir.

**Aceite dos termos: proposta, não implementada**
- Hoje o aceite da etapa 1 vive só no cookie selado de 24 h. Não há registro no banco de qual versão foi aceita, por quem nem quando.
- Proposta: tabela só de inserção `public.terms_acceptances (id, user_id → auth.users, terms_version text, accepted_at timestamptz default now())`.
  - RLS: cada usuário lê só as próprias linhas; ninguém altera nem apaga.
  - Gravada na etapa 1, logo depois de a conta ser criada, com a versão vigente dos termos.
- Depende de decisão do dono: versão dos termos e texto jurídico.

**Dependem de autorização do dono**
- Modelo de e-mail do Auth hospedado com `token_hash` (sem ele, o link do cadastro não confirma em produção).
- As 3 migrations acima.
- Qualquer PR, merge, deploy ou migration remota.

## Correção do financeiro do checkout — `claude/jon-222-financeiro-checkout` (JON-222) — 26/12 (sem PR, merge, deploy nem migration remota)

**`3de91bd` não deve ser publicada sem esta correção.** O aceite da
candidata está suspenso até a revisão.

**Defeito.** `create_order_from_cart` insere o pedido com total 0 e grava o
total (e o frete) depois, na mesma transação. O título a receber era criado
no INSERT com esse 0, e `finance_upsert_title` ignora valor <= 0. Resultado:
nenhum pedido criado pelo checkout tinha conta a receber, nem depois de
pago. Os testes anteriores criavam o pedido por INSERT direto, já com o
total, e não pegavam o caso.

**Correção**, no próprio `20261222420000_finance_site_order_paid_after_retry.sql`
(ainda não aplicada em produção; a lista continua com 28 migrations):

- o título nasce num trigger adiado para o commit
  (`finance_site_order_on_commit`), que relê o pedido e usa o total final,
  com frete. Se o pedido for pago, recusado ou cancelado na mesma
  transação, esse estado já é aplicado;
- APPROVED sem título cria o título e o liquida. Isso cobre o pedido criado
  antes da migration e pago depois;
- pedido cancelado sem pagamento (`update_order_status` muda só
  `orders.status`) cancela o título, no gateway e no external. O trigger do
  financeiro passa a ouvir também `status`. A coluna nova
  `finance_titles.cancelled_by_order` marca esse caso: só ele reabre e
  liquida se o pagamento chegar depois, porque o dinheiro entrou na loja
  (comportamento de `paid-after-cancel`). Recusado, cancelado e aprovado
  depois continua como antes: título cancelado, sem liquidação.

**Limitação.** Pedidos do checkout já pagos antes da migration continuam
sem título; não há carga retroativa. Um levantamento em produção (só
leitura, com autorização) diria quantos são.

**Testes.** `tests/integration/finance-checkout.test.ts`, 12 casos, todos
pelo checkout real:

- com frete e sem frete;
- gateway: criado, pago e estornado;
- external: criado e confirmado pelo lojista;
- recusado, nova tentativa e pago;
- criado e aprovado na mesma transação;
- cancelado sem pagar, nos dois canais;
- cancelado e confirmado depois;
- pago e depois cancelado;
- pedido sem título pago depois;
- notificação e confirmação repetidas não duplicam;
- um título por pedido, com valor igual a `orders.total`.

Sobre a migration antiga, 11 dos 12 falham. Em `paid-after-cancel`, um caso
muda: o pedido cancelado pelo painel agora tem o título cancelado já no
cancelamento (antes ficava aberto), e a aprovação depois o reabre e
liquida.

**Navegador (3 perfis)**, com as specs de financeiro, pedidos e checkout:
`merchant-finance`, `merchant-orders`, `storefront-smoke`,
`buyer-resilience`, `isolated-commerce` e `action-feedback`.

- **87 aprovados.** Na primeira rodada, 84 passaram.
- Os 3 que falharam foram o mesmo caso de cadastro, nos 3 perfis: o
  Supabase local ainda usava o modelo de e-mail do visual 4. Depois de
  recriado com a configuração desta branch, `isolated-commerce` passou
  inteiro (30).

**Aviso "Cancelado com pagamento" do painel.** O texto lê o título real
(`paid_cents`), então conta a mesma história do financeiro:

| Caso | Título | Aviso |
| --- | --- | --- |
| Pago e depois cancelado | liquidado | "registrado como recebido" |
| Cancelado sem pagar, aprovado depois | fecha no cancelamento, reabre e liquida na aprovação | "registrado como recebido" |
| Recusado, cancelado e aprovado depois | cancelado, sem liquidação | "não está registrado como recebido" |
| Pedido pago antes desta correção, sem título | nenhum | não fala do financeiro |

Antes desta correção, os pedidos do checkout não tinham título, e o aviso
não falava do financeiro.

**Outros triggers de INSERT em `orders`:**

| Trigger | Lê total? | Resultado |
| --- | --- | --- |
| `audit_order_created` | sim, `new.total` | **Grava total 0** no `ORDER_CREATED` dos pedidos do checkout (conferido no banco de teste). Não afeta dinheiro. Não corrigido aqui: exige decisão (migration 29 ou outro arquivo) |
| `erp_enqueue_site_order` | não | Só enfileira o id quando o pagamento é aprovado. O documento é montado depois, lendo o pedido |
| `margin_on_site_order` | relê no commit | Já é adiado e relê `orders`. Correto |
| `notify_new_order` | não | Só número e nome |
| `orders_live_signal_insert` | não | Só o tópico |

## Release candidata `claude/vexo-candidate` (JON-222) — 24/12 (sem PR, merge, deploy nem migration remota)

Branch `claude/vexo-candidate`, avançada por fast-forward de `ea8da78` até
a ponta de `claude/jon-222-visual-1` (revisão 4b + ordem visual 1, abaixo).
O código testado é o de `e1245ce`; o commit seguinte muda só este
documento. `main` e produção seguem em `1630a29`
(`dpl_Pu5KqkScEJQG6K4bCBWKtqQcMeH8`). Banco de produção: 128 migrations
(catálogo lido em 24/12). A release segue com **28 migrations novas, 156
no total**: nenhuma migration nova desde `ea8da78`. Roteiro, ordem e
recuperação: [controlled-release.md](runbooks/controlled-release.md),
seção "Release atual". **Testes automatizados não declaram o VEXO pronto**:
faltam homologação hospedada (JON-181), aparelho físico e piloto (JON-150).

### Etapa 10 — cenários de negócio em `3e6f5daa02d7914337ef58c5c374e098b0a39fa6`

| Cenário | Onde | Resultado |
| --- | --- | --- |
| Última unidade com 5 compradores simultâneos | PostgreSQL (`checkout-concurrency`) | 1 pedido, estoque zero, 4 recusas sem resíduo |
| Última unidade entre canal, site e PDV | PostgreSQL (`multichannel-journey`) | o canal leva, o evento repetido não baixa, site e PDV recusam, todos os anúncios vão a zero |
| Última unidade vendida em dois canais | PostgreSQL (`multichannel-journey`) | uma baixa; o outro pedido fica visível, sem saldo negativo |
| Convergência de saldo nos canais | PostgreSQL (`sales-channel-stock-publish`) | 10 → 9 → 8 com envio velho concluindo por último termina em 8; ajuste para 12 converge em todos os canais uma única vez |
| Separação e expedição | PostgreSQL (`fulfillment`) | aprovados |
| Devolução parcial | PostgreSQL (`after-sales`) | reembolso único; peça avariada não volta ao estoque |
| Rentabilidade do PDV | PostgreSQL (`profitability`) | aprovado |
| PENDING no meio e nova tentativa paga | PostgreSQL (`payments-late-notification`, `finance`) | título reabre e liquida uma vez |
| Número de série e garantia | PostgreSQL (`serials-warranty`) | aprovado |
| Produto com opções e só variantes inativas | PostgreSQL (`cart`) + navegador | carrinho recusa (23514); vitrine mostra "Esgotado" |
| Total dos arquivos de cenário | PostgreSQL, banco novo | **118/118** |
| E2E completo, build novo no SHA exato | navegador local (desktop, Pixel 7, 360 px) | **204 aprovados, 0 falhas** (17,1 min) |
| `main` `1630a29` sobre o banco com 155 migrations | HTTP + navegador local | 17/17 e 108/108 |
| CI do SHA | GitHub Actions | unitários 1.843 + PostgreSQL 927; e2e; supabase-http (3 perfis, 68/68 cada); rehearsal; recovery-lab; rollout-replica — todos verdes |

### Revisão 3 — PR #27 e release de 28 migrations

Branch de trabalho `claude/jon-222-rev3`, a partir de `3e6f5da`. O código
testado é o de `e425cfc`; os commits seguintes mudam só documentação
(`docs/`, `AGENTS.md`). O SHA final da candidata é a ponta de
`claude/vexo-candidate`.

- **PR #27 incorporada** (`9bbbdf6`): webhooks Mercado Pago e Asaas sem
  segredo configurado respondem **503** (com segredo, nada muda); migration
  `20261214120000`: anon e usuários de outra loja não listam
  `storage.objects` de `product-media`/`tenant-media`; os buckets seguem
  públicos (vitrine abre as imagens pela URL) e a equipe da loja continua
  lendo, substituindo e apagando a própria mídia. Conflito só na réplica de
  rollout (mantida a conferência por sequência, com as verificações de
  mídia da PR).
- **Release: 28 migrations, 156 no total**, `20261214120000` antes das 27.
  `release-migrations.mjs` deriva a lista dos arquivos (28 pendentes sobre
  a base 128).

| Verificação | Ambiente | Resultado |
| --- | --- | --- |
| tsc / lint | local | 0 erros / 0 erros |
| Unitários + PostgreSQL, banco novo com 156 migrations | local | **2.776 aprovados**, 17 ignorados, 0 falhas |
| Acesso à mídia (sem sessão, outra loja, equipe, bucket público) | PostgreSQL | sem sessão: nada; dona da loja B não lista a mídia da A; equipe da A lê; bucket público |
| Webhook sem segredo / com segredo | unitário | 503 / fluxo de antes |
| Réplica de rollout 128 → 156 | Supabase local, dados sintéticos | antes: reproduz a listagem anônima da mídia; `migration up` aplicou 28; depois: **25/25**, 156 versões na ordem dos arquivos, 0 policies anônimas de SELECT em `storage.objects`, dados sintéticos idênticos |
| E2E completo da candidata sobre 156 | navegador local (3 perfis) | **204 aprovados, 0 falhas** (12,4 min) |
| `main` `1630a29` sobre 156 | HTTP + navegador local | 17/17 e **108/108** |
| Rollback com dados novos: `main` sobre o banco **depois** de o E2E da candidata gravar | HTTP + navegador local | 17/17 e **108/108**. O banco tinha 30 vendas de PDV, 21 movimentos de caixa, 21 operações de estoque, 72 títulos e 51 baixas, 18 pedidos de canal e 297 movimentos de estoque com `available_delta` |
| Rollback com dados novos na réplica hospedada | — | **não verificado** (depende de JON-181) |

### Pendências registradas (sem correção nesta rodada)

1. **Aprovação que chega para pedido já cancelado pelo lojista.** O
   pagamento fica `APPROVED` (o pedido mostra "Pago"), o pedido continua
   `CANCELLED` e o título financeiro continua cancelado, sem baixa
   (teste `payments-late-notification`: "pedido cancelado pelo lojista não
   reabre o título…"). O dinheiro entrou no provedor, mas não aparece no
   financeiro nem no resumo de vendas (cancelado sai). O lojista só vê a
   combinação na página do pedido (`/painel/pedidos/[id]`): selo
   "Cancelado" ao lado do selo de pagamento "Pago", **sem aviso** e sem
   filtro na lista de pedidos. Pendente: aviso na lista e no pedido
   ("pago após cancelamento — estornar ou reativar") e decisão do
   proprietário sobre o tratamento (estorno automático, reativação ou
   título de crédito).
2. **Produto com opções e nenhuma variante ativa.** A vitrine já mostra
   "Esgotado" e o carrinho recusa, mas o painel de produtos **não avisa** o
   lojista de que o produto, embora ativo, não pode ser vendido. Pendente:
   aviso no card/edição do produto ("ative ao menos uma variante").

### Revisão 4 — avisos ao lojista (branch `claude/jon-222-rev4`, na candidata pela ordem visual 1)

Resolve no painel as duas pendências acima, **sem migration** e sem mudar
o que o banco faz (o pedido não reabre e não há estorno automático):

1. **Pagamento recebido em pedido cancelado.** Regra única em
   `features/orders/paid-after-cancel.ts`: `status = CANCELLED` e
   `payment_status = APPROVED` (cobre a aprovação que chega depois do
   cancelamento e o cancelamento de um pedido já pago). A lista filtrada
   (`/painel/pedidos?alerta=cancelado-com-pagamento`) e o item no resumo do
   painel usam a mesma função (`withPaidAfterCancel` em
   `features/orders/data.ts`). O pedido mostra um aviso no topo que diz o
   que fazer (conferir e devolver o valor ou combinar com o cliente); a
   lista mostra a marcação "Cancelado com pagamento" em texto e ícone
   (filtro "Só cancelados com pagamento"). O reembolso confirmado pelo
   provedor (`REFUNDED`, final) tira o aviso.
   Limite conhecido: pagamento externo/manual confirmado pelo lojista não
   tem caminho de estorno no VEXO, então o aviso dele só some com uma
   decisão do proprietário sobre como registrar a devolução (exigiria
   gravar algo novo).
2. **Produto com opções e nenhuma variante ativa.** Regra em
   `features/products/variant-coverage.ts`, com dois casos: "Sem
   variantes" (gerar) e "Variantes inativas" (ativar). Aviso no card do
   catálogo e no topo da edição, com link para a seção `#variacoes`; na
   edição o aviso acompanha a tabela (some ao ativar, sem recarregar).

| Verificação | Onde | Resultado |
| --- | --- | --- |
| `tsc` e lint | local | 0 erros |
| Unitários + integração (banco novo, 156 migrations) | Postgres local | **2797 aprovados**, 17 pulados, 0 falhas (21 novos) |
| Integração nova (`paid-after-cancel`) | Postgres local, sessão do lojista sob RLS | cancelado → aprovado; notificação repetida; reembolso posterior; isolamento entre lojas; pedido pago normal e cancelado sem pagamento sem aviso; pago e depois cancelado também avisa: **6/6** |
| E2E focado (aviso de pagamento + variantes) | navegador local, 3 perfis | **6/6**, sem rolagem horizontal em 360 px |
| E2E completo | navegador local, 3 perfis | **210 aprovados, 0 falhas** (13,0 min) |

Capturas antes/depois: [docs/visual/jon-222-rev4](visual/jon-222-rev4/README.md).

#### Revisão 4b — texto fiel ao banco, datas de Brasília, erro registrado

1. **O aviso só afirma o que o banco faz.** O texto anterior dizia que o
   estoque não tinha sido baixado e que o valor não tinha entrado no
   financeiro; os dois estavam errados. O que acontece de fato:
   `update_order_status` devolve ao estoque, no cancelamento, as unidades
   reservadas pelo pedido (nos dois caminhos); `finance_from_site_order`
   liquida o título aberto quando o pagamento é aprovado, **antes ou
   depois** do cancelamento, e só estorna em `REFUNDED`. O título só fica
   sem liquidação quando um pagamento recusado ou cancelado já o tinha
   cancelado. Por isso a frase do financeiro vem do título real
   (`getSiteOrderFinanceState`, com a sessão do lojista: sem
   `finance.view` a RLS não devolve a linha e o aviso não fala do
   financeiro). Quando a ordem dos fatos é desconhecida, o aviso diz só
   "o pagamento está aprovado e o pedido está cancelado". A marcação virou
   "Cancelado com pagamento", que vale para os dois caminhos.
2. **Datas em Brasília em todo o produto.** O servidor roda em UTC e 39
   pontos em 31 telas e componentes formatavam data sem fuso: a hora saía
   3 h adiantada e, das 21 h à meia-noite, no dia seguinte. Todos, inclusive os 18
   que já usavam o fuso, passam agora por um formatador único
   (`formatBrasilia` em `lib/date/brasilia.ts`; `dateTime` = "24/12/2026
   às 22:30"). Datas puras (vencimento, validade) não mudam de dia. Os
   filtros "Hoje / 7 dias / 30 dias" de pedidos, histórico e auditoria
   começam à meia-noite de Brasília (`brasiliaPeriodStartISO`, mesma janela
   do `sales_summary`). Uma regra do lint e o teste
   `brasilia-date-guard` impedem data formatada fora do formatador.
3. **Erro não some em silêncio.** Se a contagem de pedidos cancelados com
   pagamento falhar, o erro é registrado no log do servidor (mesmo padrão
   `console.error` das outras leituras) e o painel continua sem o item.

| Verificação | Onde | Resultado |
| --- | --- | --- |
| `tsc` e lint (com a regra nova) | local | 0 erros |
| Unitários + integração (banco novo) | Postgres local | **2815 aprovados**, 17 pulados, 0 falhas |
| Integração nova | Postgres local | pago e depois cancelado pelo painel: estoque volta de 8 para 10 e o título continua liquidado; cancelado pelo painel e aprovado depois: estoque volta no cancelamento e a aprovação liquida o título aberto: **8/8** no arquivo |
| E2E completo | navegador local, 3 perfis | **210 aprovados, 0 falhas** (13,9 min) |
| Datas com o processo em UTC | unitário | `2026-12-25T01:30:00Z` → "24/12/2026 às 22:30"; "hoje" às 22:30 de 24/12 começa em 24/12 00:00 de Brasília |

### Ordem visual 1 — identidade da loja na compra (branch `claude/jon-222-visual-1`, na candidata)

Sem migration. Parte de `8ba31d0` (revisão 4).

1. **Tema pelo modelo, num lugar só.** `features/storefront/store-identity.ts`:
   commerce, editorial, minimal e premium são claros; fashion é escuro. O
   `StorefrontShell` recebe a loja resolvida (`store`) como prop
   obrigatória e põe `data-theme` e `data-storefront-template` na moldura;
   home, produto, carrinho, checkout, pedido e a prévia da aparência usam o
   mesmo `storefrontStoreFromTenant`. Antes, produto, checkout e pedido
   não recebiam o modelo e caíam no tema escuro do VEXO.
2. **Cor da loja legível.** `--store-primary-text` (em
   `lib/color/store-theme.ts`) é a cor da loja usada como texto, escurecida
   ou clareada só o necessário para 4,5:1 sobre os fundos do tema;
   `--store-primary` e `--store-on-primary` não mudam. Nas páginas da
   compra o roxo fixo do VEXO deu lugar à cor da loja. Aviso do Pix e
   botão do WhatsApp do pedido ficaram legíveis nos dois temas.
3. **Entrega e pagamento no produto.** Bloco junto do botão de comprar,
   só com dado cadastrado: modalidades ativas de `shipping_methods` (com
   frete ligado), no texto do checkout; pagamento pela mesma
   `resolveCheckoutAvailability` do checkout (Mercado Pago conectado e/ou
   WhatsApp com PIX, dinheiro ou cartão). Sem dado, sem linha. Não há
   linha de troca/devolução porque o VEXO não guarda essa política.
4. **Seções vazias e primeira tela.** Sem categoria ativa, a seção de
   categorias some das homes (commerce, editorial, fashion, premium) e o
   menu (desktop e gaveta) deixa de oferecer "Categorias"
   (`StorefrontStore.hasCategories`, obrigatório). No commerce sem banner,
   o hero fica mais baixo no celular e o primeiro produto começa em 360×800.
5. **Fonte de texto na vitrine.** Uma regra em `app/globals.css` limitada a
   `[data-storefront]` troca a monoespaçada de `font-label` pela Inter; o
   painel e o Master não mudam.
6. **Prazo com plural certo.** `lib/br/business-days.ts` é a função única
   do prazo ("até 1 dia útil", "até 5 dias úteis"): produto, checkout,
   pedido do comprador, pedido no painel e lista de formas de entrega.
7. **Revisão 4b incorporada** (merge de `bf23b54`): a validação abaixo
   "no SHA final" já inclui o aviso de pedido cancelado com pagamento e as
   datas de Brasília.
8. **Resumo do checkout não promete frete.** Antes, `selectedOption?.price
   ?? 0` mostrava "Frete: Grátis" e um total sem frete antes do CEP, numa
   loja que cobra frete. Agora o frete vem do estado
   (`features/storefront/checkout-shipping-summary.ts`): "Informe o CEP",
   "Calculando…", "Escolha a entrega", "Indisponível" (sem preço), "A
   combinar com a loja" (frete desligado, lido no servidor já antes do
   CEP) e "Grátis" só para opção escolhida de preço zero. Enquanto o frete
   não é conhecido a linha final é "Total sem frete". `OrderSummary` sem
   os textos novos (pedido gravado) continua mostrando o valor gravado.
   Valor cobrado e validação no servidor não mudam.
9. **Texto de exemplo dos campos legível.** Na loja pública o placeholder
   usa `--color-outline`: 4,83:1 no tema claro e 6,06:1 no escuro, bem
   abaixo do valor digitado (17,7:1 e 14,9:1); painel e Master não mudam.
10. **Respiro do destaque.** Commerce: espaço entre o hero e "Destaques da
    Coleção" no celular e no desktop; o primeiro produto continua na
    primeira tela a 360×800.
11. **Pedido gravado diz o mesmo que o checkout.** Com frete desligado o
    pedido grava `shipping_total` 0 sem modalidade, e confirmação, painel,
    e-mail e mensagem do WhatsApp mostravam "Grátis" (ou "R$ 0,00"). Agora
    uma função única (`lib/orders/recorded-shipping.ts`) decide: valor > 0
    mostra o preço; 0 com modalidade gravada, "Grátis"; sem modalidade, "A
    combinar com a loja" (no painel, "A combinar com o cliente") e a linha
    final "Total sem frete". O total é sempre o valor gravado; nenhum dado
    muda. Testes dos três casos nas quatro saídas e E2E de um pedido real
    da loja sem frete (confirmação e painel).
12. **E2E: localizadores visíveis.** No E2E completo de `965fd62`, 223
    aprovados e 2 falhas por cópia oculta momentânea do mesmo nó
    (`paid-after-cancel-alert` no desktop, `master-row-trial` a 360 px);
    os dois localizadores agora filtram só o visível.

**No SHA final `e1245ce`** (visual 1 + revisão 4b + itens 6 a 12):

| Verificação | Onde | Resultado |
| --- | --- | --- |
| `tsc` e lint | local | 0 erros |
| Build de produção (`next build`) | local, dentro do E2E | compilado sem erro |
| Unitários + integração (banco novo) | Postgres local | **2866 aprovados** (1931 unitários + 935 integração), 17 pulados, 0 falhas |
| E2E de identidade (`storefront-identity.spec.ts`) | navegador local, 3 perfis | **15/15**; loja com frete de R$ 19,90 (sem CEP "Informe o CEP" e "Total sem frete"; com CEP R$ 19,90 e "Total"; retirada "Grátis"; frete desligado "A combinar com a loja", e o pedido gravado diz o mesmo na confirmação e no painel), contraste do placeholder ≥ 4,5:1 e respiro ≥ 32 px abaixo do hero |
| E2E completo, build novo no SHA exato | navegador local (desktop, Pixel 7, 360 px) | **225 aprovados, 0 falhas** (22,2 min) |

Risco conhecido, sem relação com esta rodada: rodando só a integração,
`tenant-domains-verification` falhou uma vez porque conta domínios
`active` na tabela inteira enquanto `audit-pix-and-domain-changes` cria e
apaga um em paralelo. Os dois arquivos e as migrations não mudaram desde
`ea8da78`; duas novas rodadas em banco novo deram 935/935.

Em `965fd62`: unitários + integração 2858 aprovados; E2E completo 223
aprovados e 2 falhas de localizador (item 12).

Antes do merge (em `e678a03`):

| Verificação | Onde | Resultado |
| --- | --- | --- |
| `tsc` e lint | local | 0 erros |
| Unitários | local | **1894 aprovados** (30 novos: tema por modelo, loja resolvida, contraste 5 modelos × cor padrão/clara/escura, entrega e pagamento) |
| Unitários + integração (banco novo) | Postgres local | **2827 aprovados**, 17 pulados, 0 falhas |
| E2E focado (identidade, vitrine, comprador, ações) | navegador local, 3 perfis | **78/78** |
| E2E completo | navegador local, 3 perfis | **222 aprovados, 0 falhas** (16,2 min) |
| E2E novo (`storefront-identity.spec.ts`) | navegador local, 3 perfis | tema em home → produto → carrinho → checkout → pedido (commerce claro, fashion escuro), sem rolagem lateral, fonte de texto, foco visível; entrega e pagamento só com dado; bloco não refeito no cliente; categorias somem nos 5 modelos; primeiro produto na primeira tela em 360×800 |

Capturas antes/depois: [docs/visual/jon-222-visual-1](visual/jon-222-visual-1/README.md).

### Ordem visual 2 — hero, checkout e cabeçalho (branch `claude/jon-222-visual-2`, fora da candidata)

Base `3de91bd`; a candidata e o PR #31 não mudaram. Sem migration,
biblioteca nova, merge, deploy ou gasto.

- **A. Hero compacto sem banner** (fashion, editorial, premium e commerce;
  minimal já era): a 360×800 foto e preço do primeiro produto inteiros na
  primeira tela (commerce: uma coluna, o produto começa na primeira tela);
  a 1280×720 a primeira fileira aparece em mais da metade. Com banner, a
  altura de antes. "Sale Season" → "Temporada de ofertas", "Sale
  Exclusiva" → "Ofertas exclusivas", aba "Checkout" → "Finalizar compra".
- **B. Checkout no computador:** resumo e botão acompanham a rolagem
  abaixo do cabeçalho, com rolagem própria se forem mais altos que a tela;
  miniatura por linha com a foto que o carrinho já lê (sem consulta a
  mais), alt vazio porque o nome está ao lado, substituto sem foto.
- **C. Checkout no celular:** resumo recolhido no topo (`<details>`, sem
  JavaScript, alvo de 44 px, foco visível) com quantidade, rótulo e total
  da mesma conta do resumo completo do fim.
- **D. `tenant-domains-verification`:** confere só os próprios registros e
  o SQL da migration (nenhum `update`/`insert`/gatilho/`status`); três
  rodadas de integração em banco novo, 935/935.
- **Revisão: cabeçalho.** Era `fixed` com 64 px reservados para todos os
  modelos; o Premium no celular (cerca de 190 px) cobria o nome da loja,
  o botão do hero e o título do checkout. Agora `sticky`, ocupando a
  própria altura; Premium em uma linha no celular com nome longo
  truncado; menu e carrinho com 44 px; lupa da busca fora do texto em
  editorial e minimal. O E2E novo mede com `boundingBox` e falhava em
  `f602dc0` (título em 104 px, cabeçalho até 193 px).

**No SHA final `c215453`:**

| Verificação | Onde | Resultado |
| --- | --- | --- |
| `tsc` e lint | local | 0 erros |
| Build de produção | local, dentro do E2E | compilado sem erro |
| Unitários + integração (banco novo) | Postgres local | **2872 aprovados**, 17 pulados, 0 falhas |
| Integração isolada (banco novo) | Postgres local | **935/935** |
| E2E completo, build novo no SHA exato | navegador local (desktop, Pixel 7, 360 px) | **229 aprovados, 0 falhas** (21,7 min) |

Em `f602dc0` (antes da revisão do cabeçalho): unitários + integração 2872
aprovados; E2E completo 228 aprovados, 0 falhas.

Capturas antes/depois: [docs/visual/jon-222-visual-2](visual/jon-222-visual-2/README.md).

### Ordem visual 3 — página do produto, lista e formatos prontos (branch `claude/jon-222-visual-3`, fora da candidata)

Base `4995e33` (ponta validada da visual 2); a candidata `3de91bd` e o
PR #31 não mudaram. Sem migration, biblioteca nova, merge, deploy ou
gasto. Um commit por item.

- **1. Página do produto** (`6981f4f`): no celular, carrossel deslizável
  nativo (funciona sem JavaScript) com contador e barra fixa (opção,
  preço, botão) só quando o botão principal sai da tela por cima, com
  recuo e `scroll-padding` do mesmo tamanho para não cobrir conteúdo nem
  foco; no computador, coluna de compra sticky abaixo do cabeçalho. Opção
  esgotada riscada e desativada (combinação que nunca existiu mantém o
  aviso de antes); quantidade ao lado do botão. Descrição e entrega em
  `<details>` nativos, só com conteúdo real (não há campo de troca).
  Caminho Início > Categoria > Produto. Economia só com promoção real.
  A loja não tem configuração de parcelas nem de desconto no Pix, então
  nenhum dos dois aparece.
- **Correção do item 1** (`63e8b96`, pedida na revisão): opção
  desativada só quando esgotada em todas as variantes ativas; esgotada
  só na combinação atual fica riscada e clicável (matriz 2x2: de
  Preto+M chega-se a Azul+P e adiciona). Âncora `#comprar`: sem margem o
  preço ficava em y=0 sob o cabeçalho (69–77 px) nos 5 modelos; agora
  abaixo. Barra: mensagem do envio presa à seleção, recuo acompanha a
  altura; e, achado no teste, a barra não aparecia quando o botão
  começava abaixo da primeira tela e era pulado de uma vez (End, âncora).
  Foto principal: uma com prioridade por largura e a versão oculta não é
  pedida (medido em contexto novo a 390 e 1280 px).
- **2. Relacionados** (`3c91f3f`): mesma categoria, uma consulta no mesmo
  `Promise.all`, sem o atual e sem esgotados, até 4; a seção some sem
  categoria ou sem disponíveis.
- **3. Dados estruturados** (`a904f45`): `Product` com `Offer` (ou
  `AggregateOffer` com variantes) e `BreadcrumbList`, só com nome,
  descrição, fotos, preço cobrado, BRL e estoque reais, sem avaliação.
  JSON com `<`, `>`, `&`, U+2028 e U+2029 escapados (E2E com nome contendo
  `</script>`). `og:image` e cartão grande com a primeira foto real.
- **4. Lista** (`7b6e1c1`): duas colunas no celular também no commerce
  (substitui a uma coluna aceita na visual 1); total de produtos e
  "Ordenar por" (recentes, menor e maior preço, nome) por `?ordem=` no
  servidor, mantendo categoria e busca; sem JavaScript, botão "Ordenar".
- **5. Produto por modelo** (`12ef509`): tabela única por modelo —
  commerce com miniaturas embaixo; premium com foto grande e texto
  centralizado; minimal com carrossel e contador também no computador;
  editorial com foto larga em paisagem e descrição em destaque na largura
  toda; fashion com fotos duas a duas (uma foto ocupa a largura).
- **6. Formatos prontos** (`050cd4a`, `b6714bc`): 50 combinações dos 5
  modelos com cores por segmento, catálogo no código, filtro por
  segmento, prévia real sem salvar, "Desfazer" e "Aplicar formato" com
  confirmação, pela mesma ação e permissão de Aparência. Loja que não
  escolhe formato não muda. Contraste AA (4,5:1) da primária contra o
  texto do botão e contra todos os fundos do tema do modelo: os 50
  passaram sem ajuste. **Cor secundária:** hoje só aparece no hero do
  commerce sem banner (tom leve no degradê); nos outros 4 modelos é salva
  e não aparece. Nenhum efeito novo foi criado.

**Para a fase 2 (precisam de migration, não feitos):** fundo da loja,
fonte, arredondamento dos botões e ordem das seções por formato.

Capturas antes/depois em `docs/visual/jon-222-visual-3/` (20).

**No SHA final `db05139`:**

| Verificação | Onde | Resultado |
| --- | --- | --- |
| `tsc` e lint | local | 0 erros (1 aviso antigo) |
| Build de produção | local, dentro do E2E | compilado sem erro |
| Unitários + integração (banco novo) | Postgres local | **2903 aprovados**, 17 pulados, 0 falhas |
| Integração isolada (banco novo) | Postgres local | **935/935** |
| E2E completo, build novo no SHA exato | navegador local (desktop, Pixel 7, 360 px) | **242 aprovados, 0 falhas, 34 pulados** (21,5 min) |

Os 34 pulados são 17 testes que só rodam no perfil desktop, porque
definem as próprias larguras (página do produto 10, hero 3, lista 2,
formatos 1, resumo do checkout 1), pulados nos outros 2 perfis. Na
visual 2 eram 8 (4 testes). Unitários, integração, `tsc` e lint rodaram em
`63e8b96`: de lá para `db05139` só mudou um arquivo de teste, com `tsc`
e lint repetidos em `db05139`.

Em `63e8b96` o E2E completo deu 239 aprovados e 3 falhas, o mesmo
teste nos 3 perfis. O teste dos cards contava 8 em vez de 4 na busca: a
seção de ofertas da página inicial não segue a busca e mostrava produtos
em promoção que os testes novos deixam na mesma loja de teste. Corrigido
o teste em `db05139`. O defeito de tela (a busca mostra ofertas que não
têm a ver com ela) entra no primeiro commit da visual 4.

### Ordem visual 4 — migrations (branch `claude/jon-222-visual-4`, fora da candidata; seção completa no fechamento)

Três migrations aditivas, aplicadas só no banco local. Nenhuma foi aplicada
no banco remoto: isso depende de autorização própria.

| Ordem | Migration | O que faz | Custo ao aplicar |
| --- | --- | --- | --- |
| 1 | `20261225100000_storefront_templates_mercado_tecnologia_beleza` | aceita os modelos Mercado, Tecnologia e Beleza | só troca a restrição de valores |
| 2 | `20261225110000_products_effective_price` | coluna gerada `effective_price` e 2 índices parciais (ordem por preço e recentes na lista paginada) | coluna STORED: reescreve `products` com bloqueio enquanto é criada |
| 3 | `20261225120000_products_search_name` | função `search_normalize` e coluna gerada `search_name` (busca sem acento nem caixa) | coluna STORED: reescreve `products` com bloqueio enquanto é criada |

- As três vão ao banco **antes** do código da visual 4: a vitrine pede
  `effective_price` e `search_name` ao PostgREST, e sem as colunas a lista e a
  busca respondem com erro.
- Cada coluna STORED reescreve a tabela `products` inteira uma vez, e as
  escritas na tabela esperam até o fim. Com o catálogo do piloto é coisa de
  segundos, mas a aplicação deve ser feita fora do horário de venda.
- `search_normalize` e `searchNormalize` (em
  `features/storefront/listing-page.ts`) usam as mesmas duas listas de
  letras; mudar uma exige mudar a outra e reaplicar a coluna.

## Distribuição de estoque aos canais (JON-178) — 22/12 (branch `claude/channel-stock-publish`, sem PR nem merge, DESLIGADA)

- Criada a partir de `claude/tiktokshop-channel`. Migration
  `20261222220000_channel_stock_publish.sql` (135ª): fila "último valor
  vence" por anúncio vinculado, zeros primeiro, reenvio com espera e
  bloqueio de recusas definitivas; opção por conexão, desligada.
- Escrita em Mercado Livre (`available_quantity`, preservando variações),
  Shopee (`update_stock`) e TikTok Shop (Update Inventory). Nada foi enviado
  a nenhuma loja: só mocks e Postgres. Duas travas: variável
  `SALES_CHANNEL_STOCK_PUBLISH=enabled` e opção do lojista por canal.
- Testes: 13 unitários e 5 no Postgres (inclui venda no Mercado Livre
  enfileirando o novo saldo para a Shopee); suítes completas verdes (1668
  unitários, 815 de integração).
- **Limite conhecido:** a API do TikTok Shop não aceita quantidade 0; o zero
  fica bloqueado e visível no painel até uma decisão (desativar SKU).
- Reforço: envio de reserva antiga nunca deixa valor velho no canal
  (10→9→8 fora de ordem termina em 8); prévia antes de ligar.
- JON-179 (migration 136, `20261222230000`): conferência de saldo por
  anúncio; o retrato do canal nunca muda o saldo central; o gestor decide
  (reenviar saldo VEXO ou adotar o número do canal), com auditoria e
  recusa de decisão sobre retrato velho.
- JON-177 (migration 137, `20261222240000`): publicar anúncio da Shopee/TikTok
  na loja com prévia; sem duplicar página entre canais; ambíguo vai para
  revisão; pausar no canal respeita outro anúncio ativo e a decisão do
  lojista; adesão aos anúncios novos por loja e canal (cron atrás de
  `SALES_CHANNEL_LISTING_IMPORT=enabled`, desligado por padrão). Navegador:
  publicar, cliente escolhe M e põe no carrinho certo, TikTok vincula à mesma
  página, isolamento (3 tamanhos de tela).
- JON-180 — jornada multicanal integrada (`tests/integration/multichannel-journey.test.ts`):
  camiseta 10 M / 4 G; uma venda M por Mercado Livre, Shopee, TikTok Shop,
  site (checkout seguro) e PDV: 10→9→8→7→6→5; todos os anúncios M
  confirmados em 5 e G em 4; conferência sem divergência; página pública
  única. Também: venda antes da ativação, evento repetido, retrato fora de
  ordem, cancelamento antes do envio, devolução física por revisão, ajuste
  manual, canal indisponível (retry com espera), última unidade em dois
  canais e isolamento. APIs dos canais simuladas pelos pontos de entrada da
  leitura (`sales_channel_upsert_order`/`_listings`) e pela fila de envio
  (claim/finish), sem rede. Navegador (Supabase local descartável, build de
  produção): JON-177, PDV, checkout, pedidos, carrinho e vitrine (21/21).
- JON-181 — homologação real por canal **pendente de acesso externo**; matriz,
  roteiro e ações manuais em [channel-homologation.md](runbooks/channel-homologation.md).
- JON-185 — modos ERP (migration `20261222250000_erp_modes.sql`, 138 no
  total; branch `claude/erp-modes`): quem controla catálogo, preço,
  estoque, fiscal e financeiro; no conectado a venda baixa na hora, vira
  evento para o ERP e a confirmação (versão crescente + eventos absorvidos)
  nunca baixa de novo; troca com prévia, divergência exige `keep_vexo` ou
  `use_erp`, histórico e auditoria. Contratos em
  [erp-modes.md](architecture/erp-modes.md). Testes:
  `tests/integration/erp-modes.test.ts` (6) e
  `tests/e2e/merchant-erp-modes.spec.ts` (3 tamanhos de tela).
- JON-186 — compras (migration `20261222260000_purchases.sql`, 139 no total;
  branch `claude/erp-purchases`): fornecedores, pedido com frete rateado em
  centavos, recebimento parcial idempotente com recusa, devolução,
  histórico `inventory_movements`, custo médio e eventos de contas a pagar.
  Runbook [purchases.md](runbooks/purchases.md). Testes:
  `tests/integration/purchases.test.ts` (6), `tests/unit/purchases-schema.test.ts`
  e `tests/e2e/merchant-purchases.spec.ts` (3 tamanhos de tela). Também
  corrige a corrida do formulário de produto que às vezes não levava à
  edição depois de "Produto salvo".
- JON-187 — inventário (migration `20261222270000_inventory_control.sql`, 140
  no total; branch `claude/erp-inventory`): físico por depósito, reservas,
  disponível (= o que os canais publicam), contagem por código com revisão,
  perdas, avarias e transferências idempotentes, cada movimento explicado.
  Runbook [inventory.md](runbooks/inventory.md). Testes:
  `tests/integration/inventory-control.test.ts` (5, inclui contagem
  concorrente com venda), `tests/unit/inventory-schema.test.ts` e
  `tests/e2e/merchant-inventory.spec.ts` (3 tamanhos de tela).
- JON-188 — pós-venda (migration `20261222280000_after_sales.sql`, 141 no
  total; branch `claude/erp-after-sales`): atendimento com protocolo a partir
  da venda do balcão, troca com diferença, vale ou reembolso único,
  recebimento físico e inspeção separados (só aptas voltam, no depósito
  escolhido), gaveta do caixa e histórico. Runbook
  [after-sales.md](runbooks/after-sales.md). Testes:
  `tests/integration/after-sales.test.ts` (4), `tests/unit/after-sales-schema.test.ts`
  e `tests/e2e/merchant-after-sales.spec.ts` (3 tamanhos de tela).
- JON-189 — financeiro do lojista (migration `20261222290000_finance.sql`,
  142 no total; branch `claude/erp-finance`): títulos a pagar e a receber por
  parcela, nascidos de compras, devoluções a fornecedor, PDV (cartão em D+30),
  pós-venda, pedidos do site e marketplaces; liquidação parcial, estorno único,
  previsão x realizado; importação de repasse ou extrato identificado com hash
  (o mesmo arquivo não duplica), diferença rastreável (R$ 80 esperado, R$ 77
  recebido → R$ 3 a revisar como taxa, frete ou ajuste) e reprocessamento.
  Assinatura SaaS fora. Runbook [finance.md](runbooks/finance.md). Testes:
  `tests/integration/finance.test.ts` (5), `tests/unit/finance-schema.test.ts`
  e `tests/e2e/merchant-finance.spec.ts` (3 tamanhos de tela).
- JON-190 — fiscal e exportações contábeis (migration `20261222300000_fiscal.sql`,
  143 no total; branch `claude/erp-fiscal`): núcleo neutro de emissor com
  **emissor simulado, sem valor fiscal**. NFC-e do balcão, NF-e do site, NF-e
  de devolução ligada à original; número reservado uma vez; rejeição →
  correção → reenvio com o mesmo número; resposta perdida → reconsulta sem
  emissão duplicada; cancelamento justificado; contador com acesso restrito e
  com prazo; exportação por competência; credencial só por referência.
  Homologação real bloqueada por constraint até a decisão fiscal (UF,
  operação, emissor) e o adaptador do emissor. Também corrige a rolagem
  horizontal no celular dos formulários de Financeiro/Conciliação. Runbook
  [fiscal.md](runbooks/fiscal.md). Testes: `tests/integration/fiscal.test.ts`
  (5), `tests/unit/fiscal-flow.test.ts` e `tests/e2e/merchant-fiscal.spec.ts`
  (3 tamanhos de tela).
- JON-191 — expedição, entrega parcial e retirada na loja (migration
  `20261222310000_fulfillment.sql`, 144 no total; branch `claude/erp-fulfillment`):
  fila por pedido e canal (site e marketplaces), separação por variação com
  leitura de código de barras ou SKU (código fora do pedido e unidade a mais
  viram erro visível e registrado), volumes de envio (conferência, etiqueta com
  transportadora e rastreio, despacho, entrega) e de retirada (código de 6
  dígitos, quem retirou). Toda confirmação é idempotente: repetir não despacha
  nem baixa duas vezes. A expedição consome a reserva feita na venda (não baixa
  estoque de novo); pedido com volume que já saiu não pode mais ser cancelado.
  O pedido do site anda sozinho (Em preparo → Enviado → Entregue) e o histórico
  mostra cada volume. Sem integração com transportadora: o rastreio vem da
  etiqueta comprada fora. Runbook [fulfillment.md](runbooks/fulfillment.md).
  Testes: `tests/integration/fulfillment.test.ts` (6),
  `tests/unit/fulfillment-schema.test.ts` e
  `tests/e2e/merchant-fulfillment.spec.ts` (3 tamanhos de tela).
- JON-192 — conector de ERP: API, callbacks e primeiro conector (migration
  `20261222320000_erp_connector.sql`, 145 no total; branch `claude/erp-connector`):
  contrato único de provedor (catálogo com variações, envio de venda, saldo
  oficial, movimento de estoque) com **ERP simulado** enquanto o ERP do piloto
  não é escolhido. Fila por registro com chave de idempotência, lease
  (`skip locked`), nova tentativa com espera crescente (1/5/15/60/240 min,
  parada após 6), falha e motivo visíveis por registro e botão Reprocessar.
  Importação vincula o produto existente por SKU (sem duplicar); item que a
  loja não tem vai para revisão no modo VEXO principal e é criado quando o
  catálogo é do ERP. Com catálogo/preço controlados pelo ERP, o banco recusa
  edição local desses campos. Vendas do PDV e do site vão com `moves_stock:false`
  (o estoque chega ao ERP só pelos movimentos: sem baixa dupla). Callback por
  conexão com HMAC-SHA256 (janela de 5 min, segredo exibido uma vez, guardado
  fora do alcance do painel) e deduplicação pelo id do evento. Cron
  `/api/cron/sync-erp` criado, **não agendado** em `vercel.json` (agendar é
  decisão de deploy). Nenhum ERP real declarado compatível: falta conta de
  teste. Doc [erp-connector.md](architecture/erp-connector.md), runbook
  [erp-connector.md](runbooks/erp-connector.md). Testes:
  `tests/integration/erp-connector.test.ts` (8), `tests/unit/erp-connector.test.ts`
  (7) e `tests/e2e/merchant-erp-connector.spec.ts` (3 tamanhos de tela).
- JON-193 — margem e rentabilidade (migration `20261222330000_profitability.sql`,
  146 no total; branch `claude/erp-margin`): margem de contribuição antes de
  impostos e despesas fixas, com custo médio e taxas **vigentes na venda**
  (fotografados no fim da transação que confirma a venda; mudar depois não
  reescreve). Regras de taxa por canal versionadas (comissão, taxa fixa, frete
  assumido, retido no repasse, estorno de comissão na devolução). Visão por
  canal, produto (taxas e frete rateados) e pedido, com filtro de período e
  canal; repasse previsto × recebido × diferença sem contar a mesma taxa duas
  vezes. Custo ausente explícito e informável uma vez; devolução parcial do
  pós-venda reduz receita, recupera o custo do apto e registra a perda do
  avariado. Aceite: R$ 100 − 45 − 14 − 6 = R$ 35; previsto R$ 80, recebido
  R$ 77. Runbook [margin.md](runbooks/margin.md). Testes:
  `tests/integration/profitability.test.ts` (8), `tests/unit/margin-schema.test.ts`
  (5) e `tests/e2e/merchant-margin.spec.ts` (3 tamanhos de tela).
- JON-194 — clientes, equipe comercial, múltiplos caixas e filiais (migration
  `20261222340000_branches_sales_team.sql`, 147 no total; branch
  `claude/erp-sales-team`): filial = unidade com depósito próprio; caixas por
  filial com **um caixa aberto por caixa físico** (antes: um por loja) e
  fechamento independente; venda no balcão baixa primeiro o depósito da filial
  do caixa. Acesso por filial (sem atribuição = todas; dono/admin sempre todas).
  Cadastro e histórico de clientes (balcão cadastra, só `customers.update`
  edita). Orçamento com preço congelado, convertido **uma vez só** (concorrência
  testada) e recusado se o preço mudou. Vendedor por venda com comissão
  versionada (padrão e individual), ajustada quando o pós-venda é resolvido.
  Venda numa filial com retirada em outra: baixa o disponível, reserva o
  físico, transferência e entrega com código de 6 dígitos. Visão por filial.
  O pós-venda usa o caixa de quem atende. Runbook
  [sales-team.md](runbooks/sales-team.md). Testes:
  `tests/integration/branches-sales-team.test.ts` (6),
  `tests/unit/sales-team-schema.test.ts` (7) e
  `tests/e2e/merchant-sales-team.spec.ts` (3 tamanhos de tela).
  **Correção de produção encontrada no caminho**: `getTenantCommercialContext`
  embutia `plans(...)` sem nomear a FK; com `plan_id` e `pending_plan_id` o
  PostgREST recusa (PGRST201) e o painel mostrava todo recurso do plano como
  travado (cadeado em Clientes, Vexo AI e Entrega) mesmo no plano Pro. Corrigido
  com `plans!subscriptions_plan_id_fkey` e teste
  `tests/unit/tenant-plan.test.ts`. Também: `tests/integration/pdv-balcao.test.ts`
  fechava os caixas de **todas** as lojas do banco de teste (corrida com outros
  arquivos); agora só os das lojas dele.
- JON-195 — ensaio local dos dois pilotos (branch `claude/erp-pilots`, sem
  migration nova): `tests/integration/pilot-rehearsal.test.ts` roda a jornada
  inteira em duas lojas sintéticas — A com a VEXO como ERP (livro e garrafa
  por capacidade) e B com ERP externo simulado (cabo e secador por voltagem):
  compra parcial, inventário, publicação, venda no PDV/site/canal, troca,
  expedição, fechamento, repasse, margem, isolamento e permissões. Saldo sem
  divergência nos dois perfis; ERP com 0 pendências. Lacunas registradas:
  repasse de marketplace sempre pede resolução manual da linha (título pelo
  bruto) e catálogo do ERP sem custo médio. GO/NO-GO em
  [pilot-rehearsal.md](runbooks/pilot-rehearsal.md): A **GO** para piloto
  acompanhado após release e JON-150; B **NO-GO** com ERP real até haver conta
  de teste e adaptador homologado.
- JON-196 — extensões por segmento (branch `claude/erp-serials`). Migration
  `20261222350000_serials_warranty.sql`, 148 no total. Eletrônicos
  implementado: produto com número de série e garantia em meses, entrada das
  séries limitada ao estoque físico, venda no PDV com a série na mesma
  transação, pendências do site, consulta pela série com histórico, garantia
  (abrir, diagnosticar, reparar, trocar dentro do prazo ou recusar com
  motivo) e devolução ao fornecedor. Telas em Estoque → Números de série.
  Mercado (peso/lote) e móveis (encomenda/entrega agendada) ficam com roteiro,
  impacto no núcleo e issues em
  [segment-extensions.md](runbooks/segment-extensions.md). Também tirou três
  testes de integração instáveis por disputa entre arquivos paralelos (fila
  global de publicação nos canais e contagem global do vault).
- Revisão de exposição ao anon (branch `claude/erp-serials`). Migration
  `20261222360000_anon_inventory_columns.sql`, 149 no total. A 260000
  (compras) criou `product_inventory.average_cost_cents`, e o grant de tabela
  do anon (policy pública de estoque) o tornava legível pela API para todo
  produto ativo. Agora anon lê só id, tenant_id, product_id, variant_id e
  stock_quantity; `low_stock_threshold` saiu junto. Produção não tinha a
  coluna de custo. `tests/integration/anon-column-exposure.test.ts` falha se
  surgir coluna sensível legível pelo anon. Fica para decisão:
  `shipping_settings.origin_zip`, legível pelo anon desde antes.
- Origem de cada movimento do estoque (JON-222, etapa 3, branch
  `claude/erp-serials`). Migration `20261222370000_inventory_movement_sources.sql`,
  150 no total. Antes, a venda no PDV, no site e nos canais entrava no
  histórico como `external`, sem documento, e a troca ou reposição do
  pós-venda só tinha o protocolo na nota. Agora:
  - a venda vira `sale` (o estorno no canal, `sale_reversal`), com a venda do
    PDV, o pedido do site ou o pedido do canal;
  - o pós-venda aponta para o atendimento;
  - a tela do item mostra "Origem: …".

  A ligação acontece na mesma transação da baixa, por gatilho na linha do
  documento, e não altera o que já foi confirmado.

  Prova: `tests/integration/erp-purchase-return-margin.test.ts` faz a compra
  em 6 + 4, vende 3 e devolve 1, conferindo:
  - estoque 10 → 7 → 8;
  - custo médio de R$ 10,10 com o frete;
  - restituição de R$ 50;
  - na margem, custo de 2 unidades depois da devolução;
  - documento de cada movimento.

  A jornada multicanal confere o documento das cinco vendas e dos dois
  estornos.

  Continuam como `external`, sem documento: cancelamento de pedido do site,
  edição manual do saldo e reposição de troca em garantia.
- Conectores e pagamentos com resposta perdida (JON-222, etapa 5, branch
  `claude/erp-serials`). Migration
  `20261222380000_payment_paid_at_first_confirmation.sql`, 151 no total.

  **Pagamento online:** quando o cliente reenvia o checkout depois de perder
  a resposta, o resultado é 1 pedido, 1 baixa, a mesma chave
  `vexo-order-<id>` e 1 cobrança. O teste
  `tests/unit/checkout-online-payment-resend.test.ts` usa gateway simulado e
  cobre três casos: o redirecionamento perdido, a resposta do gateway
  perdida depois de criar a cobrança, e dois reenvios ao mesmo tempo.

  **Estoque no canal, resposta perdida depois de o canal aplicar:** o
  envio volta à fila e o reenvio manda o mesmo saldo absoluto pelo mesmo
  vínculo, sem somar. A conferência agora mostra ao lojista o motivo de
  cada envio falho ou recusado.

  **Zero no TikTok Shop:** continua bloqueado sem chamar a API, porque a
  documentação não confirma desativar ou reativar o SKU. O lojista vê o que
  fazer, e a reposição volta a enviar sozinha.

  **Conciliação do Mercado Pago com notificação atrasada:** depois da
  conciliação, a aprovação repetida, a notificação antiga "pendente" e a
  recusa de outra tentativa não duplicam nem regridem. A auditoria registra
  uma aprovação. Corrigido: a aprovação atrasada regravava `paid_at`, que
  agora guarda a primeira confirmação.

  **Asaas (JON-145):** inalterado; os testes do gateway e do webhook passam
  (50/50).

  **Deadlock entre PDV e pedido externo na última unidade** (achado na
  validação da candidata, preexistente). A corrida falhava em cerca de
  metade das execuções: o canal numerava o título financeiro antes de
  baixar o saldo, e o PDV fazia o contrário. O estoque ficava certo, mas o
  pedido terminava 'error' (`db_40P01`). A migration
  `20261222390000_channel_order_finance_after_stock.sql` (152) adia esse
  gatilho para o commit. Um teste determinístico com duas conexões falhava
  3/3 antes e passa depois; a corrida original passou de 13/25 para 0/25
  falhas.

  **"Pagar agora" no pedido online pendente** (branch
  `claude/jon-222-pay-now`). A página do pedido, que já exige a prova
  assinada, mostra o botão só para pedido do checkout com pagamento
  pendente ou recusado. Aprovado, reembolsado, cancelado e pedido do
  WhatsApp não mostram. A Action confere a prova e o limite de taxa do
  checkout. Nunca cria pedido, baixa ou cobrança nova:
  - sem cobrança gravada, repete a criação com a mesma chave
    `vexo-order-<id>`;
  - com cobrança, consulta antes no Mercado Pago todas as tentativas do
    pedido. Aprovada ou reembolsada: avisa que já foi recebido. Pix ou
    boleto em processamento: avisa e não abre outra tentativa. Falha na
    consulta: não redireciona;
  - só então reabre a MESMA preference, guardada em
    `payments.preference_id` (migration
    `20261222410000_payment_preference_id.sql`, 154, aditiva). O webhook
    sobrescreve `external_id` com o id do pagamento, mas não essa coluna.
    Linhas antigas, sem a coluna preenchida, tentam `external_id`
    conferindo `external_reference`; se não bater, orientam o cliente;
  - com 409 e sem link, orienta o cliente e mostra o contato da loja, sem
    trocar a chave.
  Testes: `tests/unit/checkout-pay-now.test.ts` (inclui recusa notificada
  pelo webhook → mesma preference) e
  `tests/integration/payments-late-notification.test.ts` (a preference
  sobrevive ao webhook e ao reenvio do checkout).

  O botão também aparece quando o pagamento foi cancelado (Pix ou boleto
  vencido) e o pedido continua aberto, com o texto "Seu pedido continua
  aberto: você pode pagar de novo abaixo". Pedido cancelado nunca mostra.
  A regra fica num lugar só (`features/checkout/pay-now-eligibility.ts`),
  usada pela página e pelo servidor.

  **Venda paga depois de recusa entra no financeiro** (migration
  `20261222420000_finance_site_order_paid_after_retry.sql`, 155). A recusa
  cancela o título a receber; uma aprovação posterior agora reabre só o
  título cancelado por falta de pagamento e liquida o valor uma vez.
  Pedido cancelado e reembolsado não reabrem, e a repetição da notificação
  não duplica. Antes, o pedido ficava PAID com o título cancelado e sem
  recebimento. A margem e o resumo de vendas já contavam a venda nesse
  caminho; o teste confere a margem ativa.

  **Reembolso é final** (migration
  `20261222400000_payment_refund_is_final.sql`, 153). Uma aprovação antiga
  que chegava depois do reembolso voltava pedido e pagamento para pago.
  Agora nada sucede o REFUNDED, e a linha do pagamento é lida com
  `for update`: notificações simultâneas são aplicadas uma de cada vez.
  Ordem de travas: payments e depois orders; nenhuma função trava orders
  antes de payments. Recusado ou cancelado seguem podendo ser aprovados
  depois. Teste com duas conexões reais nos dois sentidos (falhava antes da
  trava) e sequencial.

  **Dependem de conta sandbox ou homologação (não validado):**
  - se `/checkout/preferences` do Mercado Pago devolve a mesma preference
    para a chave repetida ou responde 409. Com 409, nada duplica; o
    "Pagar agora" orienta o cliente e mostra o contato da loja;
  - a resposta real dos canais a reenvios;
  - zerar ou desativar um SKU no TikTok Shop.

- Catálogo do lojista em cards multicanal com ações em lote (JON-222,
  etapa 6, branch `claude/jon-222-product-cards`). Sem migration.

  A página de produtos troca a tabela e os cards móveis por uma grade de
  cards (React Aria GridList). Cada card mostra foto, SKU, preço, situação,
  saldo disponível ("sem estoque" quando zerado, "Sem controle" sem
  estoque), reservado e o estado de cada canal conectado, só com dados que
  já existem: em dia, enviando, saldo diferente (com os dois números),
  envio falhou ou recusado (com o motivo), saldo não informado pelo canal,
  envio desligado, sem anúncio, reconectar e sem acesso. Lista de um canal
  cortada em 200 anúncios é avisada.

  A ação em destaque resolve a pendência mais grave ("Revisar pendência da
  Shopee", leva à seção do canal); sem pendência, "Abrir". Editar,
  histórico do estoque, ativar/desativar e excluir (com confirmação) ficam
  no menu secundário. Abrir (clique ou Enter no card), selecionar (caixa ou
  Espaço) e executar (barra de lote) são separados. O lote envia uma vez só
  (toque duplo não repete), informa falha parcial com o nome de cada
  produto e deixa só os que falharam selecionados para "Tentar de novo".
  Permissões: products.update para lote e status, products.delete para
  excluir; sem products.view a página não mostra o catálogo e o servidor
  recusa o lote.

  Testes: `tests/unit/catalog-cards-logic.test.ts` (15) e
  `tests/e2e/merchant-catalog-cards.spec.ts` (desktop, Pixel 7 e 360 px:
  teclado, toque, lote com falha parcial, exclusão com foco devolvido,
  permissões).

- Cards da vitrine (JON-222, etapa 7, branch
  `claude/jon-222-storefront-cards`). Sem migration.

  A listagem pública passa a ler estoque e variantes ativas, pela mesma
  RLS anon da página do produto. Abrir o produto (foto e nome) e a ação do
  card ficam separados:
  - produto simples disponível: "Adicionar" (1 unidade, mesma Action da
    página do produto, que revalida produto e variante). Toque duplo vira
    1 unidade; sem JavaScript, o envio termina no carrinho;
  - produto com variantes: "Escolher opções", que leva à página do
    produto, onde a opção continua obrigatória;
  - esgotado (simples, ou todas as variantes zeradas): selo e botão
    "Esgotado", sem compra; tem prioridade sobre o selo de oferta.

  Sem foto mostra "Sem foto"; nome longo fica em 2 linhas com o nome
  completo no título. Ações de 44 px nos 5 temas, inclusive o escuro. A
  quantidade no carrinho ganhou rótulo para leitor de tela.

  Testes: `tests/unit/storefront-card.test.tsx` (10) e
  `tests/e2e/storefront-product-cards.spec.ts` (desktop, Pixel 7 e 360
  px; estados e layout a 360 e 390 px; item, variante e quantidade no
  carrinho e no banco). O isolamento do E2E também zera, por cenário, a
  janela do limitador de frete: a buyer-resilience terminava em 429 de
  `/api/shipping/quote` quando os três perfis somavam mais de 10 cotações
  por minuto. O limitador continua ativo e coberto em
  `tests/unit/shipping-quote-route.test.ts`.

- Cards e indicadores do MASTER (JON-222, etapa 8, branch
  `claude/jon-222-master-cards`). Sem migration.

  Achado: nada grava `trial_records.status = 'expired'`. O trial vencido
  continuava 'active' com o prazo passado, então "Trials ativos" contava
  trials vencidos e o filtro "Expirados" vinha vazio. O acesso da loja já
  tratava certo (`status = 'active' and ends_at > now()`). Indicadores,
  filtros e linhas agora usam essa mesma situação efetiva
  (`features/master/trial-status.ts`).

  - Cada indicador do dashboard abre a lista já filtrada.
  - "Trials expirados" e "Lojas pendentes" são novos e ganham destaque
    quando há algum.
  - Na linha da loja, "Abrir loja" é a ação em destaque (o detalhe, com
    volta à mesma lista, busca, filtro e foco).
  - "Ver vitrine" e Ativar/Suspender/Reativar ficam no menu secundário
    (React Aria), por teclado e toque. A confirmação, ao fechar, devolve o
    foco ao botão do menu.
  - SUPPORT_AGENT não vê a ação de status.
  - A gaveta do celular continua igual; a barra lateral recolhível no
    desktop segue como pendência à parte.

  Testes: `tests/unit/master-trial-status.test.ts`,
  `tests/unit/master-tenants-data.test.ts` (situação efetiva e filtros) e
  `tests/e2e/master-cards.spec.ts` (desktop, Pixel 7 e 360 px). A
  `master-motion.spec.ts` passa a mudar o status pelo menu.

- Feedback das ações (JON-222, etapa 9, branch
  `claude/jon-222-action-feedback`, sobre a etapa 8). Sem migration.

  Achados corrigidos:
  1. Falha de conexão ao adicionar ao carrinho, mudar a quantidade ou
     remover derrubava a página inteira na tela "Ops! Tivemos um
     problema.". Agora um limite de erro local (`ActionErrorBoundary`)
     remonta só o formulário e mostra a mensagem com nova tentativa. A
     Action continua passada direto ao formulário, então o envio sem
     JavaScript segue funcionando (buyer-resilience 27/27).
     - Adicionar soma unidades: a mensagem manda conferir o carrinho
       antes de tocar de novo, porque a resposta pode ter se perdido
       depois de gravar.
     - Quantidade e remoção enviam o valor final, então repetir é
       seguro.
  2. Na página do produto, um segundo toque antes de o botão desabilitar
     enfileirava outro envio e somava a quantidade de novo. Agora há uma
     trava até a resposta, como já existia no card da vitrine.
  3. O texto sobre a cor principal da loja era branco fixo: num amarelo
     ou verde-claro escolhido pelo lojista ficava ilegível. Agora
     `--store-on-primary` é branco ou quase preto, o que contrastar mais
     (≥ 4,5:1 nas cores testadas), nos botões, selos e chamadas dos
     modelos.

  Já cobertos pelas etapas 7 e 8 e conferidos de novo:
  - processando com o botão desabilitado e sucesso só depois da
    resposta;
  - confirmação do MASTER com "Aguarde…", erro com "Você pode tentar de
    novo." e foco de volta ao botão do menu;
  - toque sem hover; movimento reduzido sem deslocamento.

  Testes:
  - `tests/e2e/action-feedback.spec.ts`: resposta segurada; conexão
    cortada; nova tentativa; um envio só; contraste nos modelos claro
    (commerce, minimal) e escuro (fashion) com a cor padrão e com
    amarelo; MASTER com movimento reduzido.
  - Unit `tests/unit/action-feedback.test.ts`.
  - Roda em desktop, Pixel 7 e 360 px emulados.
  - O teste em aparelho físico continua pendente e depende de
    autorização.

## TikTok Shop (JON-176) — 22/12 (branch `claude/tiktokshop-channel`, sem PR nem merge)

- Criada a partir de `claude/mercadolivre-webhook`. Migration
  `20261222210000_tiktokshop_channel.sql` (134ª): regras de estoque do TikTok
  Shop (baixa a partir de ON_HOLD; pedido de cancelamento vai para revisão),
  `shop_cipher` e cursor do catálogo na conexão.
- Conexão (só loja LOCAL do Brasil), pedidos, webhook assinado, catálogo e
  estoque local, somente leitura. Testes: 30 unitários (incluindo o vetor de
  assinatura oficial) e 10 no Postgres real; suítes completas verdes
  (1655 unitários, 810 de integração).
- **Não validado com Development Shop nem loja real.** Dependem do dono: app
  de parceiro aprovado, credenciais no cofre, Development Shop BR e cadastro
  das URLs de retorno e de webhook no Partner Center.

## Mercado Livre: notificações de pedidos — 22/12 (branch `claude/mercadolivre-webhook`, sem PR nem merge)

- Criada a partir de `claude/sales-dashboard`. Sem migration nova (usa
  `sales_channel_push_events`). Rota `/api/webhooks/mercadolivre`
  (orders_v2) com 200 imediato e releitura do pedido depois da resposta;
  cron recupera `missed_feeds`. Venda do Mercado Livre passa a chegar ao
  painel em segundos, não em até 30 min.
- Validado com o exemplo oficial da documentação e mocks (unitários).
  **Não validado com conta real.**
- Ação manual do dono: cadastrar a URL de notificação e o tópico orders_v2
  no DevCenter do aplicativo depois do deploy.

## Painel: vendas de todos os canais em tempo real — 22/12 (branch `claude/sales-dashboard`, sem PR nem merge)

- Criada a partir de `claude/shopee-channel` (PR #30). Nova migration
  `20261222200000_sales_summary` (133ª; 134ª se o PR #27 entrar antes):
  função `sales_summary(tenant, período)` (reports.view), tabela
  `live_signals` (só loja, tópico e instante; sem valores nem dados de
  cliente), triggers em `sales_channel_orders`, `orders`, `pos_sales` e
  `product_inventory`, função `prune_live_signals` (service_role) e índice
  em `sales_channel_orders`. Publica `live_signals` no `supabase_realtime`.
  Aguarda GO específico.
- Card "Vendas — todos os canais" no topo do painel: total pago de loja
  online, PDV, Mercado Livre, Shopee e TikTok Shop (hoje, 7 dias, mês, fuso
  de São Paulo). Cancelado sai; revisão e moeda estrangeira à parte.
- Tempo real: o painel, a lista de produtos e a de pedidos dos canais
  assinam `live_signals` (Realtime, com RLS e token do usuário) e
  recarregam em menos de 1 s depois da gravação. Reserva de 30 s se o
  Realtime cair. O sinal é só inserção, para não criar trava única por loja
  no checkout concorrente; o cron de 15 min apaga sinais com mais de 15 min.
- Limite: o "instante" depende de a venda chegar na VEXO. Shopee chega por
  notificação; Mercado Livre pelo webhook da branch
  `claude/mercadolivre-webhook` (sem ela, pelo cron de 30 min).
- Validado: integração 800/800 (Postgres real), unitários 1607/1607, tsc,
  eslint, navegador (Realtime ligado no Supabase local; venda aparece em
  menos de 10 s sem recarregar; cancelada sai; com WebSocket derrubado,
  aparece em 30 s) em desktop, celular e 360 px.
- Em produção, conferir antes do GO: Realtime habilitado no projeto e a
  tabela na publicação (a migration faz isso se a publicação existir).

## Shopee — 22/12 (branch `claude/shopee-channel`, sem PR nem merge)

- Criada a partir de `claude/marketplace-stock-links` (PR #29). Nova
  migration `20261222190000_shopee_channel` (132ª; 133ª se o PR #27 entrar
  antes). Ela redefine `private.sales_channel_process_order_stock` e
  `sales_channel_resolve_stock_review` com regras por canal (Mercado Livre
  sem mudança de comportamento), adiciona colunas de catálogo em
  `sales_channel_connections`, as tabelas `sales_channel_push_events` e
  `sales_channel_listings` e cinco funções. Aguarda GO específico.
- Conexão OAuth, pedidos, notificações assinadas, recuperação de
  notificações perdidas, catálogo por variação e vínculo antes da venda.
  Somente leitura na Shopee.
- Validado com mocks dos contratos oficiais, Postgres real e navegador
  contra Supabase local descartável. **Não validado com o sandbox nem com
  loja real**: depende do app ISV aprovado e das credenciais. Detalhes em
  [runbooks/sales-channels.md](runbooks/sales-channels.md#shopee-conexão-pedidos-notificações-e-catálogo).

## Estoque local pelos pedidos do Mercado Livre — 22/12 (branch `claude/marketplace-stock-links`, sem merge)

- Criada a partir de `claude/pdv-balcao` (`55e8e28`). Nova migration
  `20261222180000_sales_channel_stock` (131ª; 132ª se o PR #27 entrar
  antes). Ela adiciona colunas a `sales_channel_orders`, cinco tabelas novas
  (ativações, vínculos, linhas, movimentos e eventos), redefine
  `sales_channel_upsert_order` e adiciona um trigger em
  `sales_channel_connections`. Aguarda GO específico.
- Desligada por padrão; o lojista ativa por conexão. Baixa uma vez por linha
  de pedido pago e vinculado, estorna uma vez no cancelamento integral antes
  do envio, e manda para revisão tudo o que for duvidoso.
- Validado com Postgres real (cenário das 10 camisetas, concorrência,
  pausa/reativação, desconexão, identidade de linhas, permissões) e no
  navegador contra Supabase local descartável. **Não validado com conta do
  Mercado Livre**: o contrato de `/shipments/{id}` e os campos
  `date_closed`/`shipping.id` dependem da homologação. Detalhes em
  [runbooks/sales-channels.md](runbooks/sales-channels.md#estoque-local-pelos-pedidos-do-mercado-livre).

## PDV de balcão — 22/12 (branch `claude/pdv-balcao`, sem merge)

- Criada a partir de `claude/sales-channels`, cujos commits preserva. Nova
  migration `20261222150000_pdv_balcao` (130ª): permissão `pos.operate`,
  código de barras opcional em produtos/variantes, caixa, vendas, itens,
  pagamento e movimentos de caixa. É aditiva: não altera `orders`, o
  checkout online nem as funções existentes. Aguarda GO específico; a
  réplica de homologação passa a esperar 130 migrations. Se o PR #27
  (`20261214120000`) entrar antes, a contagem vira 131 na PR que mesclar por
  último.
- Validado com Postgres real (abertura, troco, esperado na gaveta,
  idempotência, última unidade concorrente, isolamento entre lojas, caixa
  fechado) e no navegador contra Supabase local descartável. **Não validado
  em produção nem com dados reais.** Sangria/suprimento, estorno de venda,
  pagamento dividido e documento fiscal não fazem parte desta entrega.
  Detalhes em [runbooks/pdv-balcao.md](runbooks/pdv-balcao.md).

## Canais de venda — 22/12 (branch `claude/sales-channels`, sem merge)

- Nova migration `20261222120000_sales_channels` (129ª). Ela cria tabelas e
  funções novas, sem alterar as existentes, e aguarda GO específico como as
  demais. (Com o PDV de balcão, a réplica passa a esperar 130.) Se o
  PR #27 (`20261214120000`) entrar antes, a contagem e a última versão
  devem ser ajustadas na PR que mesclar por último.
- Mercado Livre implementado e testado com mocks e Postgres real.
  **Não validado com conta real**: faltam o app aprovado e as credenciais
  de homologação. Shopee e TikTok Shop estão só preparados. Detalhes,
  dependências e URLs de callback em
  [runbooks/sales-channels.md](runbooks/sales-channels.md).

## Release candidato pronto para decisão — 08/11

**Nada foi publicado.** O código abaixo está pronto para o GO; todas as
ações em produção estão em [controlled-release.md](runbooks/controlled-release.md),
marcadas 🔒 e aguardando aprovação específica.

| Item | Estado |
| --- | --- |
| Código candidato | `c23c660f503ac6970e983fbee5c7915e2bfa13aa` na branch `codex/vexo-launch-blockers` (PR #3); PR #4 incorporada por fast-forward, sem conflito; `main` inalterada em `da1ab1d` |
| CI do candidato | [42489555296](https://github.com/jonathagandrade-157/Vexo/actions/runs/42489555296): 1.402 unitários, 748 PostgreSQL, 17 HTTP reais, **108/108 navegador**, audit 0, smoke público, recovery-lab — todos verdes |
| Homologação de rollout | [42489555372](https://github.com/jonathagandrade-157/Vexo/actions/runs/42489555372): réplica no estado exato da produção (123 migrations) com loja, pedido e carrinho sintéticos → 8 defeitos de produção reproduzidos → 5 migrations aplicadas na ordem → 23 verificações aprovadas (carrinho lê produtos; chave pública negada na RPC do pedido, em PIX/titular/endereço/dono, no hash de domínio, em pedidos/itens/clientes/carrinhos/pagamentos, e sem escrita de estoque; vitrine lê; equipe com privilégio mínimo; dados sintéticos idênticos) → HTTP 17/17 e **navegador 108/108** sobre a réplica migrada |
| Migrations | 5, na ordem: `20261027150000`, `20261107120000`, `20261107121000`, `20261107122000`, `20261107123000` — só privilégios; compensação de cada uma no runbook |
| Correções desde a auditoria | retorno do Mercado Pago com `?` duplo; Preview apontado para o banco de produção recusa segredos de servidor; diálogo de banners volta a ser modal após reordenação (falha mobile recorrente); anon sem SELECT ocioso em 5 relações |

### Homologação hospedada: dependência

A homologação acima é **efêmera** (GitHub Actions, Supabase local real).
A hospedada (projeto Supabase + Preview dedicado) não foi criada: a criação
do projeto foi negada pela política de permissões desta sessão. O plano
gratuito da organização "Vexo" tem 2 projetos ativos (produção e
`onlycard-homologacao`, de outro produto). Opções e checklist de isolamento
em [homologation-configuration.md](runbooks/homologation-configuration.md).

### Roteiro, interrupção e recuperação

- Roteiro exato, smoke, critérios de interrupção e rollback (inclusive o
  que o código antigo perde após as migrations 2 e 3):
  [controlled-release.md](runbooks/controlled-release.md).
- Backup: nenhuma migration sem export cifrado **da própria janela** com
  readback; critérios numéricos de aceite com o inventário de 08/11 em
  [backup-recovery.md](runbooks/backup-recovery.md#critérios-verificáveis-de-aceite).
  O laboratório do CI **não** prova recuperação de produção; o piloto B2
  segue aguardando custodiante, conta/bucket, executor, teto de custo e
  aprovação ([backup-pilot-b2.md](runbooks/backup-pilot-b2.md)).
- Chaves: troca para as modernas no release e revogação das legadas com
  probe after-revoke em [supabase-key-rotation.md](runbooks/supabase-key-rotation.md);
  pré-requisito: separar Preview (Passo A de
  [credentials-and-payments.md](runbooks/credentials-and-payments.md)).
- Hotfix × vendas × billing: matriz em credentials-and-payments.md.
  O hotfix não depende de Mercado Pago (checkout WhatsApp).

### Decisões pendentes do proprietário

1. **CAPTCHA**: adotado o Turnstile em login, cadastro, recuperação e
   reenvio, verificado pelo Supabase Auth (cobre a API direta). Ativação em
   [auth-captcha.md](runbooks/auth-captcha.md); depende do widget na
   Cloudflare, da site key na Vercel e da chave secreta no Supabase. O
   checkout segue sem CAPTCHA (decisão separada).
2. **Expiração das reservas de estoque de pedidos WhatsApp não pagos**:
   prazo e quem cancela (hoje só o lojista devolve o estoque).
3. GO do release (backup da janela, 5 migrations, chaves modernas, merge).
4. Separação do Preview (Passo A) e projeto de homologação hospedada.
5. Credenciais Mercado Pago (sandbox, depois produção) — hoje vazias.
6. Piloto B2: custodiante/cofre, conta, executor, custo e aprovação.

## Auditoria de segurança e concorrência — 07–08/11

Relatório completo com os 20 controles (resultado, ambiente, SHA,
evidência, limitação, correção pendente):
[2026-11-07-security-concurrency-audit.md](reports/2026-11-07-security-concurrency-audit.md).
Entrega na PR #4 (rascunho), empilhada sobre a PR #3.

- **Confirmação de pedido pela URL — corrigido em código, aberto em
  produção.** Página e links legítimos agora exigem prova HMAC (tenant,
  pedido, expiração); prova ausente, adulterada, de outra loja ou de outro
  pedido não lê o banco. A regressão de isolamento que estava vermelha
  passou nas três larguras (CI 42402645086); RPC negada a anon/authenticated
  no PostgREST real. Produção segue expondo a RPC a `anon` até deploy +
  migration `20261107120000`.
- **Dados públicos excessivos — corrigido em código, aberto em produção.**
  Pela chave pública, `anon` lê PIX, titular, endereço e `created_by` de toda
  loja não suspensa (contagem somente leitura: 5 lojas, 1 com PIX, 1 com
  endereço). Migration `20261107121000` restringe colunas e remove DML anônimo.
- **Convite e gestão de equipe — causas confirmadas e corrigidas em código.** service_role de produção não tem
  SELECT em `roles` nem INSERT em `tenant_members`; o laboratório Postgres
  concede tudo e não detectava. Migration `20261107122000` concede o mínimo.
  Em produção `authenticated` também não tem UPDATE/DELETE em `tenant_members`
  (troca de função e remoção quebradas): migration `20261107123000`. O cliente
  PKCE também recusava o link implícito do convite (corrigido na página de senha).
  Jornada completa aprovada nas três larguras com Supabase local real.
- **Rate limit de Auth** (login, cadastro, reenvio, recuperação) adicionado,
  com política de falha explícita. **Sem proteção anti-robô**: decisão pendente.
- **Concorrência**: sete cenários com conexões independentes (última unidade,
  variantes, duplo envio, reenvio após timeout, cancelamento simultâneo e
  repetido, devolução única) aprovados no laboratório.
- **Produção conferida somente leitura**: HSTS preload e cabeçalhos ativos,
  CSP só report-only; URLs alternativas exigem SSO Vercel; nenhum `.map`
  servido; `anon` legada ativa e nomes legados na Vercel (Production e Preview);
  senhas vazadas desligadas no Supabase Auth.

HEAD `7cb977b`: [CI 42438272483](https://github.com/jonathagandrade-157/Vexo/actions/runs/42438272483)
totalmente verde (1.398 unitários, 748 PostgreSQL, 17 HTTP, 108/108 navegador,
audit zero, recovery-lab). Isso valida o laboratório, não a produção.
Quatro migrations novas aguardam o mesmo GO específico de release já exigido
para a migration da PR #3. "Não verificado" continua não aprovado;
homologação não existe.

## Revisão de 07/11 — execução atual

- Main remoto conferido em `da1ab1d4bcab1be78c332bd50b4305b9e3c887d5`;
  [PR #3](https://github.com/jonathagandrade-157/Vexo/pull/3) aberta e sem merge.
  Candidato funcional atual: `f53da035556f6197a50de785667bb564c34d4f49`.
  [CI 42387709919](https://github.com/jonathagandrade-157/Vexo/actions/runs/42387709919):
  ci (1.363 unitários, 738 PostgreSQL, audit zero, lint/typecheck/build e rollout),
  smoke público, recovery-lab e 16 HTTP aprovados. Navegador: **99/108 aprovados,
  nove falhas**, sem retries. Carrinho com JavaScript passou para visitante e
  lojista nas três larguras, com POST/quantidade=2 no banco e total persistente.
  O ajuste posterior de resposta ao formulário sem JavaScript, incluído neste
  documento/commit, ainda aguarda CI; não declarar o conjunto inteiro aprovado.
- Relato prioritário do proprietário: adicionar produto e encontrar carrinho vazio.
  A correção candidata já troca o cliente administrativo SSR por cliente sem
  sessão, trata erro de consulta explicitamente e inclui o SELECT mínimo de
  products para service_role. Está **na PR, não publicada em produção**.
  O último inventário do banco publicado (05/11, histórico abaixo) ainda
  não tinha esse grant; esta rodada não modifica esse banco.
- Novos commits cloud: `ffe97de` (Storage real no laboratório e regressões),
  `0493243` (controles do carrinho por formulário, tratamento de erro,
  pipeline de mídia isolado), `3e19f11` (IDs únicos nos banners e jornadas
  de equipe/pedidos) e `f53da03` (sincronização de navegação nos testes,
  controles de logo restritos à permissão e dimensões fixas dos botões).
- Documentação Next instalada foi lida nos logs do executor antes das mudanças
  de configuração. A permissão de imagens de loopback exige simultaneamente CI,
  marcador de laboratório e URL Supabase exatamente local. Quatro regressões
  verificam que produção/host remoto/marcador ausente não habilitam isso.

### Evidência executada e limites

| Jornada | Evidência confirmada nesta rodada | Limite atual |
| --- | --- | --- |
| Carrinho e catálogo existentes | As jornadas anteriores continuam exercitadas no browser contra banco descartável, incluindo recarga, variantes e tentativa de cookie entre lojas | Inclusão, ícone, quantidade e recarga aprovados em seis cenários de f53da03; sem publicação em produção |
| Galeria de produto | PNG/JPEG/WebP, persistência, ordem, principal, rejeição acima de 5 MB e remoção passaram nas três larguras em 0493243 e 3e19f11 | Falha/retry de transporte, limite de oito e ataque de escrita entre lojas ainda não completos |
| Logo | Troca nos três formatos, reload, remoção e campo nulo no banco passaram nas três larguras | Arquivos válidos entre 1 e 5 MB ainda precisam teste; não declarar todo limite homologado |
| Aparência | Cor/modelo persistidos, loja pública conferida e valores originais restaurados nas três larguras | Todos os modelos não foram auditados individualmente |
| Banners | Criação consecutiva, edição e ordenação chegaram ao banco; falha de fechamento e IDs repetidos foram reproduzidos e corrigidos | CRUD completo, ordem, status, remoção de registros e arquivos aprovados em f53da03 nas três larguras |
| Equipe | OWNER/ADMIN e negativas de escrita de outras funções exercitados; controle de logo indevido reproduzido para OPERATOR/SUPPORT e corrigido; matriz dos cinco papéis aprovada nas três larguras em f53da03 | Convite/aceite integral ainda falhou; diagnóstico novo não envia mensagens externas |
| Pedidos | Filtros, confirmação manual sintética, rejeição de salto de status, evolução até DELIVERED, histórico e estoque passaram em 3e19f11 nas três larguras | Cancelamento devolveu estoque uma vez, inclusive com replay, nas três larguras em f53da03; esta revisão reforça as assertivas antes/depois |
| Comprador | Mudança de preço/indisponibilidade e duplo envio/replay sem duplicar pedido/baixa passaram nas três larguras | Última unidade passou nas três larguras com dois checkouts bloqueados na entrada da RPC e liberados juntos; isolamento da confirmação continua falhando |
| E-mail/Auth | Confirmação, expiração/reuso, reenvio, recuperação e retomada seguem no laboratório Mailpit | Não comprova SMTP/entregabilidade hospedada |
| Recuperação | Recovery-lab sintético aprovado novamente | Nenhuma exportação/restore de dados reais nem B2 homologado |

- [CI 42385977507](https://github.com/jonathagandrade-157/Vexo/actions/runs/42385977507),
  SHA `3e19f11`: **75/108 E2E aprovados e 33 falhas**, sem retries.
  Esse total não representa 33 defeitos de produto: inclui seletor encontrando
  option oculta, pressuposto incorreto sobre botão desabilitado do MANAGER,
  regra antiga de cancelamento e recarga antes da navegação do Link terminar.
  As falhas continuam registradas; os testes foram ajustados ao contrato real
  sem filtrar console ou enfraquecer as verificações de persistência.
- A captura/DOM da falha do carrinho mostrou a **página do produto**, não a
  página do carrinho: o teste clicava no Link e recarregava antes de aguardar
  a mudança de URL. O teste atual exige URL e título do carrinho, envio da
  alteração, quantidade no banco e total após recarga.
- O ci desse SHA teve 737/738 integrações aprovadas: a falha foi colisão
  aleatória na geração do número de pedido da fixture de pagamentos.
  A fixture agora usa UUID; a integração do SHA f53da03 passou inteira.
- [CI 42384579072](https://github.com/jonathagandrade-157/Vexo/actions/runs/42384579072),
  SHA `0493243`: 66/81 E2E; ci, smoke e recovery-lab aprovados. Mantido
  como evidência intermediária, não como validação final.
- [Artefato sintético de 3e19f11](https://github.com/jonathagandrade-157/Vexo/actions/runs/42385977507/artifacts/13579848567),
  confirmado pelo SHA do run e disponível até 14/11. Evidências PNG sintéticas estão nos artefatos desses runs. Foram revisadas
  visualmente capturas 360 px de confirmação de variante, aparência pública e
  logo. A captura de viewport da galeria não enquadrava as imagens; o teste atual
  passa a rolar até o título da mídia antes de capturar. [Artefato de f53da03](https://github.com/jonathagandrade-157/Vexo/actions/runs/42387709919/artifacts/13580791741),
  SHA conferido e disponível até 14/11. Carrinho visitante/autenticado 360 px
  revisado visualmente: quantidade, total e controles legíveis, sem sobreposição.
  Emulação não é aparelho físico.

### Pendências novas reproduzidas

- **P1 — confirmação sem prova adicional de posse:** no laboratório, outro
  contexto sem cookies abre a confirmação ao conhecer a URL do pedido e vê
  nome/endereço e itens. O UUID é não sequencial, mas atua sozinho como
  credencial. A função pública get_order_confirmation(uuid,uuid) mantém esse
  contrato. A regressão de isolamento permanece vermelha. Preparar mudança
  de privilégios na PR depende da resposta já solicitada sobre a exceção à
  proibição de novas migrations; nenhuma foi criada/aplicada. A correção precisa
  cobrir página, RPC e links legítimos, sem bloquear o próprio comprador após
  abrir um novo carrinho. Proposta técnica: prova assinada com tenant/pedido/
  expiração nos redirects e e-mails, verificação no servidor e leitura da RPC
  administrativa; testar também troca de loja, adulteração, expiração, acesso
  direto à RPC e recibo antigo após criar novo carrinho.
- **P2 — logo exibindo mutadores a funções sem settings.update:** reproduzido
  no browser; servidor já recusava a operação. O controle agora acompanha canEdit;
  matriz de permissões aprovada em f53da03.
- **P2 — banners:** criar um segundo banner deixava diálogo aberto porque
  o efeito observava apenas status=success; vários diálogos também repetiam IDs.
  Corrigidos observando o novo resultado da ação e usando useId.
- **P1/P2 — convite integral local bloqueado:** falhou nas três larguras.
  O catálogo real do laboratório confirmou ausência de INSERT de service_role
  em tenant_members. A inspeção de migrations também mostra SELECT de roles
  somente para authenticated, enquanto a ação de convite consulta esse catálogo
  com service_role; falta confirmar a mensagem de erro delimitada ao main.
  Não habilitar INSERT de authenticated: a ausência de policy é intencional.
  A correção completa precisa de privilégios mínimos via migration revisada,
  incluindo conferir UPDATE/DELETE de authenticated sob as RLS já existentes.
  Nenhuma alteração desses privilégios foi criada/aplicada nesta rodada.
- **P2 — resposta nativa do carrinho:** os três testes sem JavaScript falharam.
  O banco confirmou quantidade=2, mas o documento não concluiu navegação.
  As ações de formulário agora redirecionam para o carrinho canônico após
  sucesso, com replace para não empilhar alterações de quantidade no histórico.
  Esse ajuste ainda precisa passar no CI. Erros da ação continuam exibidos no
  fluxo com JavaScript; não declarar validados todos os erros sem JavaScript.
- **JON-222 — adicionar sem JavaScript e resposta perdida no checkout:**
  o POST nativo de "Adicionar ao carrinho" gravava o item, mas a resposta
  (página do produto renderizada de novo) nunca chegava ao navegador; o mesmo
  vale para qualquer ação de formulário da vitrine que devolva só estado,
  inclusive erros sem JavaScript. O envio nativo agora termina em 303 para o
  carrinho. No checkout, uma resposta perdida depois de o servidor gravar o
  pedido levava à tela genérica de erro; agora o formulário fica na tela com
  aviso em linha, sem o reset automático do React 19 (que também apagava nome,
  e-mail e telefone em qualquer erro do servidor), e o reenvio abre o mesmo
  pedido com uma única baixa. Testes em `buyer-resilience.spec.ts` e
  `tests/unit/checkout-resend-resilience.test.ts`. A causa do travamento da
  renderização após a ação continua sem diagnóstico; os erros sem JavaScript
  seguem não validados.
- A concorrência da última unidade está comprovada no laboratório em f53da03:
  dois carrinhos reais bloqueados na entrada da RPC, liberação conjunta,
  apenas um pedido, estoque zero e negativa para o segundo comprador.
  Nenhum teste foi retirado nem a exigência de unicidade foi reduzida.

### Prontidão e decisões humanas

Demonstração com dados sintéticos é possível em ambiente isolado.
**Beta com dados reais e operação comercial continuam NO-GO.** A PR não pode
ser tratada como release verde enquanto as regressões atuais e os gates abaixo
estiverem abertos.

Continuam pendentes os aceites específicos já registrados: piloto B2 real
(destino efetivo, custodiante/cofre, custo, retenção/restore e aprovação);
cutover/revogação comprovada de credenciais; publicação/migration/smoke após
pré-requisitos; sandbox financeiro isolado de MP/Asaas; SMTP hospedado e
canais/responsáveis reais de suporte/alertas. B2 escolhido não autoriza exportar
dados reais. Nenhum segredo deve ser enviado pelo chat.

## Inventário histórico verificado em 05/11

Os números, credenciais por nome, estado Supabase e deployments abaixo foram
conferidos em 05/11; não equivalem a uma nova inspeção de produção em 07/11.

- Código candidato: `c9e525621ecb514df97b9736949c418e0a586e28`,
  [PR #3](https://github.com/jonathagandrade-157/Vexo/pull/3) aberta, branch
  `codex/vexo-launch-blockers`. Main remoto permanece
  `da1ab1d4bcab1be78c332bd50b4305b9e3c887d5`; sem merge nesta etapa.
- Correções novas: cadastro espera confirmação antes de criar loja/trial;
  callback PKCE/OTP, reenvio, expiração, recuperação e retomada autenticada
  em outro navegador; cookie cifrado sem senha/CPF em claro; metadados Auth
  editáveis não autorizam o trial. Retry após falha de trial reutiliza a loja
  incompleta do OWNER em vez de duplicá-la. Mesmo sem cookie, novo login
  identifica a loja sem assinatura e oferece retomada pelo banco. Commits
  `47dfd67`, `27fc263` e `c9e5256`. Duas regressões do destino de login falharam
  antes desta última correção; 29 testes Auth focados e typecheck/lint passaram.
- Validação da última correção:
  [42113857556](https://github.com/jonathagandrade-157/Vexo/actions/runs/42113857556),
  **quatro jobs aprovados**: 1.359 unitários, 738 integrações PostgreSQL,
  16 HTTP e **51/51 E2E**, sem retries, desktop/Pixel 7/360 px;
  audit zero, lint/typecheck/build, rollout e recuperação aprovados.
  O E2E de retomada perde todos os cookies após criar a loja sem trial, faz
  novo login e exige o mesmo tenant após concluir o cadastro: passou nas
  três larguras. Não extrapolar esse resultado para produção.
  [Capturas dessa revisão](https://github.com/jonathagandrade-157/Vexo/actions/runs/42113857556/artifacts/13454064918),
  disponíveis até 12/11.
- Validação anterior do novo Auth (`27fc263`):
  [42111772873](https://github.com/jonathagandrade-157/Vexo/actions/runs/42111772873).
  **Quatro jobs aprovados:** 1.357 unitários, 738 integrações PostgreSQL,
  16 testes HTTP e **51/51 jornadas de navegador**, sem retries, em desktop,
  Pixel 7 emulado e 360 px. Audit sem vulnerabilidades conhecidas,
  lint/typecheck/build, rollout e recovery-lab aprovados.
  Local: 21 regressões Auth e typecheck/lint passaram. Os resultados são
  vinculados a esse SHA, sem extrapolar para o banco/deployment de produção.
- [Evidências sintéticas anteriores de 27fc263](https://github.com/jonathagandrade-157/Vexo/actions/runs/42111772873/artifacts/13454982362),
  15 capturas disponíveis até 12/11. Cópia local ignorada pelo Git em
  `test-results/ci-27fc263`; revisadas visualmente loja recém-publicada no
  Pixel 7, variantes no mobile 360 e carrinho desktop. As jornadas Auth são
  comprovadas pelos testes/estado no banco; não houve entrega de e-mail real.
- A rodada anterior do novo Auth, commit `47dfd67`,
  [42109530181](https://github.com/jonathagandrade-157/Vexo/actions/runs/42109530181),
  passou em 48/51 E2E; três pararam por seletor de alerta que também encontrava
  o anunciador de rotas do Next. Seletor delimitado ao main; todos os 51
  passaram em 27fc263. Nenhum erro da aplicação foi filtrado para obter verde.
- Preview automático do código, READY:
  [c9e5256](https://vexoecommerce-czleb399t-vexo5.vercel.app).
  Deployment `dpl_8ubGHGyCpjaRXWRntJxVJmc93SyU`, SHA correlacionado pela
  listagem Vercel; inspeção individual confirmou ID/estado/target Preview.
  Esse Preview compartilha credenciais de produção e não é sandbox para
  mutações ou finanças. Build pronto não equivale a smoke autenticado aprovado.
- Produção conferida via Vercel: `dpl_AJnRSLMhKw959n5DtwtemJ52ZkJ1`, READY,
  [vexoecommerce-29yh2fret](https://vexoecommerce-29yh2fret-vexo5.vercel.app).
  A PR #3 continua sem publicação em produção; nenhuma migration aplicada.
- Banco somente leitura: PostgreSQL 17.6, última migration
  `20261026210716`, grant SELECT de service_role em products ainda ausente;
  9 arquivos Storage/1.471.843 bytes, Vault 0 e labels TCE 0. PITR desabilitado,
  lista de backups não informada e metadados físicos vazios. WAL habilitado
  não comprova cópia recuperável.
- Auth de produção consultado sem ler usuários: cadastro/e-mail habilitados,
  confirmação de e-mail **desativada**. SMTP/entregabilidade hospedada não
  demonstrados. [Configuração de release](runbooks/auth-email-release.md).
- Metadados de API keys: publishable/secret modernas já existem no projeto;
  nomes modernos ainda ausentes no Vercel Production/Preview. Valores não
  são publicados nem incluídos em commits. Zero Edge Functions no inventário
  do projeto alvo; consumidores externos ainda não confirmados. Nenhuma
  troca/revogação executada.
- B2 escolhido pelo proprietário; ficha concreta preparada em
  [piloto B2](runbooks/backup-pilot-b2.md). Faltam custodiante/cofre, destino
  efetivo, restaurador/orçamento e aprovação específica. Nenhuma exportação
  real nem contratação. Nenhum destino de backup apareceu no inventário
  acessível do executor/Vercel; isso não inventaria contas externas do titular.
- Inventário de nomes Vercel reconferido: credenciais Supabase legadas e MP
  compartilhadas Production/Preview; sem modo MP de teste e sem Asaas.
  Resend/Sentry/CRON_SECRET presentes só em Production; presença não prova
  operação. Homologação externa aguarda ambiente e contas isolados no cofre.
- Perguntas já enviadas e ainda pendentes: custodiante/cofre da chave privada
  e canal/responsável reais de suporte e alertas. Não pedir segredos por chat.

## Evidência histórica — não substitui validação da revisão acima

- **Conjunto funcional aprovado em 05/11:** commit f96086e,
  [CI 42055415140](https://github.com/jonathagandrade-157/Vexo/actions/runs/42055415140),
  quatro jobs verdes: 1.347 unitários, 738 integrações PostgreSQL, 16 HTTP,
  45/45 jornadas de navegador, laboratório de recuperação, audit zero,
  lint/typecheck/build e validação do rollout do carrinho. Categorias,
  produto/estoque, variantes e OPERATOR passaram nas três larguras.
  [Capturas sintéticas](https://github.com/jonathagandrade-157/Vexo/actions/runs/42055415140/artifacts/13429182357)
  disponíveis até 12/11; os resultados de produção continuam pendentes.
- [Rodada 42054094962](https://github.com/jonathagandrade-157/Vexo/actions/runs/42054094962),
  commit 5251f51: 42/45 E2E aprovados; cadastro/persistência de variantes e
  preservação de estoque passaram nas três larguras. Os três testes de
  categoria pararam por dois gatilhos de criação com o mesmo aria-label;
  o botão de criação volta a herdar o texto visível, preservando o nome
  específico na edição. Labels/edição passaram na rodada 42055415140.
- Auditoria de 05/11 encontrou avisos novos em glob e minimatch (13 pacotes
  diretos/transitivos marcados, duas causas). Overrides limitam glob a
  14.0.2 e minimatch vulnerável >=7 a 11.0.1, mantendo minimatch 3 e as
  versões de Next/ESLint/Sentry. Audit local voltou a zero; lint/typecheck
  passaram. Compatibilidade de build/integração confirmada no CI 42055415140.
  Referências: [glob](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) e
  [minimatch](https://github.com/advisories/GHSA-g3hv-75wg-m249).
- Inventários somente leitura de 05/11: Preview continua com credenciais
  legadas compartilhadas com produção e sem modo MP de teste; Supabase
  continua com PITR desabilitado, lista lógica não informada e metadados
  físicos vazios. Não existe nova evidência de backup/restore recuperável.
- Retomada em 05/11: PR #3 permanece aberta no HEAD d6c67a1, sem conflito
  com main da1ab1d. [CI 40813679025](https://github.com/jonathagandrade-157/Vexo/actions/runs/40813679025)
  aprovou 1.346 unitários, 738 integrações, 16 HTTP, build/audit/lint/typecheck,
  smoke público e recovery-lab; navegador ficou em 41/45. Três falhas
  demonstraram IDs repetidos nos diálogos de categoria; uma corrida mobile
  mostrou navegação antes da persistência das variantes. Correções usam
  useId e o estado único de salvamento para liberar a navegação somente
  após sucesso. Regressões desktop/mobile passaram na rodada 42055415140.
- Implementados export nativo sem Docker Desktop, criptografia age antes de
  upload, manifesto cifrado, hash/readback, guardas de destino e restore
  sintético vazio. [Procedimento e custo](runbooks/backup-recovery.md).
- [CI 40810300128](https://github.com/jonathagandrade-157/Vexo/actions/runs/40810300128),
  commit 9814a61: quatro jobs verdes; recuperação sintética com pg_dump,
  criptografia real, senha preservada, RLS, histórico e rejeição de corrupção.
  Não comprova recuperação dos serviços Supabase ou armazenamento externo.
- [CI 40807222522](https://github.com/jonathagandrade-157/Vexo/actions/runs/40807222522),
  commit 7ef05de: 36 jornadas de navegador com chaves modernas realmente
  emitidas pela stack Supabase local, sem variáveis legadas no Next.
- Verificador somente leitura de cutover preparado. Exige catálogo moderno
  funcional e carrinho público negado, além de ambas as chaves legadas 401
  após revogação. Em baseline local, negação anônima é 401 (não 403);
  teste foi corrigido sem alterar permissões da aplicação. Nenhuma revogação.
- Inventário Preview Vercel em 29/10: entradas legadas compartilhadas com
  produção e sem MERCADO_PAGO_TEST_MODE. Não é sandbox seguro. A
  [matriz exata de configuração](runbooks/homologation-configuration.md)
  registra nomes, locais, callbacks e evidência externa ainda necessária.
- [Release controlado](runbooks/controlled-release.md) preparado, incluindo
  sequência migration/deploy/revogação, rollback e smoke. Merge-tree sem
  conflito com main da1ab1d; reconferir main e CI do HEAD antes do GO.
- Novas jornadas isoladas de categoria/produto/estoque, variantes e OPERATOR
  passaram no CI 42055415140. A plataforma tem OWNER/ADMIN/MANAGER/OPERATOR/SUPPORT;
  STAFF é tratado pelos papéis de colaborador existentes, sem inventar role.
- Commit 98e971d corrige estoque base e preservação de variantes; 1.346 testes
  unitários locais passaram, além de typecheck e lint dos arquivos alterados.
  CI completo desse conjunto e jornadas novas passou na rodada 42055415140.
- [CI 40812589057](https://github.com/jonathagandrade-157/Vexo/actions/runs/40812589057)
  registrou 39/45 E2E aprovados, inclusive OPERATOR nas três larguras.
  As seis falhas do catálogo pararam no nome acessível do botão Salvar
  (ícone decorativo incluído no nome); o botão foi corrigido. Não contar
  esses cenários como prova do estoque. O laboratório também expôs um path
  incorreto na fixture HTTP de Storage, corrigido conforme o SDK instalado.

Nenhuma exportação real, contratação, alteração de ambiente, OAuth, pagamento,
mensagem, merge ou deploy de produção foi executado nesta sprint. Pushes da
PR geram Previews automaticamente, identificados separadamente. A recusa de acesso do
browser à produção foi respeitada. A aprovação genérica anterior não autoriza
as operações específicas acima.

## Entrega e ambientes

- PR candidata: [#3](https://github.com/jonathagandrade-157/Vexo/pull/3),
  branch `codex/vexo-launch-blockers`, worktree `.worktrees/vexo-security-hardening`.
- Baseline funcional anterior à sprint: `2c33600e32aea4dad28611b6d79906f583a0445c`.
- CI desse baseline: [workflow 40802528351](https://github.com/jonathagandrade-157/Vexo/actions/runs/40802528351), todos os jobs verdes. Não substitui CI do HEAD final.
- Produção: [VEXO](https://vexoecommerce.vercel.app), loja
  [SuperBrands](https://vexoecommerce.vercel.app/loja/superbrands).
- Último deploy de produção verificado anteriormente: PR #2, merge
  `da1ab1d4bcab1be78c332bd50b4305b9e3c887d5`, deployment
  `dpl_AJnRSLMhKw959n5DtwtemJ52ZkJ1`.
- Supabase: projeto `Vexo`, ref `vqbiurnfqkjkrenigxzv`, `us-east-1`.
- A PR #3 não foi mesclada nem publicada em produção. Nenhuma alteração de banco,
  variável, credencial ou infraestrutura de produção foi feita nesta etapa.
- As alterações existentes no checkout principal foram preservadas.

## Correções candidatas e reprodução

Todas as linhas abaixo pertencem à PR #3, ainda sem rollout de produção.

| Defeito | Severidade | Como reproduzir / efeito | Correção e evidência |
| --- | --- | --- | --- |
| Carrinho aparece vazio após inclusão | P1 | Adicionar produto e abrir carrinho; cookie existe, mas a leitura falha. Consulta read-only em produção confirmou SELECT de service_role em products = false | Cliente administrativo usa supabase-js sem sessão SSR; migration mínima concede SELECT em products; join real e jornada de compra passam no Supabase descartável |
| Cron sem pendências inicializa gateway | P1 | Executar reconciliação sem pagamentos vencidos e sem configuração Mercado Pago | Retorno antecipado antes de instanciar gateway, coberto por regressão unitária |
| Ações de configurações exportam objeto | P1 | Submeter logout em configurações no build de produção; Next rejeita export de objeto em arquivo use server | Estado inicial movido para schema.ts; salvamento e logout reais aprovados nas três larguras |
| Hidratação de configurações | P2 | Login e abrir /painel/configuracoes; React #418 nas três larguras | Formulário de logout retirado de dentro do formulário de perfil; não reapareceu após a correção |
| Nome do produto some ou fica cortado no carrinho mobile | P2 | Abrir carrinho em Pixel 7/360 px | Grid responsivo, nome e variante com quebra de palavras; regressão mede largura e persistência |
| Link #promocoes não tem alvo | P2 | Abrir loja sem promoções nos cinco templates | Estado vazio legível com ID real e cinco regressões de renderização |
| Ícone entra no nome acessível do botão | P2 | Login inclui auto_awesome junto do texto do botão | Ícone decorativo aria-hidden; login real aprovado |
| Favicon de fallback ausente | P2 | Navegador solicita /favicon.ico durante cadastro/onboarding e recebe 404 | Arquivo ICO gerado da marca existente, com 16/32/48/256 px; regressão HTTP e assinatura do arquivo aprovadas |
| Carrinho perde contraste com tema claro do app | P2 | Abrir o carrinho com preferência clara; título claro fica sobre o fundo claro herdado do body | Shell da loja pinta o próprio fundo; regressão de contraste real do título e nome nas duas preferências aprovada, com capturas revisadas |
| Estoque simples falha silenciosamente após adoção de variantes | P1 | Salvar estoque usa ON CONFLICT(product_id), mas o índice agora é parcial; falha de escrita não era verificada | Escrita base com update/insert e retry limitado de concorrência; falha parcial explícita preserva ID criado para não duplicar produto; regressão focada reproduziu o falso sucesso antes da correção |
| Edição base pode remover estoques das variantes | P1 | Salvar produto com estoque base vazio excluía todas as linhas product_inventory daquele produto | Leitura, update e delete base filtram variant_id IS NULL; três estoques de variantes preservados nas três larguras no CI 42055415140 |
| Botão Salvar produto inclui nome do ícone | P2 | Leitor de tela/navegador identifica save + Salvar produto | Ícone decorativo aria-hidden, repetindo o contrato acessível do botão de login; jornada E2E usa nome visível exato |
| Labels de categoria apontam para outro diálogo | P2 | Abrir edição após criar categoria; ids name/description repetidos associam label ao campo oculto de outro modal | useId por formulário, nome acessível do diálogo e do gatilho; reprodução falhou nas três larguras antes da correção |
| Cadastro pode navegar antes de persistir variantes | P1 | Galeria vazia termina enquanto configuração ainda está idle; abertura de edição pode encontrar zero variantes | Navegação passa a usar o mesmo computeSaveStatus da confirmação visual e exige done; reprodução mobile e regressão do estado idle |
| Cadastro com confirmação de e-mail tenta gravar sem sessão | P1 | Auth retorna usuário sem sessão; ação antiga atualiza perfil antes da confirmação e falha | Aguarda confirmação, callback PKCE/OTP e retomada autenticada; regressão unitária falhou antes da correção |
| Falha ao iniciar trial deixa cadastro sem caminho de retomada | P1 | Loja foi criada, RPC do trial falha; retry ou novo login após perder cookie pula para onboarding sem trial | Login consulta assinatura no banco; reusa apenas loja incompleta do OWNER sem assinatura; elegibilidade continua no RPC; regressão de erro temporário e perda de estado sem create_tenant adicional |

O antigo banner para `/loja/TESTE` e a hidratação da vitrine foram corrigidos
na PR #2. O erro #418 encontrado agora era outro, na página de configurações.

## Matriz executada

Os testes com mutações usam Auth, PostgREST e PostgreSQL reais em uma stack
Supabase descartável. O runner recusa endpoints fora de loopback e arquivos
.env locais/de produção, e remove credenciais de integrações externas.
Quatro produtos sintéticos cobrem produtos simples, variantes/promoção e
estoque zerado; não são cópias de dados pessoais de produção.

| Área | Validado no ambiente controlado | Limite ou pendência |
| --- | --- | --- |
| Carrinho | Dois produtos, quantidade, remoção, totais, reload e navegação; cookie HttpOnly/Secure/SameSite=Lax e token com hash no banco | Rollout e repetição em produção pendentes |
| Isolamento | Segredo alterado e cookie reaproveitado em outra loja não revelam itens; carrinho original permanece acessível ao dono; OPERATOR pode ver pedidos e não pode criar produto ou gerir equipe nas três larguras | Matriz completa dos outros papéis no navegador ainda pendente |
| Variantes e estoque | Seleção por teclado, variante ativa com promoção, bloqueio de variante sem estoque/inativa e produto simples sem estoque; variante/preço/quantidade persistem no carrinho; três variantes montadas antes do cadastro persistem com preço correto e seus estoques sobrevivem à edição base | Checkout completo de variantes e mudanças concorrentes de estoque ainda precisam de E2E de navegador; integração PostgreSQL existente não substitui essa jornada |
| Checkout | Campos obrigatórios, foco no primeiro campo inválido, complemento opcional, criação em dinheiro e confirmação após reload | PIX/cartão e gateways reais não validados |
| Pedido | Pedido único no banco, baixa única de estoque, leitura no painel, confirmação manual sintética de pagamento, avanço para PREPARING e histórico; status não baixa estoque novamente | Todos os status, cancelamentos e filtros ainda sem cobertura completa de navegador |
| Painel | 17 rotas: HTTP 200, título visível e ausência de overflow/erros de console/hidratação; logout encerra a sessão e acesso posterior volta ao login | Leitura de página não valida todos os controles |
| Configurações | Nome vazio rejeitado sem alterar o banco; perfil/endereço persistem após reload; valores originais restaurados pela própria UI | Pagamentos, pedidos, entrega, domínio e plano ainda precisam de mutações completas |
| Cadastro e onboarding | Termos/senhas, OWNER/trial único, documento HMAC, retomada sem cookie, bloqueio de salto e publicação; confirmação habilitada com Mailpit seguindo links efetivamente emitidos nas três larguras, CI 42113857556 | SMTP/entrega externos e configuração hospedada seguem pendentes |
| E-mail Auth e recuperação | PKCE e token_hash, expiração real de timestamp sintético, reenvio, reutilização negada, senha antiga negada/nova aceita e retomada em outro navegador; cookie cifrado/tamper/usuário/TTL e metadados falsificados | Mailpit local, sem e-mail externo; não equivale a homologação SMTP. Ver CI da revisão atual |
| Catálogo e aparência | Home/detalhes/âncoras, estados vazios, leitura/prévia de aparência; categoria criada, renomeada, desativada e reativada; produto simples criado e editado com categoria, preço e estoque 8→3 preservados após reload | Banners, upload/galeria e restauração completa da aparência ainda pendentes; não houve exclusões de dados existentes |
| Equipe e histórico | Rotas de leitura, auditoria do pedido e OPERATOR autorizado a pedidos e bloqueado em criação de produtos/equipe | Nenhum convite enviado; outros papéis ainda sem jornada completa de navegador |
| Domínio e assinatura | Rotas carregam e bloqueios explícitos são respeitados | Nenhum domínio contratado, OAuth iniciado ou cobrança executada |
| Mobile | Desktop, Pixel 7 emulado e 360 px; texto do carrinho, overflow e teclado/foco nos cenários descritos | Aparelho físico, acessibilidade e estados de carregamento completos ainda pendentes |

Rotas do smoke: painel, pedidos, produtos, categorias, clientes, aparência,
equipe, histórico, configurações gerais/pedidos/pagamentos/entrega/domínio,
assinatura, suporte, marketing e VEXO AI. Módulos explicitamente bloqueados
ou “em breve” não são contados como implementados nem tratados como defeitos.

## Testes e evidências

- Baseline integralmente verde: commit `3f779a5`,
  [workflow 40563637511](https://github.com/jonathagandrade-157/Vexo/actions/runs/40563637511):
  1.327 unitários, 738 integrações PostgreSQL, 16 HTTP, 24 E2E, audit,
  lint, typecheck, rollout e build Linux/Turbopack.
- Commit `5765228`,
  [workflow 40799257440](https://github.com/jonathagandrade-157/Vexo/actions/runs/40799257440):
  30/33 E2E aprovados, incluindo as 17 rotas, logout e edição/restauração
  de configurações. O cadastro novo parou em seletor ambíguo de alerta;
  foi delimitado ao formulário sem alterar a aplicação.
- Commit `682aff8`,
  [workflow 40800515624](https://github.com/jonathagandrade-157/Vexo/actions/runs/40800515624):
  34/36 E2E aprovados. Variantes/promoção/indisponibilidade passaram nas
  três larguras; cadastro/onboarding/publicação chegaram ao fim, mas duas
  execuções registraram o 404 de /favicon.ico. URL exata foi capturada,
  sem filtrar o erro. Os jobs principal e público passaram.
- Revisão `fedcbf9`,
  [workflow 40801482456](https://github.com/jonathagandrade-157/Vexo/actions/runs/40801482456):
  todos os jobs verdes, 36/36 E2E, 16/16 HTTP, 1.327 unitários e 738
  integrações PostgreSQL; audit encontrou zero vulnerabilidades, lint,
  typecheck, rollout e build aprovados.
- [Nove capturas sintéticas](https://github.com/jonathagandrade-157/Vexo/actions/runs/40801482456/artifacts/12866551945)
  de configurações, carrinho com variante e loja publicada salvas por sete
  dias; cópia local em test-results/ci-fedcbf9, fora de Git. Todas foram
  inspecionadas. A revisão visual encontrou o contraste do título do
  carrinho, apesar do resultado funcional verde; correção em `2c33600`.
  A nova captura reposiciona a página no topo para que o cabeçalho fixo
  represente a posição inicial da tela.
- Revisão `2c33600`,
  [workflow 40802528351](https://github.com/jonathagandrade-157/Vexo/actions/runs/40802528351):
  todos os jobs verdes novamente, 36/36 E2E e 16/16 HTTP aprovados,
  incluindo contraste em preferências clara e escura. Código, testes e
  documentação não foram mesclados nem publicados em produção.
  [Novas capturas](https://github.com/jonathagandrade-157/Vexo/actions/runs/40802528351/artifacts/12867210819)
  em test-results/ci-2c33600; revisados carrinho desktop/360 px e
  configurações mobile. O título do carrinho está legível sobre o fundo
  correto. Barras fixas em capturas de página inteira representam a
  posição do viewport; não indicam que a barra ocupa aquele ponto do documento.
- A regressão de contraste usa as cores computadas pelo navegador e alvo
  conservador de 4,5:1 para o título e texto comum, em tema claro e escuro.
  Referência: [WCAG 2.2, contraste mínimo](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html).
  Isso não equivale a uma auditoria integral de acessibilidade.
- Build/integrações Linux são a referência: as tentativas locais anteriores
  de Turbopack/Webpack no Windows/OneDrive ficaram parciais ou falharam na
  criação de workers/junctions. Não foram contabilizadas como aprovação.
- Preview protegido da PR: smoke read-only anterior em desktop e Pixel 7
  confirmou home, quatro produtos, carrinho/checkout vazios com HTTP 200,
  sem erro da aplicação ou link TESTE. Avisos CSP report-only da toolbar
  Vercel foram registrados separadamente; não demonstram CSP enforced.
- O smoke autenticado de produção permanece pendente: o controle de
  permissões do navegador recusou acesso. Nenhuma outra superfície foi
  usada para contornar essa recusa.

## Segurança e operação

Já aplicado em produção na PR #2: bloqueio de acesso direto anon/authenticated
a carts/cart_items e RPCs privilegiadas, cookie de posse com segredo aleatório
e hash SHA-256, checkout transacional e idempotente. Histórico de migrations
foi conferido alinhado até `20261026210716` antes do novo hotfix.

A PR #3 prioriza `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` e `SUPABASE_SECRET_KEY`,
com fallback legado temporário. Isso prepara a migração, mas não revoga a
credencial potencialmente exposta. O inventário read-only de produção de
2026-10-27 ainda encontrou apenas os nomes legados. Nenhum valor é incluído
neste relatório.

A nova migration `20261027150000_cart_product_read_grant.sql` ainda NÃO foi
aplicada em produção. Concede somente SELECT em products a service_role;
o teste de rollout reproduz a falta do grant antes de aplicar o hotfix
no banco descartável e confirma que anon/authenticated continuam bloqueados
no carrinho. Não alterar migrations antigas para resolver essa diferença.

A auditoria de dependências nos jobs aprovados encontrou zero vulnerabilidades
conhecidas no momento da execução. Esse resultado e os testes de isolamento
não constituem garantia de ausência de falhas em toda a plataforma. Permanecem
pendentes alertas operacionais, revisão de rollback, CSP enforced e validação
operacional dos limites, timeouts e retries dos provedores.

## Bloqueadores para vender

| Prioridade | Bloqueador | Ação necessária |
| --- | --- | --- |
| P0 | Credencial privilegiada potencialmente exposta | Validar consumidores com chaves modernas, autorizar substituição/revogação e comprovar que o acesso antigo deixou de funcionar |
| P0 | Backup e restore não comprovados | B2 escolhido; preencher custodiante/cofre e destino efetivo da ficha, aprovar piloto específico e demonstrar restore Auth/Storage e Vault quando aplicável |
| P1 | Carrinho e cron ainda sem correção publicada | Após backup e gates, aprovar migration mínima e deploy da PR revisada; repetir smoke e logs em produção |
| P1 | Mercado Pago não validado operacionalmente | Configurar sandbox seguro e testar OAuth, PIX/cartão, webhook, duplicidade, falhas, cancelamento/reembolso e reconciliação |
| P1 | Billing Asaas não validado | Configurar sandbox e testar assinatura, webhook, renovação, inadimplência, plano, cancelamento e reativação |
| P2 | Cobertura funcional restante | Concluir as jornadas e limitações explícitas da matriz, homologação com chaves modernas e aparelho físico |

Backups read-only em 2026-10-27: backups=null, pitr_enabled=false,
physical_backup_data vazio e walg_enabled=true. WAL habilitado não comprova
um ponto de recuperação disponível. Nenhum dump/export foi realizado.
Proposta de RPO 24 h, RTO 4 h e retenção 14 dias ainda não foi aprovada nem
medida; não deve virar compromisso comercial sem teste.

Inventário de nomes de variáveis em produção: entradas Mercado Pago e
OAUTH_STATE_SECRET existem, mas validade/modo não foram comprovados;
MERCADO_PAGO_TEST_MODE ausente; nomes Asaas ausentes. Resend, Sentry e
CRON_SECRET presentes. Presença do nome não comprova integração funcional.

Procedimentos preparados: [backup e recuperação](runbooks/backup-recovery.md)
e [rotação de chaves](runbooks/supabase-key-rotation.md). Serviços pagos,
exportação, revogação, migration e deploy exigem aprovação específica.

## Próximas operações prontas ou em preparação

1. Completar as mutações e jornadas ainda pendentes na matriz, sem expandir
   módulos “em breve” e sem comunicação, OAuth ou transação real.
2. Concluir a ficha B2 com bucket/custodiante/cofre/custo e obter autorização específica
   para o piloto de backup e restore isolado. Meta RPO24h/RTO4h ainda não medida.
3. Aprovar configuração moderna e revogação, com consumidor/rollback compatível
   e prova de acesso antigo negado. Produção permanece sem alteração.
4. Obter GO técnico específico para migration/deploy e smoke quando os P0
   estiverem fechados. Homologação Asaas não precisa bloquear esse hotfix.
5. Separar sandbox e executar homologação financeira autorizada; validar
   SMTP hospedado, jornadas restantes e operação para os primeiros clientes.

| Decisão | Veredito atual | Falta para mudar |
| --- | --- | --- |
| Demonstração | Permitida no laboratório sintético; Preview apenas com limites de leitura | Não usar demonstração como prova de recuperação/produção ou como autorização para inserir dados de clientes |
| GO técnico | NO-GO de execução | Backup real recuperado, troca/revogação aprovadas e verificadas, HEAD CI aprovado e GO de release |
| Beta gratuito supervisionado | NO-GO com dados reais | Gates de segurança/recuperação, hotfix publicado e jornadas essenciais aceitas com limitações explícitas; não depende de habilitar cobranças reais |
| GO comercial | NO-GO | Beta aceito, MP/Asaas homologados, e-mail/suporte/alertas operacionais e revisão humana das políticas |
