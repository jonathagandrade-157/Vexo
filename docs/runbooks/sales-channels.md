# Canais de venda (marketplaces)

Área do painel onde cada lojista conecta contas de Mercado Livre, Shopee e
TikTok Shop e acompanha os pedidos num só lugar. Ao conectar, a VEXO **lê
pedidos** (e anúncios, na Shopee e no TikTok Shop); preço e título dos anúncios
nunca são alterados. O **envio de saldo** aos anúncios vinculados (JON-178 e
JON-179) vem **desligado** e só acontece com a chave `SALES_CHANNEL_STOCK_PUBLISH=enabled`
no servidor **e** a opção ligada na conexão; a tela de canais mostra o estado
real de cada conexão (`features/sales-channels/channel-copy.ts`). Desde a
migration `20261222180000`, vendas pagas do Mercado Livre podem baixar o
**estoque local da VEXO**, se o lojista ativar (ver
[Estoque local](#estoque-local-pelos-pedidos-do-mercado-livre)). Desde a
migration `20261222190000`, o mesmo vale para a Shopee (ver
[Shopee](#shopee-conexão-pedidos-notificações-e-catálogo)). Desde a
migration `20261222210000`, também para o TikTok Shop (ver
[TikTok Shop](#tiktok-shop-conexão-pedidos-notificações-e-catálogo)).

| Canal | Estado nesta entrega |
| --- | --- |
| Mercado Livre | Conexão OAuth, renovação, reconexão, desconexão, importação de pedidos e notificações `orders_v2` (com recuperação por `missed_feeds`) implementadas e testadas com mocks e Postgres real. **Não validado com conta real** (faltam as credenciais do app). |
| Shopee | Conexão OAuth, renovação com troca de refresh_token, desconexão, importação de pedidos, notificações (Push Mechanism), leitura do catálogo e estoque local implementados e testados com mocks, Postgres real e navegador. **Não validado com o sandbox nem com loja real** (faltam app aprovado e credenciais). |
| TikTok Shop | Conexão (loja local do Brasil), renovação, desconexão, importação de pedidos, webhooks assinados, leitura do catálogo e estoque local implementados e testados com mocks, Postgres real e o vetor de assinatura oficial. **Não validado com Development Shop nem loja real** (faltam app de parceiro aprovado e credenciais). |

## Arquitetura

- Migration `20261222120000_sales_channels.sql`:
  - `sales_channel_connections`: uma por loja e canal; conta externa ativa em
    no máximo uma loja.
  - `sales_channel_credentials`: só ids de segredos do Vault, RLS forçada e
    nenhuma policy.
  - `sales_channel_orders` e `sales_channel_order_items`: pedidos externos.
    Chave única `(channel, external_account_id, external_order_id)`. Sem
    e-mail, telefone ou endereço do comprador.
  - `sales_channel_sync_runs`: uma execução `running` por conexão, com
    checkpoint e heartbeat.
  - Permissões: `sales_channels.view` (OWNER, ADMIN, MANAGER) e
    `sales_channels.manage` (OWNER, ADMIN).
  - Todas as escritas passam por funções executáveis só por `service_role`.
- **Por que tabelas próprias e não `orders`.** O fluxo de pedidos da loja
  tem efeitos colaterais que não podem ocorrer para uma venda já cobrada pelo
  marketplace:
  - `create_order_from_cart` baixa estoque e limpa carrinho;
  - `update_order_status` devolve estoque ao cancelar;
  - o checkout cria cobrança no Mercado Pago e envia e-mail (Resend).

  A importação não chama nenhum deles.
- **Sincronização** (`lib/sales-channels/sync.ts`):
  - **Janela.** Vai do cursor menos 1 h (na primeira vez, 30 dias) até
    agora menos 2 min, em fatias de 7 dias.
  - **Checkpoint.** É gravado após cada página.
  - **Reconsulta.** Depois da busca, até 200 pedidos em aberto dos últimos
    60 dias são reconsultados um a um. A busca do vendedor no Mercado Livre
    esconde cancelados; sem isso um cancelamento nunca chegaria ao painel.
  - **Sucesso.** O cursor e `last_successful_sync_at` só avançam no fim.
  - **Falha ou estouro de tempo.** A execução termina como `failed` ou
    `interrupted`, e a próxima retoma do checkpoint.
  - **Versões antigas.** Uma versão mais antiga do pedido
    (`external_updated_at`) é ignorada.
- **Tokens** (`lib/sales-channels/tokens.ts`):
  - A renovação só ocorre com o lease do banco, porque o `refresh_token` do
    Mercado Livre é de uso único.
  - Só `invalid_grant` marca a conexão como "Reconexão necessária".
- **Agendamento.** `vercel.json` roda `/api/cron/sync-sales-channels` a
  cada 30 min, com `CRON_SECRET`. O botão "Sincronizar agora" roda até 20 s
  e deixa o restante para o cron.
- **Risco residual.** A paginação do Mercado Livre é por offset; se um
  pedido mudar durante a leitura, a página pode "andar". A sobreposição de
  1 h e a reconsulta cobrem esse caso na execução seguinte.

## Mapa de status

O status original é sempre gravado e exibido. O status VEXO fica vazio
("Sem correspondência") quando não há equivalente.

| Mercado Livre | VEXO |
| --- | --- |
| confirmed, payment_required, payment_in_process, partially_paid | PENDING |
| paid | PAID, ou DELIVERED com a tag `delivered` |
| pending_cancel, cancelled, invalid | CANCELLED |
| partially_refunded | sem correspondência |

| Shopee | VEXO |
| --- | --- |
| UNPAID | PENDING |
| INVOICE_PENDING, READY_TO_SHIP | PAID |
| PROCESSED | PREPARING |
| SHIPPED, TO_CONFIRM_RECEIVE | SHIPPED |
| COMPLETED | DELIVERED |
| CANCELLED | CANCELLED |
| IN_CANCEL, TO_RETURN | sem correspondência |

## Variáveis de ambiente

Só nomes; os valores ficam no cofre da Vercel, nunca no repositório:

- `MERCADO_LIVRE_CLIENT_ID`, `MERCADO_LIVRE_CLIENT_SECRET`;
- `OAUTH_STATE_SECRET` (já existe; a chave do `state` é derivada por canal);
- `CRON_SECRET` (já existe);
- `SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY` e `SHOPEE_ENVIRONMENT`
  (`sandbox`, padrão, ou `production` só depois do Go-Live);
- `TIKTOK_SHOP_APP_KEY`, `TIKTOK_SHOP_APP_SECRET`, `TIKTOK_SHOP_SERVICE_ID`
  (o `state` usa a mesma `OAUTH_STATE_SECRET`, com chave derivada do canal);
- `SALES_CHANNEL_STOCK_PUBLISH=enabled` libera a distribuição de estoque aos
  canais (ausente = desligada; ver abaixo).

Sem as variáveis de um canal, o card dele mostra "Indisponível neste
ambiente" e o cron pula o canal; sem nenhum canal configurado, responde
`skipped`. Os webhooks da Shopee e do TikTok Shop respondem 404 sem as
variáveis.

## URL de callback por ambiente

O Mercado Livre exige que a `redirect_uri` seja **idêntica** à cadastrada e
sem partes variáveis. Por isso, URLs de Preview da Vercel, que mudam a cada
deploy, não servem. Cadastre uma URL fixa por app:

| Ambiente | URL a cadastrar no app do Mercado Livre |
| --- | --- |
| Produção | `https://vexoecommerce.vercel.app/api/oauth/mercadolivre/callback` (ou o domínio definitivo em `NEXT_PUBLIC_SITE_URL`) |
| Homologação | `{URL fixa da homologação}/api/oauth/mercadolivre/callback`, com alias estável e `NEXT_PUBLIC_SITE_URL` igual a ele |
| Local | `https://{túnel HTTPS fixo}/api/oauth/mercadolivre/callback`, com `NEXT_PUBLIC_SITE_URL` igual ao túnel |

Use um app de teste separado para homologação e local; nunca o app de
produção. Para Shopee, o console pede o **domínio** de redirecionamento
(Test e Live). Para TikTok Shop, cadastre no app do Partner Center a URL de
redirecionamento `{SITE}/api/oauth/tiktokshop/callback` e a URL de webhook
`{SITE}/api/webhooks/tiktokshop` (eventos 1, 6, 7, 11 e 12).

## Roteiro: conectar a primeira loja (homologação)

1. **Criar o app.** No DevCenter do Mercado Livre, crie um app marcado como
   aplicativo de teste. Para isso:
   - cadastre a URL de callback da homologação;
   - marque a permissão funcional "Vendas e envios" como somente leitura;
   - ative o PKCE.

   A revisão pode levar até 3 dias úteis; antes disso, login e token falham.
2. **Criar usuários de teste.** Use `POST /users/test_user` com
   `{"site_id":"MLB"}`. Crie um vendedor e um comprador. Usuários de teste
   só negociam entre si.
3. **Configurar as variáveis.** Cadastre `MERCADO_LIVRE_CLIENT_ID` e
   `MERCADO_LIVRE_CLIENT_SECRET` **só** no ambiente de homologação. Aplique
   a migration no Supabase de homologação, nunca no de produção.
4. **Conectar a conta.** Entre no painel da loja de teste como OWNER ou
   ADMIN, abra "Canais de venda" e clique em "Conectar Mercado Livre". Faça
   login com o **vendedor de teste**, que precisa ser o administrador da
   conta, não um colaborador. Autorize.
5. **Conferir a conexão.** O card deve mostrar "Conectado" com o apelido da
   conta.
6. **Criar um pedido.** Com o comprador de teste, compre um anúncio do
   vendedor de teste.
7. **Importar.** Clique em "Sincronizar agora". Em "Pedidos dos canais" o
   pedido aparece com o número do Mercado Livre.
8. **Testar a reimportação.** Clique de novo em "Sincronizar agora": o
   total de pedidos não muda, sem duplicação.
9. **Testar a mudança de status.** Cancele ou pague o pedido no Mercado
   Livre e sincronize de novo. O status muda na mesma linha.
10. **Desconectar.** Os pedidos permanecem e o card volta a "Não conectado".

## Dependências externas

### Mercado Livre

- App criado e aprovado.
- Callback cadastrada.
- Variáveis na homologação.
- Migration aplicada na homologação.
- Vendedor e comprador de teste.

### Shopee

- App "Third-party Partner (ISV): ERP System". A categoria não muda depois
  de criada.
- Domínios de redirecionamento Test e Live.
- Loja do sandbox brasileiro.
- Go-Live para chaves de produção.
- Callback de push cadastrada no console: `{NEXT_PUBLIC_SITE_URL}/api/webhooks/shopee`
  (a assinatura usa exatamente essa URL), com os pushes `order_status_push`
  (3) e `shop_authorization_canceled_push` (2).
- IPs de saída declarados no console, se o app exigir (`source_ip_undeclared`).

### TikTok Shop

- App de parceiro (categoria multicanal/ERP) com os escopos
  `seller.authorization.info`, `seller.order.info`, `seller.product.basic`
  e `seller.return_refund.basic`.
- Development Shop do Seller Center (Brasil, vendedor LOCAL): sellers reais
  não autorizam app em desenvolvimento.
- Assinatura das URLs de redirecionamento e de webhook no Partner Center.

## TikTok Shop: conexão, pedidos, notificações e catálogo

Somente leitura: nada é alterado no TikTok Shop. A distribuição de estoque
aos canais é etapa separada (ver abaixo).

### Conexão

1. "Conectar TikTok Shop" grava o `state` assinado (chave derivada do canal)
   e um cookie HttpOnly restrito a `/api/oauth/tiktokshop/callback`, e
   redireciona para `services.tiktokshop.com/open/authorize?service_id=…`.
2. O retorno (`code` + `state`) confere o `state`, o cookie e a sessão
   (mesma loja VEXO, `sales_channels.manage`), troca o `code` em
   `auth.tiktok-shops.com/api/v2/token/get` (sem nova tentativa: o código é
   de uso único) e recusa: conta que não é de vendedor (`user_type` ≠ 0),
   escopos de leitura faltando, mais de uma loja autorizada, e loja que não
   seja `region` BR com `seller_type` LOCAL.
3. Tokens vão para o Vault; o `shop_cipher` (identificador, não segredo) fica
   na conexão e é exigido em todas as chamadas da loja. Sem ele, a conexão
   pede reconexão.

### Pedidos

- Search Orders (`/order/202309/orders/search`) por `update_time`, crescente,
  50 por página, com `page_token` guardado como checkpoint; janelas de até 7
  dias. Get Order Detail (`/order/202507/orders`) relê um pedido.
- Cada `line_item` é uma unidade; itens iguais (`product_id` + `sku_id`)
  somam. Kit virtual (`combined_listing_skus`), caixa surpresa
  (`is_unboxing_item`) e itens com `sub_item_info` entram sem identificador
  de anúncio: o pedido vai para revisão (`missing_listing_id`) e os demais
  itens baixam normalmente.
- Nenhum dado pessoal (endereço, CPF, e-mail, telefone, `user_id`) é lido.

### Regras de estoque

| Status do TikTok Shop | Estoque |
| --- | --- |
| UNPAID | aguarda pagamento |
| ON_HOLD, AWAITING_SHIPMENT, PARTIALLY_SHIPPING, AWAITING_COLLECTION, IN_TRANSIT, DELIVERED, COMPLETED | baixa uma vez |
| qualquer status pago com pedido de cancelamento do comprador | revisão (`cancel_requested`); volta ao normal se recusado |
| CANCELLED com pacote TO_FULFILL/PROCESSING (antes da coleta) | estorna uma vez |
| CANCELLED depois da coleta (`collection_time`) ou sem pacote informado | revisão, sem estorno |

Devoluções **não** devolvem estoque automaticamente: o lojista decide na
revisão. O evento 71 (`trigger_source` de devolução) está documentado, mas
não é assinado nesta etapa.

### Notificações

`POST /api/webhooks/tiktokshop`: limite por IP, corpo até 64 KB, assinatura
`Authorization` = HMAC-SHA256(app_key + corpo cru, app_secret) em hex
minúsculo, conferida em tempo constante antes de ler o conteúdo. A
notificação é registrada (`tts_notification_id`) e respondida com 200; o
pedido é relido depois da resposta. Tipos 1, 11 e 12 relêem o pedido; 6
(desautorização) marca a conexão como "reconexão necessária"
(`authorization_cancelled`); 7 é só registrado. Não existe recuperação de
notificações perdidas no TikTok Shop: a sincronização agendada cobre.

### Catálogo

"Ler anúncios" usa Search Products (`/product/202502/products/search`) com
`page_token` guardado na conexão (`catalog_cursor`), e Get Product
(`/product/202309/products/{id}`) só para produtos com mais de um SKU (nome
da variação). Uma linha por SKU; estoque do canal = soma dos armazéns.

### O que está confirmado e o que falta

- **Confirmado na documentação oficial e coberto por testes:** assinatura de
  requisição e de webhook (vetor oficial), parâmetros de query e corpo das
  buscas, formato dos pedidos, status e pacotes, tokens e lojas autorizadas.
- **Simulado (mocks e Postgres real):** fluxo completo de conexão, sync,
  webhook, catálogo e estoque.
- **Pendente de conta de teste:** app de parceiro aprovado, Development Shop
  BR, escopos concedidos, cadastro das URLs e uma venda de teste de ponta a
  ponta.

## Mercado Livre: notificações de pedidos (orders_v2)

Fonte: https://developers.mercadolivre.com.br/pt_br/produto-receba-notificacoes
(atualizada em 03/11/2026).

- **Configuração manual no DevCenter do aplicativo** (depende do dono):
  URL de notificação `{NEXT_PUBLIC_SITE_URL}/api/webhooks/mercadolivre` e o
  tópico **orders_v2**. Sem isso a venda só chega pelo cron de 30 min.
- O Mercado Livre exige HTTP 200 em até 500 ms; senão reenvia por 1 hora e
  pode desativar o tópico. A rota responde antes de tocar banco ou API:
  confere só o formato, o `application_id` (= `MERCADO_LIVRE_CLIENT_ID`) e
  o tópico. Depois da resposta (`after`): limite por IP (600/min) e por
  conta (300/min), conta conectada, deduplicação em
  `sales_channel_push_events` e releitura de `GET /orders/{id}` com o token
  da conta. Só então grava, com as mesmas regras de estoque da importação.
- A notificação **não é assinada**. A releitura é a validação: uma
  notificação forjada só faz a VEXO reler um pedido real da conta.
  Os IPs de origem publicados na página não são exigidos (podem mudar).
- O cron de 30 min chama `GET /missed_feeds?app_id=…` (notificações sem 200
  depois de 1 hora, guardadas por 2 dias) e reprocessa as de pedidos.
- Respostas: 404 sem variáveis; 400 formato inválido; 413 corpo acima de
  16 KB; 403 outro aplicativo; 200 nos demais casos (inclusive outro tópico).
- Nunca registra em log o corpo nem dados do pedido.

## Shopee: conexão, pedidos, notificações e catálogo

Branch `claude/shopee-channel` (a partir de `claude/marketplace-stock-links`),
migration `20261222190000_shopee_channel` (132ª nesta sequência). Somente
leitura na Shopee: nenhuma chamada altera anúncio, preço, estoque ou pedido.

### Conexão

- "Conectar Shopee" gera o `state` assinado com a chave do canal e um cookie
  HttpOnly no caminho do callback; a Shopee não usa PKCE.
- `/api/oauth/shopee/callback` confere `state` + cookie, a loja da sessão e
  `sales_channels.manage`, troca o `code` (`/api/v2/auth/token/get`, uso
  único, sem repetição automática), exige uma única loja autorizada e
  `region = BR` em `get_shop_info`, e grava a conexão com os tokens no
  Vault. Conta principal com várias lojas é recusada (`multiple_shops`).
- Renovação (`/api/v2/auth/access_token/get`) pelo mesmo lease do Mercado
  Livre: o refresh_token novo substitui o anterior. `refresh_token_expired`,
  `invalid_code`, `error_merchant_refresh_token`, `shop_banned` e afins
  marcam "Reconexão necessária"; token de acesso recusado não.
- Push `shop_authorization_canceled_push` (código 2, inclui expiração)
  marca a conexão para reconectar e fecha a ativação do estoque.
- Desconectar apaga os tokens; a Shopee não oferece revogação pelo app.

### Pedidos

- `get_order_list` por `update_time`, janelas de 14 dias (limite oficial:
  15), cursor guardado como checkpoint; cada página vira um
  `get_order_detail` com os mesmos até 50 números e só os campos usados
  (`item_list`, `pay_time`, `package_list`, `cancel_by`, `cancel_reason`,
  `total_amount`, `pending_terms`). Endereço, nome e usuário do comprador
  não são pedidos.
- Identidade da linha: pedido + `item_id` + `model_id` (`0` = sem
  variação). SKU do vendedor = `model_sku` ou `item_sku`.
- `pay_time` vira a data de confirmação; o `LogisticsStatus` dos pacotes,
  o status do envio. Com vários pacotes, basta um coletado para contar como
  enviado.

### Regras de estoque

| Status Shopee | Efeito |
| --- | --- |
| UNPAID, PENDING | Aguardando pagamento |
| READY_TO_SHIP, PROCESSED, RETRY_SHIP, SHIPPED, TO_CONFIRM_RECEIVE, COMPLETED, INVOICE_PENDING | Pago: baixa uma vez, se `pay_time` estiver num período ativo e houver vínculo |
| IN_CANCEL | Revisão, se já baixou; volta ao normal se o cancelamento for recusado |
| TO_RETURN | Revisão; continua em revisão quando o pedido volta a COMPLETED (devolução recebida). O lojista pode devolver ao estoque |
| CANCELLED | Terminal. Estorno automático só com todos os pacotes antes da coleta (NOT_START, PENDING_ARRANGE, READY, REQUEST_CREATED, INVALID, REQUEST_CANCELED, COD_REJECTED). Coleta feita, falha de coleta ou sem pacote: revisão |

A Shopee devolve o estoque **dela** em todo cancelamento; o da VEXO só volta
quando a mercadoria comprovadamente não saiu ou o lojista confirma.

### Notificações

- `/api/webhooks/shopee`: limite por IP, corpo até 64 KB, assinatura
  HMAC-SHA256 de `URL de callback|corpo cru` no cabeçalho `Authorization`
  antes de qualquer leitura, registro em `sales_channel_push_events`
  (deduplicação por código + loja + pedido + status + `update_time`) e
  resposta 200 vazia; o pedido é relido em `get_order_detail` depois da
  resposta. Falha no registro responde 503 para a Shopee reenviar.
- O cron recupera notificações perdidas (`get_lost_push_message`, últimos 3
  dias) e confirma o consumo; a sincronização por `update_time` cobre o
  resto.
- Não há push para ajuste manual de estoque na Shopee.

### Catálogo

- "Ler anúncios" (card da Shopee) lê `get_item_list` (NORMAL, UNLIST,
  BANNED, REVIEWING), `get_item_base_info` e `get_model_list`, uma linha por
  variação, e retoma pelo offset se o tempo acabar.
- "Anúncios" (`/painel/canais/anuncios?channel=shopee`) lista o catálogo com
  filtro de vínculo e busca. Vincular ali vale para as próximas vendas e
  reprocessa os pedidos que estavam esperando aquele vínculo.
- O estoque da Shopee aparece só para conferência.

### Roteiro de homologação (sandbox brasileiro, sem produção)

1. App ISV "ERP System" com domínio de redirecionamento de teste e callback
   de push apontando para a homologação.
2. `SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY` (chave de teste),
   `SHOPEE_ENVIRONMENT=sandbox` **só** na homologação; migration aplicada só
   nela.
3. Conectar a loja do sandbox, "Ler anúncios" e vincular uma variação.
4. Ativar a atualização de estoque e criar um pedido no sandbox; conferir a
   baixa única, o push e a reimportação.
5. Cancelar antes e depois da coleta e abrir uma devolução; conferir revisão
   e estorno.

### Pendente de confirmação com o sandbox

- Formato real de `package_list` em pedidos cancelados e o
  `LogisticsStatus` em cada fase no Brasil (a referência só descreve os
  valores).
- Se `get_order_list` com `request_order_status_pending` traz pedidos
  PENDING no Brasil.
- Comportamento de COMPLETED em devolução parcial (`get_return_detail` não
  é lido nesta entrega).

## Estoque local pelos pedidos do Mercado Livre

Migration `20261222180000_sales_channel_stock` (branch
`claude/marketplace-stock-links`, sem merge). Só o saldo da VEXO muda; o
Mercado Livre continua em leitura.

### Ativação

- Desligada por padrão. Em **Canais de venda → Atualização do estoque
  local**, OWNER ou ADMIN (`sales_channels.manage`) ativa ou pausa. MANAGER
  só vê.
- Cada ativação abre um período `[started_at, ended_at)` em
  `sales_channel_stock_activations`, com quem ativou e quem pausou. O
  histórico nunca é apagado.
- Só baixa a venda cuja `date_closed` (confirmação no canal, que é quando o
  próprio Mercado Livre desconta o anúncio) cai dentro de um período. Venda
  anterior à ativação ou durante a pausa nunca baixa, nem depois de
  reativar. Sem `date_closed`, o pedido vai para revisão.
- Desconectar, reconectar outra conta ou trocar a conta encerra o período
  ativo automaticamente. A reconexão não reativa: o lojista ativa de novo.

### Vínculo do anúncio

- Identidade da linha: pedido + anúncio (`item.id`) + variação
  (`variation_id`). O Mercado Livre não dá ID próprio para cada item do
  pedido; linhas repetidas do mesmo par são somadas e a ordem não importa.
- O vínculo (anúncio + variação → produto/variação da VEXO) fica em
  `sales_channel_listing_links`, com quem confirmou e quando. O
  `seller_sku` gera uma sugestão, mas **nada é gravado sem o clique em
  "Confirmar vínculo"**. Produto com variações exige escolher a variação.
- Confirmar o vínculo reprocessa o pedido. Trocar o vínculo depois da baixa
  não muda o destino do estorno: o movimento guarda o produto e a variação
  efetivamente baixados.

### Baixa e estorno

- A baixa usa o mesmo `UPDATE … WHERE stock_quantity >= qtd` do checkout e do
  PDV, na mesma ordem de travamento. Sem saldo, a linha fica "Precisa de
  ação" e nada é baixado; ajuste o estoque e use **Reprocessar estoque**.
- No máximo um movimento de venda e um de estorno por linha (índice único).
  Reimportar, reprocessar ou receber o mesmo pedido em paralelo não repete
  o movimento.
- Estorno automático **só** com `cancelled` e envio ainda não despachado
  (`pending`, `handling`, `ready_to_ship` ou `cancelled`, sem data de saída).
  O envio é lido por `GET /shipments/{id}` apenas quando o pedido chega
  cancelado. Volta exatamente a quantidade à variação da baixa original,
  uma vez. O pedido fica terminal: um "pago" posterior é registrado como
  evento e ignorado.
- Vai para **revisão** (o lojista decide "Devolver ao estoque" ou "Manter
  baixa"): cancelamento depois do envio ou com envio desconhecido;
  cancelamento recebido durante a pausa; `pending_cancel`, `invalid`,
  `partially_refunded`; pago que volta a `confirmed`; quantidade alterada
  ou item removido depois da baixa (o movimento original é preservado).
  "Devolver" é recusado enquanto o pedido constar como pago.

### Telas

- **Pedidos dos canais**: coluna "Estoque" e filtro "Precisa de ação ou
  revisão"; o número do pedido abre o detalhe.
- **Detalhe do pedido**: situação do estoque com explicação, itens com
  vínculo atual e quem confirmou, busca por nome/SKU/código de barras,
  movimentos (−/+), eventos para conciliação e as decisões de revisão.

### Roteiro de reprodução (local, sem produção)

1. `npm run db:test:reset` com `DATABASE_URL` local e
   `RUN_INTEGRATION_TESTS=1`;
   `npx vitest run tests/integration/sales-channel-stock.test.ts`. O
   primeiro teste é o cenário das 10 camisetas: PDV vende 1 (9), pedido pago
   de 2 sem vínculo fica pendente, vínculo confirmado (7), reimportação e
   reprocesso mantêm 7, cancelamento antes do envio (9), cancelamento
   repetido (9), G inalterada.
2. No navegador, com Supabase local descartável:
   `node tests/e2e/run-pdv-local.mjs tests/e2e/merchant-channel-stock.spec.ts`.
   O pedido é injetado por `sales_channel_upsert_order` como service_role,
   a mesma função da sincronização.

### Pendente de homologação com conta de teste do Mercado Livre

- Contrato real de `GET /shipments/{id}` (status e
  `status_history.date_shipped`) para pedidos cancelados. Se a leitura
  falhar, o pedido cai em revisão, nunca em estorno automático.
- `date_closed` e `shipping.id` reais em pedidos pagos e em carrinhos
  (`pack_id`).
- Pedido com o mesmo anúncio em quantidade maior que 1 e carrinho com
  vários anúncios.

### Painel de vendas e tempo real

- `public.sales_summary(tenant, 'today'|'7d'|'month')` soma o que foi pago
  por canal (loja online `PAID..DELIVERED`, PDV `completed`, marketplaces
  com estado de estoque `paid`), em reais e no fuso de São Paulo. Pedido
  em revisão e moeda diferente de BRL aparecem à parte e não somam.
- Cada venda ou mudança de saldo grava uma linha em `public.live_signals`
  (topic `sales` ou `stock`). O componente `LiveRefresh` assina os INSERTs
  da loja pelo Realtime e chama `router.refresh()`; sem Realtime, consulta
  a cada 30 s. Se o painel mostrar "Atualiza a cada 30 s" em vez de
  "Ao vivo", verificar Realtime habilitado e a publicação:
  `select * from pg_publication_tables where tablename = 'live_signals';`
- `prune_live_signals()` roda no cron de reconciliação (15 min).

### Distribuição do estoque aos canais (JON-178) — desligada por padrão

Migration `20261222220000_channel_stock_publish.sql`. Código pronto e
testado, **sem nenhuma escrita em loja real até agora**. Duas travas
independentes:

1. ambiente: `SALES_CHANNEL_STOCK_PUBLISH=enabled` no servidor (sem ela o
   worker nem lê a fila);
2. conexão: "Ligar envio de estoque" no painel de cada canal (desligado por
   padrão; exige `sales_channels.manage`; auditado).

Funcionamento:

- toda mudança de `product_inventory.stock_quantity` (venda em qualquer
  canal, checkout, PDV, ajuste) grava o **valor absoluto** em
  `sales_channel_stock_publications`, uma linha por anúncio/variação
  vinculado em conexões ligadas. Sem conexão ligada na loja, o gatilho não
  toca na fila;
- o cron `sync-sales-channels` reserva lotes (`for update skip locked`),
  **zeros primeiro**, e envia o valor mais recente. Se o saldo mudou durante
  o envio, a linha volta para a fila; falhas transitórias esperam de 1 min a
  1 h; recusas definitivas ficam "bloqueadas" até a próxima mudança;
- ligar a opção publica o saldo atual de todos os anúncios vinculados; novo
  vínculo publica o saldo daquele item.
- cada reserva recebe um `claim_token`; um envio de reserva antiga (worker
  travado, linha reassumida após 10 min) nunca deixa o valor velho no canal:
  a linha volta para a fila e o saldo vigente é reenviado por último
  (teste 10→9→8 fora de ordem termina em 8);
- antes de ligar, o painel mostra a prévia: anúncios vinculados, quantos
  mudam de quantidade, quantos vão a zero e quantos ficam de fora;
- não há "eco": a VEXO não consome avisos de estoque dos canais, só de
  pedidos, e enviar quantidade não cria pedido. A última unidade vendida em
  dois canais baixa uma vez; o segundo pedido fica preservado como
  "precisa de ação" (`insufficient_stock`), sem saldo negativo.

Escrita por canal (documentação oficial lida em 22/12/2026):

| Canal | Chamada | Limites e cuidados |
| --- | --- | --- |
| Mercado Livre | `PUT /items/{id}` com `available_quantity` | Variação: reenvia **todas** as variações com `id` (as omitidas seriam apagadas) e só a alvo leva a quantidade. Full (`fulfillment`) não é editável: bloqueado. Multi-origem (`seller_warehouse`, `x-version`) não suportado: a recusa fica bloqueada. |
| Shopee | `POST /api/v2/product/update_stock` | Um item por chamada; `model_id` 0 sem variação; só `seller_stock`, sem `location_id` (lojas com vários armazéns: recusa vira bloqueio). Falha por modelo em `failure_list`. Precisa da permissão de produto no app. |
| TikTok Shop | `POST /product/202309/products/{id}/inventory/update` | Quantidade de **1 a 99.999**: **zerar não é aceito** pela API; o saldo zero fica bloqueado (`zero_not_supported`) e precisa de ação do lojista no canal (desativar o SKU). Vários armazéns: bloqueado (`warehouse_required`). Erros por SKU em `data.errors`. |

### Anúncios dos canais na loja VEXO (JON-177)

Migration `20261222240000_channel_listing_import.sql`. Em **Canais de venda →
Anúncios** (Shopee e TikTok Shop), "Publicar na minha loja" lê o anúncio
completo na API do canal (Shopee: `get_item_base_info` + `get_model_list`;
TikTok: Get Product 202309) e mostra a prévia antes de gravar:

- **Cria um produto novo**: título, descrição (HTML vira texto), variações
  (opções do canal), preço de tabela sem promoção como preço inicial e o
  estoque lido do canal como saldo inicial, uma única vez. Imagens são
  copiadas para o Storage da loja (só CDNs oficiais, HTTPS, até 8 imagens de
  5 MB; tipo conferido pelos bytes).
- **Vincula ao produto existente** quando o anúncio (ou o mesmo SKU em outro
  canal) já está na loja: uma página só, preço, descrição e saldo da loja
  ficam como estão.
- **Precisa de revisão** sem criar nada: SKU em mais de um produto,
  variações que não batem, mesmo nome sem SKU, preço ou opções faltando.

Repetir a publicação não cria outra página. Situação e "Ver na minha loja"
ficam em "Na sua loja". Se todos os anúncios vinculados pausarem nos canais,
o produto sai da vitrine; volta quando algum reativar. "Manter na loja mesmo
se o anúncio pausar no canal" desliga isso; desativação feita pelo lojista
nunca é desfeita pela VEXO.

Adesão aos anúncios novos: por loja e canal ("Publicar na minha loja os
anúncios novos…"), vale para anúncios lidos depois de ligar. O cron só
importa com `SALES_CHANNEL_LISTING_IMPORT=enabled` (desligado por padrão),
até 10 anúncios por execução; casos com dúvida vão para revisão.

Requisitos externos: escopo de leitura de produto já usado no catálogo
(Shopee: produto; TikTok: `seller.product.basic`). Nada é escrito nos
anúncios.

### Conferência de saldo (JON-179)

Migration `20261222230000_channel_stock_reconcile.sql`. O saldo da VEXO é a
única fonte; o número lido do canal (catálogo) é só um retrato e **nunca**
altera o saldo central sozinho, porque não se distingue ajuste no canal,
venda ainda não importada ou atraso. Três anúncios mostrando 10 continuam
sendo 10 na VEXO. No painel de cada canal, "Conferência de saldo" lista os
anúncios com número diferente ou envio falho/bloqueado (saldo VEXO, número do
canal e horário da leitura, último confirmado e situação do envio). O gestor
decide, com auditoria (`sales_channel_stock_decisions` e `audit_logs`):

- **Reenviar saldo da VEXO** (reprocessar): volta para a fila do envio;
- **Usar o número do canal**: o saldo da VEXO passa a ser esse número e é
  distribuído a todos os canais ligados, uma vez (serve para iniciar um
  produto novo a partir do canal ou aceitar uma contagem feita lá).

A decisão é recusada se o saldo da VEXO ou o número do canal mudou desde que
a tela foi aberta. Venda seguida do retrato do canal não baixa duas vezes: a
baixa vem só do pedido.

Pendente antes de ligar em produção: permissões de escrita nos apps
(Shopee: produto; TikTok: `seller.product.basic` com escrita de estoque;
Mercado Livre: escrita de anúncios), teste com loja/anúncio de teste em cada
canal e decisão sobre o zero no TikTok Shop. Ver o exemplo abaixo e
[pdv-balcao.md](pdv-balcao.md).

### Exemplo: camiseta preta M nos três canais

A camiseta preta M é a variante VEXO `CAM-PRETA-M`, com estoque 3. Ela está
vinculada a:

- Mercado Livre: anúncio MLB123, variação 987;
- Shopee: item 555, model 12;
- TikTok Shop: produto 777, SKU 88.

**Venda simultânea.** Chegam pedidos no Mercado Livre e na Shopee no mesmo
minuto.

1. Cada pedido importado gera uma reserva em `inventory_movements`, com
   chave idempotente (canal, pedido, item) e na mesma transação do upsert. A
   reserva baixa o estoque disponível com `UPDATE … WHERE stock >= qty`.
   Duas reservas concorrentes nunca ultrapassam o estoque.
2. O estoque fica 1.
3. Um job enfileira a atualização de quantidade para **todos** os canais
   vinculados, inclusive o de origem, porque cada marketplace também baixa o
   próprio estoque.

**Cancelamento.** O pedido do Mercado Livre muda para `cancelled`. A reserva
dele é estornada uma única vez (a chave idempotente impede estorno duplo
quando a reconsulta vê o cancelamento de novo). O estoque volta a 2 e um
novo envio de quantidade é enfileirado.

**Falha ao atualizar um canal.** A TikTok Shop recusa ou expira.

1. O envio fica pendente com tentativas e backoff, sempre com o **valor
   absoluto mais recente** (nunca delta), para que a última tentativa vença.
2. O card do canal mostra "Estoque desatualizado" com o horário da última
   confirmação.
3. Até confirmar, a VEXO não aumenta quantidade naquele canal.
4. Se o estoque chegar a 0, a prioridade é zerar os canais pendentes
   primeiro, para evitar venda sem estoque.
5. O pedido que eventualmente chegar além do estoque fica marcado como
   "Sem estoque" para o lojista resolver, nunca é cancelado automaticamente.

## Documentação oficial consultada (22/12/2026)

### Mercado Livre

- https://developers.mercadolivre.com.br/pt_br/autenticacao-e-autorizacao (atualizada em 07/12/2026)
- https://developers.mercadolivre.com.br/pt_br/gerenciamento-de-vendas (21/09/2026)
- https://developers.mercadolivre.com.br/pt_br/permissoes-funcionais
- https://developers.mercadolivre.com.br/pt_br/crie-uma-aplicacao-no-mercado-livre (14/12/2026)
- https://developers.mercadolivre.com.br/pt_br/realizacao-de-testes
- https://developers.mercadolivre.com.br/pt_br/usuarios-e-aplicativos
- https://developers.mercadolivre.com.br/pt_br/gerencie-seu-aplicativo
- https://developers.mercadolivre.com.br/pt_br/rate-limit-erro-429

### Shopee

- https://open.shopee.com/developer-guide/740 e /739 (app ERP e autorização no Brasil)
- https://open.shopee.com/developer-guide/20 (autorização e assinatura, 2026-07-23)
- https://open.shopee.com/developer-guide/16 (hosts)
- https://open.shopee.com/developer-guide/383 (status no Brasil)
- https://open.shopee.com/developer-guide/18 (Push Mechanism) e /31 (Data Definition: LogisticsStatus)
- Referência `v2.public.get_access_token`, `v2.public.refresh_access_token`, `v2.shop.get_shop_info`
- Referência `v2.order.get_order_list` e `v2.order.get_order_detail`
- Referência `v2.product.get_item_list`, `get_item_base_info`, `get_model_list`
- Referência `v2.push.get_lost_push_message`, `confirm_consumed_lost_push_message`
- Pushes `order_status_push` (3), `shop_authorization_canceled_push` (2), `open_api_authorization_expiry` (12)

### TikTok Shop

- https://partner.tiktokshop.com/docv2/page/hulvi36o (categoria do app)
- https://partner.tiktokshop.com/docv2/page/authorization-overview-202407
- https://partner.tiktokshop.com/docv2/page/seller-authorization-guide
- https://partner.tiktokshop.com/docv2/page/access-scope
- https://partner.tiktokshop.com/docv2/page/sign-your-api-request
- https://partner.tiktokshop.com/docv2/page/common-parameters
- https://partner.tiktokshop.com/docv2/page/get-order-detail-202309
- https://partner.tiktokshop.com/docv2/page/get-order-detail-202507
- https://partner.tiktokshop.com/docv2/page/get-order-list-202309
- https://partner.tiktokshop.com/docv2/page/get-authorized-shops-202309
- https://partner.tiktokshop.com/docv2/page/search-products-202502
- https://partner.tiktokshop.com/docv2/page/get-product-202309
- https://partner.tiktokshop.com/docv2/page/tts-webhooks-overview
- https://partner.tiktokshop.com/docv2/page/update-inventory-202309
- Shopee: `v2.product.update_stock` (Open Platform, API v2)
- Mercado Livre: https://developers.mercadolivre.com.br/pt_br/variacoes e
  https://developers.mercadolivre.com.br/pt_br/estoque-distribuido
- https://partner.tiktokshop.com/docv2/page/regions-and-languages
