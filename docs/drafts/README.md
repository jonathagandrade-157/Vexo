# Rascunhos para a janela de migration

SQL e desenhos que **não foram aplicados** e **não estão em `supabase/migrations/`**. Cada arquivo diz o que
destrava, o que o código faz hoje sem ele e o que conferir antes de virar migration (ordem em
`docs/runbooks/controlled-release.md`: migration primeiro, código depois). Nada aqui roda em produção.

> **Janela 2 (02/01/2027).** Por ordem do CEO, 15 rascunhos foram **promovidos**: movidos com `git mv` para
> `supabase/migrations/` (versões `20270102120000` a `20270102142000`, na ordem de dependência) **sem aplicar nada em
> produção**. As seções abaixo marcadas "promovido" continuam aqui só como descrição do que cada uma faz; o SQL vivo é a
> migration. O que resta como rascunho de verdade é `own-delivery-route.sql` (F-1c), aplicado só nos testes com
> `E2E_APPLY_SQL_DRAFTS=1`. A lista e os efeitos estão em `docs/runbooks/controlled-release.md`, "Janela 2".

## `mfa.sql` — 2FA TOTP (K2/K11) — **promovido para `20270102123000_mfa.sql` (janela 2)**

> **Risco aceito até a janela (JON-235):** o 2FA do master é exigido pelo código da aplicação, não pelo banco. Até `is_platform_admin()` exigir `aal2`, uma sessão só de senha alcança a API do Supabase diretamente. O aviso do master sem fator é persistente, fica no topo e não tem como fechar.

Tabela dos códigos de recuperação (só hash, só `service_role`), `list_my_sessions()` (sessões da própria conta, sem token) e
`record_mfa_event()` (auditoria). **Sem ele**: o lojista vê "disponível depois da janela"; o master entra com aviso e a
exigência do 2FA não liga (nunca tranca ninguém). **Para ligar o 2FA do master em produção**, nesta ordem: (1) migration
deste rascunho na janela; (2) dono liga o MFA TOTP no projeto do Supabase (JON-235); (3) dono define `MFA_MASTER_REQUIRED=1`
no ambiente e o master ativa o dele; só então o código passa a exigir. Quem já tem fator ativo é sempre obrigado a digitar
o código, com ou sem a variável. Fora do rascunho e ainda para a janela: a versão no banco (`is_platform_admin()` exigir
`aal2` quando há fator), que fecha a brecha de chamar a API do Supabase direto com uma sessão só de senha.

## `logo-color.sql` — cor sugerida pelo logo e fundo com toque leve (J-3) — **promovido para `20270102124000_logo_color.sql` (janela 2)**

Duas chaves em `features` (`logo_color_suggestion`, `soft_background`) ligadas em todos os planos. O MASTER desliga por
plano em Master → Planos → Recursos liberados. **Sem ele**: as duas funções ficam desligadas (fail-closed) — a Aparência e
o começo da loja não mostram "cor sugerida", e o painel desenha sempre o fundo neutro; nada quebra. Sem tabela nova, sem
GRANT, sem mudança de função: só linhas de dados, idempotentes. O fundo do master não depende do plano (é do administrador).

## `master-domains.sql` — domínios de todas as lojas no master (parte H) — **promovido para `20270102125000_master_domains.sql` (janela 2)**

Uma policy de leitura de `tenant_domains` para administradores da plataforma e a função que registra o "Verificar de novo" em
`audit_logs`. **Sem ele**: `/master/dominios` funciona, lendo e gravando com a chave de serviço depois de conferir quem pede
(MASTER age, suporte só lê; o hash do desafio nunca é lido), e o registro de quem verificou fica no log e no Sentry, não na
auditoria. Só leitura de linhas e uma função nova: nada que mude o que o lojista já usa.

## `platform-vault.sql` — cofre das chaves da plataforma (I-2) — **promovido para `20270102130000_platform_vault.sql` (janela 2)**

Catálogo fechado de chaves, metadados sem valor, funções só-escrita para o MASTER (com senha confirmada) e leitura só pelo
servidor, com a variável de ambiente como reserva. Desenho, modelo de ameaça e plano de volta em `platform-vault.md`.
**Sem ele**: as chaves ficam nas variáveis de ambiente e `/master/configuracoes` só mostra "configurada / falta configurar";
nada quebra. Exige o GO do dono para a janela.

## `catalog-feed.sql` — feed de catálogo para Google e Instagram (K3) — **promovido para `20270102131000_catalog_feed.sql` (janela 2)**

