# Homologação por canal (JON-181)

Matriz para homologar Mercado Livre, Shopee e TikTok Shop **em contas de
teste e em ambiente isolado**, antes de qualquer uso em produção. Aqui só
aparecem **nomes** de configuração: valores ficam no cofre do ambiente
(Vercel/variáveis da homologação), nunca no Git nem no Linear. Nada desta
matriz libera produção automaticamente; o GO segue
[controlled-release.md](./controlled-release.md).

Situação em 22/12/2026: o código dos três canais está pronto e validado
localmente (JON-180: Postgres + navegador, APIs simuladas). **Nenhum canal
foi homologado de verdade**: faltam acessos externos listados abaixo.

## Pré-requisitos comuns

| Item | Nome / onde | Responsável | Situação |
| --- | --- | --- | --- |
| Ambiente isolado com URL HTTPS fixa | Preview/homologação na Vercel com alias estável; `NEXT_PUBLIC_SITE_URL` igual ao alias | Titular da conta Vercel | Pendente |
| Banco isolado (não produção) com as migrations 133–146 | Projeto/branch Supabase de homologação | Titular da conta Supabase | Pendente |
| Segredo do estado OAuth | `OAUTH_STATE_SECRET` | Titular / operação | Pendente no ambiente de homologação |
| Segredo do cron | `CRON_SECRET` | Titular / operação | Já existe em produção; criar outro na homologação |
| Travas desligadas por padrão | `SALES_CHANNEL_STOCK_PUBLISH`, `SALES_CHANNEL_LISTING_IMPORT` | Operação | Ligar só na homologação, depois da etapa de leitura |

## Mercado Livre

| Requisito | Nome da configuração | Responsável | Situação |
| --- | --- | --- | --- |
| App no DevCenter (Brasil, MLB) | `MERCADO_LIVRE_CLIENT_ID`, `MERCADO_LIVRE_CLIENT_SECRET` | Titular da conta ML | App existe; credenciais da homologação pendentes |
| Redirect URI exata (HTTPS, sem curinga) | `{SITE}/api/oauth/mercadolivre/callback` | Titular da conta ML | Pendente (cadastrar a URL da homologação) |
| Notificações | URL `{SITE}/api/webhooks/mercadolivre`, tópico `orders_v2` | Titular da conta ML | Pendente |
| Usuários de teste (vendedor e comprador, site MLB) | Criados pela API de usuários de teste do ML; guardar no cofre | Titular da conta ML | Pendente |
| Escopos | leitura, escrita e acesso offline (renovação do token) | Titular | Conferir no DevCenter |
| Escrita de estoque | `PUT /items/{id}` (`available_quantity`); anúncios Full não são alterados | — | Só depois da etapa de leitura |

## Shopee

| Requisito | Nome da configuração | Responsável | Situação |
| --- | --- | --- | --- |
| App na Open Platform (loja BR) | `SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY` | Titular da conta Shopee | Pendente |
| Ambiente | `SHOPEE_ENVIRONMENT=sandbox` na homologação | Operação | Pendente |
| Loja de teste no sandbox | Criada no console da Open Platform | Titular | Pendente |
| Redirect de autorização | `{SITE}/api/oauth/shopee/callback` | Titular | Pendente |
| Push | `{SITE}/api/webhooks/shopee` (pedidos e status) | Titular | Pendente |
| Permissões do app | Produto (leitura e estoque), Pedido, Logística | Titular | Conferir no console |
| Escrita de estoque | `v2.product.update_stock` | — | Só depois da etapa de leitura |

## TikTok Shop

| Requisito | Nome da configuração | Responsável | Situação |
| --- | --- | --- | --- |
| App no Partner Center liberado para o Brasil | `TIKTOK_SHOP_APP_KEY`, `TIKTOK_SHOP_APP_SECRET`, `TIKTOK_SHOP_SERVICE_ID` | Titular da conta TikTok | Pendente |
| Loja de teste (vendedor local BR) | Loja de teste do Partner Center | Titular | Pendente |
| Redirect de autorização | `{SITE}/api/oauth/tiktokshop/callback` | Titular | Pendente |
| Webhook | `{SITE}/api/webhooks/tiktokshop`, eventos 1, 6, 7, 11 e 12 | Titular | Pendente |
| Escopos de leitura exigidos pelo callback | `seller.authorization.info`, `seller.order.info`, `seller.product.basic` | Titular | Pendente |
| Escrita de estoque | Escopo da API Update Inventory (conferir o nome atual no portal) | Titular | Pendente |
| Limite conhecido | Quantidade aceita de 1 a 99.999: zero fica bloqueado no painel (desativar o SKU no canal) | Dono | Decisão pendente |

## Roteiro por canal (cada canal tem resultado próprio)

Execute só com a conta e a loja de teste do canal, no ambiente isolado.

| Etapa | O que fazer | Evidência esperada | Controle automatizado relacionado |
| --- | --- | --- | --- |
| 1. Autorização | Conectar em Canais de venda | Card "Conectado"; auditoria `SALES_CHANNEL_CONNECTED` | `tests/unit/sales-channels-*-routes.test.ts` |
| 2. Catálogo | "Ler anúncios" | Anúncios com SKU e estoque do canal | `tests/integration/sales-channel-{shopee,tiktokshop}.test.ts` |
| 3. Vínculo / vitrine | Vincular, ou "Publicar na minha loja" (Shopee/TikTok) | Produto com M/G; "Ver na minha loja" abre a página | `tests/e2e/merchant-channel-listing-import.spec.ts` |
| 4. Ativação | Ativar atualização de estoque | "Ativa desde"; venda anterior não baixa | `tests/integration/multichannel-journey.test.ts` |
| 5. Pedido de teste pago | Comprar com o comprador de teste | Saldo VEXO baixa uma vez | idem |
| 6. Reimportação | "Sincronizar agora" e reenvio de notificação | Saldo não muda | idem |
| 7. Cancelamento | Cancelar antes do envio | Saldo volta uma vez | idem |
| 8. Propagação de saldo | Ligar o envio na conexão, com a trava de ambiente ligada | Anúncio no canal mostra o saldo VEXO; painel "confirmado" | `tests/integration/sales-channel-stock-publish.test.ts` |
| 9. Conferência | Comparar números no painel | Nenhuma divergência | `tests/integration/sales-channel-stock-publish.test.ts` (JON-179) |

Registrar no Linear, por canal: data, SHA implantado na homologação, conta
de teste usada (só o apelido, nunca a credencial), resultado de cada etapa e
capturas de tela sem dados pessoais.

## Ações manuais pendentes (titular das contas)

1. Criar o ambiente de homologação com URL fixa e banco isolado; aplicar as migrations 133–146 **somente nele**.
2. Mercado Livre: cadastrar a redirect URI e a URL de notificação da homologação, criar vendedor e comprador de teste e salvar as credenciais no cofre da homologação.
3. Shopee: criar o app e a loja de teste no sandbox, cadastrar o redirect e o push e salvar o partner id e a key no cofre.
4. TikTok Shop: liberar o app para o Brasil com os escopos acima, criar a loja de teste, cadastrar o redirect e o webhook e salvar app key, secret e service id no cofre.
5. Decidir o tratamento do zero no TikTok Shop.
6. Autorizar a execução do roteiro em cada canal.
