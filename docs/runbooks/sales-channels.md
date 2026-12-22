# Canais de venda (marketplaces)

Área do painel onde cada lojista conecta contas de Mercado Livre, Shopee e
TikTok Shop e acompanha os pedidos num só lugar. Nesta etapa a VEXO **só lê
pedidos**: nenhum anúncio, preço ou estoque é alterado em nenhum canal.

| Canal | Estado nesta entrega |
| --- | --- |
| Mercado Livre | Conexão OAuth, renovação, reconexão, desconexão e importação de pedidos implementadas e testadas com mocks e Postgres real. **Não validado com conta real** (faltam as credenciais do app). |
| Shopee | Somente funções puras confirmadas na documentação: assinatura, URL de autorização do Brasil e mapa de status. Nenhum fluxo ligado à tela. |
| TikTok Shop | Somente assinatura e URL de autorização. Busca de pedidos, lojas autorizadas e lista de status **não confirmados**. |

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

| Shopee (preparado) | VEXO |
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
- `SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY`;
- `TIKTOK_SHOP_APP_KEY`, `TIKTOK_SHOP_APP_SECRET`, `TIKTOK_SHOP_SERVICE_ID`.

Sem as variáveis do Mercado Livre, a tela mostra "Indisponível neste
ambiente" e o cron responde `skipped`.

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
(Test e Live). Para TikTok Shop, a URL de redirecionamento é cadastrada no
app do Partner Center.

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
- Implementar a troca de token (`/api/v2/auth/token/get`, `code` válido por
  10 min) e a importação (`get_order_list` com janela de até 15 dias e
  `get_order_detail` com até 50 pedidos por chamada).

### TikTok Shop

- App de parceiro na categoria multicanal/ERP com o escopo
  `seller.order.info`.
- Development Shop do Seller Center: sellers reais não autorizam app em
  desenvolvimento.
- Confirmar Search Orders, Get Authorized Shops (`shop_cipher`) e a lista de
  status antes de importar.

## Próxima etapa: estoque compartilhado (desenho, não implementado)

Vincular cada variação externa a um SKU VEXO numa tabela
`sales_channel_listing_links`:

- campos `tenant_id`, `channel`, `external_account_id`, `external_item_id`,
  `external_variation_id`, `product_variant_id`;
- chave única por variação externa.

O vínculo é sugerido por `seller_sku` (já importado em cada item) e
confirmado pelo lojista. Nunca é automático sem conferência.

**O que o PDV de balcão já deixa pronto** (migration `20261222150000`):

- O `seller_sku` pode ser comparado a `product_variants.sku` (ou
  `products.sku`/`barcode`) da própria loja para sugerir o vínculo.
- A baixa por venda externa pode repetir o padrão de `pos_finalize_sale`:
  - uma chave idempotente única por (loja, canal, conta, pedido, item),
    sob advisory lock;
  - o mesmo `UPDATE … WHERE stock_quantity >= qtd`, na ordem canônica de
    travamento;
  - tudo na mesma transação de `sales_channel_upsert_order`, só quando o
    pedido estiver pago e o item vinculado.

O estorno no cancelamento usa uma segunda chave (`…:reversal`), então
acontece uma única vez. Ver [pdv-balcao.md](pdv-balcao.md).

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
- Referência `v2.order.get_order_list` e `v2.order.get_order_detail`

### TikTok Shop

- https://partner.tiktokshop.com/docv2/page/hulvi36o (categoria do app)
- https://partner.tiktokshop.com/docv2/page/authorization-overview-202407
- https://partner.tiktokshop.com/docv2/page/seller-authorization-guide
- https://partner.tiktokshop.com/docv2/page/access-scope
- https://partner.tiktokshop.com/docv2/page/sign-your-api-request
- https://partner.tiktokshop.com/docv2/page/common-parameters
- https://partner.tiktokshop.com/docv2/page/get-order-detail-202309
- https://partner.tiktokshop.com/docv2/page/regions-and-languages