Uma chave em `features` (`catalog_feed`, categoria `catalog`) ligada em todos os planos e uma função `catalog_feed_enabled(tenant)`
que responde só verdadeiro/falso para esta chave (o feed é público e a leitura do plano exige ser membro). O MASTER desliga por
plano em Master → Planos → Recursos liberados. **Sem ele**: `/loja/<loja>/catalogo.xml` responde 404 e a tela "Google e
Instagram" avisa que o recurso não está no plano (fail-closed); nada quebra. Sem tabela nova e sem GRANT em tabela: só o EXECUTE
da função. Exige o GO do dono para a janela.

## `price-calculator.sql` — calculadora de preço e lucro por canal (JON-273 B) — **promovido para `20270102132000_price_calculator.sql` (janela 2)**

Só uma chave em `features` (`price_calculator`, categoria `finance`) ligada em todos os planos. Sem tabela, função nem GRANT: a
calculadora não grava nada no servidor (as cotações ficam no navegador) e lê só o que a pessoa já lê por RLS. O MASTER desliga por
plano em Master → Planos → Recursos liberados. **Sem ele**: `/painel/financeiro/calculadora` avisa que o recurso não está no plano
(fail-closed) e os links "Simular preço" somem; nada quebra. Exige o GO do dono para a janela.

## `abandoned-carts.sql` — recuperação de carrinho abandonado (K5) — **promovido para `20270102133000_abandoned_carts.sql` (janela 2)**

Uma chave em `features` (`abandoned_cart_recovery`, categoria `sales`) ligada em todos os planos, a tabela `abandoned_carts`
(RLS ligada e forçada; leitura só de quem tem `orders.view` na própria loja; escrita só pelo servidor), a função
`abandoned_cart_recovery_enabled(tenant)` (verdadeiro/falso para esta chave, o checkout e o link são públicos) e
`abandoned_carts_purge()` (30 dias, só `service_role`). Só existe linha com o aceite do cliente; ao virar pedido o contato é
apagado. O MASTER desliga por plano em Master → Planos → Recursos liberados. **Sem ele**: o checkout não mostra o aceite, a tela
avisa "não incluído no plano" e o link de retomada responde como inválido (fail-closed); nada quebra. GRANT: só o SELECT de
`authenticated` (filtrado pela policy), o CRUD de `service_role` e o EXECUTE das duas funções. Desenho do e-mail automático
(desligado, depende do Resend, pendente com o dono) em `abandoned-carts-email.md`. Exige o GO do dono para a janela.

## `own-delivery-zones.sql` — entrega própria por região (F-1a) — **promovido para `20270102140000_own_delivery_zones.sql` (janela 2)**

Uma chave em `features` (`own_delivery_zones`, ligada em todos os planos), a tabela `own_delivery_zones` (faixas de CEP e bairros de
uma cidade, preço, prazo, pedido mínimo, frete grátis a partir de um valor; RLS ligada e forçada, leitura de quem é da loja ou da
plataforma, escrita só por `save_own_delivery_zones`), o cache `cep_lookup_cache` (só `service_role`; é o que o servidor sabe do
CEP — a tela nunca confia no bairro digitado), `orders.shipping_zone_id`/`shipping_zone_name` e as funções `own_delivery_quote`
(cotação pública por CEP e subtotal), `own_delivery_cep_lookup_needed`, `own_delivery_zones_enabled`,
`own_delivery_platform_adjustment` e `save_own_delivery_zones` (único caminho de gravação, com a sessão de quem salva: MASTER exige
motivo, suporte só lê, auditoria `OWN_DELIVERY_ZONES_UPDATED` com antes/depois e sem dado de cliente). `apply_shipping_to_order`
passa a recusar `own delivery out of area` / `own delivery below minimum order` e a cobrar o preço da zona sobre o subtotal do
pedido (a última palavra é do banco, dentro de `checkout_cart_secure`); `get_order_confirmation` ganha `shippingZone`.
**Sem ele**: a vitrine e o checkout seguem com o preço fixo de antes (o código volta ao comportamento antigo quando a função não
existe). **Com ele**: uma loja com entrega própria ativa e nenhuma zona deixa de oferecê-la (fail-closed) — por isso a janela
avisa os lojistas antes. Testes em banco real: `tests/sql-drafts/own-delivery-zones-draft.test.ts`. Exige o GO do dono.

## `storefront-appearance.sql` — modelo `casa` e personalização ampliada da vitrine (parte E) — **promovido para `20270102134000_storefront_appearance.sql` (janela 2)**

O CHECK de `tenants.storefront_template` passa a aceitar `casa` e mais 5 ids da C-2 (`infantil`, `pets`, `joias`, `produto_unico`,
`atacado`), e nasce `tenants.appearance_settings jsonb` (`{}` por padrão) validado no próprio CHECK: par de fontes (4 opções),
formato do cartão (1:1, 3:4, 4:5), cantos, densidade e estilo do cabeçalho. Leitura pública só dessa coluna (`anon`), escrita pela
policy `settings.update` que já existe, auditoria em trigger próprio. **Sem ele**: o seletor não mostra `casa` nem as escolhas
novas e a vitrine usa o padrão de cada modelo; nada quebra. Desenho, ameaças e plano de volta em `storefront-appearance.md`.
Exercitado em banco descartável por `tests/sql-drafts/storefront-appearance-draft.test.ts`. Exige o GO do dono para a janela.

## `panel-accent.sql` — paleta de destaque por loja (J-2) — **promovido para `20270102135000_panel_accent.sql` (janela 2)**

Coluna `tenants.panel_accent` (nullable, só formato validado no banco; a lista de paletas é do código), escrita pela policy
`settings.update` existente, não visível para `anon`, com auditoria própria. Entra na precedência: escolha da pessoa (cookie) >
paleta da loja > padrão da plataforma (`platform-settings.sql`) > vermelho. **Sem ele**: o botão "Usar como padrão da loja" não
aparece e o painel segue como hoje. Desenho e plano de volta em `panel-accent.md`. Exercitado, junto com `platform-settings.sql`,
por `tests/sql-drafts/panel-accent-draft.test.ts` em banco descartável. Exige o GO do dono para a janela.

## `platform-vault.sql` — cofre das chaves da plataforma (I-2)

Exercitado em banco local descartável (`tests/sql-drafts/platform-vault-draft.test.ts`, com a réplica do CI e com o
`supabase_vault` real): só o MASTER com senha recente grava, o valor nunca volta, só o `service_role` lê, auditoria sem valor.
O teste achou dois erros do rascunho, já corrigidos (troca de chave que falharia por nome único no cofre; `service_role` com
escrita no catálogo). Detalhes e o que ainda depende da janela em `platform-vault.md`.

## `own-delivery-scheduling.sql` — agendamento da entrega própria (F-1b) — **promovido para `20270102141000_own_delivery_scheduling.sql` (janela 2)**

**Depende de `own-delivery-zones.sql` aplicado antes** (redefine `apply_shipping_to_order` e `get_order_confirmation` a partir da
versão da F-1a). Uma chave em `features` (`own_delivery_scheduling`, ligada em todos os planos), a tabela `own_delivery_schedule`
(uma linha por loja: ligado, antecedência, dias à frente, dias da semana, faixas de horário com limite de pedidos por faixa e dia),
a linha única `own_delivery_platform_limits` (tetos que o lojista não passa e padrões para loja nova; só o MASTER grava, com motivo
e auditoria sem loja), `orders.delivery_date/delivery_slot_id/delivery_slot_start/delivery_slot_end` e as funções
`own_delivery_schedule_public` (o que a vitrine vê: faixas sem o limite exato e quais já lotaram), `save_own_delivery_schedule`
(único caminho de gravação da loja, com a sessão de quem salva; MASTER exige motivo; auditoria `OWN_DELIVERY_SCHEDULE_UPDATED`),
`save_own_delivery_platform_limits` e `own_delivery_schedule_adjustment`. `apply_shipping_to_order`, com a loja agendando,
EXIGE dia e faixa (vêm no endereço congelado do pedido), confere dia da semana, janela, antecedência, horário passado e lotação
(com trava por loja+dia+faixa), grava nas colunas e tira as chaves do endereço.
**Sem ele**: nada muda (a loja não agenda). **Com ele**: a loja só agenda se ligar no painel (ou o MASTER ligar); pedidos antigos
ficam sem dia/faixa; baixar um teto da plataforma vale na próxima gravação de cada loja. Testes em banco real:
`tests/sql-drafts/own-delivery-scheduling-draft.test.ts` (11 mutantes no rascunho, todos mortos). Exige o GO do dono.


## `own-delivery-distance.sql` — preço por distância entre cidades (F-1d, opção A) — **promovido para `20270102142000_own_delivery_distance.sql` (janela 2)**

**Depende de `own-delivery-zones.sql` aplicado antes** (redefine `own_delivery_quote` e `own_delivery_cep_lookup_needed`; o
agendamento da F-1b é independente, pois `apply_shipping_to_order` já chama `own_delivery_quote`). Uma chave em `features`
(`own_delivery_distance`, ligada em todos os planos), `cep_lookup_cache.latitude/longitude` (coordenada da CIDADE do CEP, faixa do
Brasil, sempre em par), a tabela `own_delivery_distance` (uma linha por loja: preço base que inclui X km, R$ por km extra, raio
máximo, fator de rota, arredondamento R$ 1 / R$ 0,50 / nenhum, frete mínimo e máximo, prazo), a linha única
`own_delivery_distance_limits` (raio máximo e faixa do fator de rota que o lojista não passa; só o MASTER grava, com motivo e
auditoria sem loja) e as funções `private.own_delivery_distance_quote` (Haversine × fator de rota no banco, centavos inteiros,
arredonda para cima), `save_own_delivery_distance` (único caminho de gravação da loja, com a sessão de quem salva; MASTER exige
motivo; auditoria `OWN_DELIVERY_DISTANCE_UPDATED` sem dado de cliente), `save_own_delivery_distance_limits`,
`own_delivery_distance_adjustment` e `own_delivery_origin_zip_needed`.
**Regra decidida pelo CEO**: o preço por km vale só ENTRE cidades. A zona por CEP/bairro manda primeiro; se nenhuma zona atende e o
destino é OUTRA cidade, com coordenadas conhecidas e dentro do raio, vale o preço por distância; dentro da cidade da loja, sem
coordenada (fonte não conhece o CEP, erro, tempo esgotado) ou além do raio, a modalidade não aparece. Nada é inventado.
**Fonte das coordenadas**: BrasilAPI v2 (`location.coordinates`), sem chave, cadastro nem cobrança. **Limite medido**: a coordenada
é por cidade (dois CEPs de Campinas voltaram com o mesmo ponto), por isso a opção A. Coordenada por endereço (opção B) é decisão do
dono e NÃO está implementada.
**Sem ele**: nada muda. **Com ele**: a loja só cobra por distância se ligar (ou o MASTER ligar) e tiver CEP, cidade e UF da loja
cadastrados; baixar um teto da plataforma vale na próxima gravação de cada loja. Testes em banco real:
`tests/sql-drafts/own-delivery-distance-draft.test.ts` (34 testes; 19 mutantes no rascunho, todos mortos). Exige o GO do dono.

## `own-delivery-route.sql` — entregas do dia no painel (F-1c)

Não depende dos outros rascunhos para existir (o dia e a faixa do agendamento só aparecem na tela quando o da F-1b está aplicado; sem ele
todo pedido aberto cai em "hoje"). Uma chave em `features` (`own_delivery_route`, ligada em todos os planos), `orders.delivery_out_at` e
`orders.delivery_done_at`, a função `own_delivery_route_enabled(tenant)` e `own_delivery_route_mark(tenant, pedido, 'out' | 'delivered')`,
o ÚNICO caminho de gravação: roda com a sessão de quem pede (`orders.update`, membro da loja), só em pedido da própria loja com entrega
própria e ainda não cancelado, e leva o pedido pela máquina de estados que já existe (`update_order_status`: pago → em preparação →
enviado → entregue, sem apagar a observação interna). Auditoria `OWN_DELIVERY_OUT` / `OWN_DELIVERY_DELIVERED` no pedido, sem dado do cliente.
**Pagamento na entrega** (dinheiro ou cartão combinado fora): o pedido SAI sem estar pago, mas só é ENTREGUE depois de o pagamento ser
confirmado (`confirm_external_payment`, que a tela chama antes, com `payments.view`); nunca se inventa um pagamento. Pix/cartão online
pendente não sai. Repetir a marcação é inofensivo. Não envia mensagem a ninguém: o aviso ao cliente é um link `wa.me` aberto pelo lojista.
**Sem ele**: a tela não existe e nada muda. **Com ele**: pedidos antigos não têm marcação; "master desliga → some" (link em Pedidos, tela e banco).
Testes em banco real: `tests/sql-drafts/own-delivery-route-draft.test.ts` (14 testes; 22 mutantes no rascunho, todos mortos). Exige o GO do dono.
