# Runbook — placar semanal do Only Seller (JON-236)

O placar responde, com números verdadeiros, se o produto está funcionando para
alguém: quantas lojas venderam na semana, se a baixa de estoque bateu, se as
lojas novas vendem logo, quantas assinaturas estão pagas e quantas lojas saíram.

É **somente leitura**, sem migration e sem tela. Roda fora do banco, com a
conexão de quem executa. **Quem roda em produção é o dono, com a credencial
dele.** O repositório não guarda conexão, ID, e-mail nem nome de loja.

## Como rodar

```bash
SCOREBOARD_DATABASE_URL='<conexão de leitura>' \
  node scripts/operations/scoreboard.mjs --exclude ~/placar/lojas-internas.txt
```

| Opção | O que faz |
| --- | --- |
| `--exclude <arquivo>` | **Obrigatória.** Arquivo FORA do Git com um UUID de loja por linha (`#` comenta). Modelo vazio: `scripts/operations/scoreboard-exclude.example.txt`. |
| `--no-exclude` | Declara que não há contas internas ou de teste. Só vale em base sem elas. |
| `--week AAAA-MM-DD` | Qualquer data da semana desejada. Sem ela, a última semana fechada. |
| `--json` | Saída em JSON, com os mesmos números. |

A conexão vem só da variável `SCOREBOARD_DATABASE_URL` e nunca é impressa.
Falhas mostram uma mensagem própria, sem o endereço, a senha ou o texto do banco.
A saída só tem contagens: nenhum ID, e-mail ou nome de loja.

## Garantias de somente leitura

- Tudo roda dentro de `BEGIN READ ONLY`, e a transação termina sempre em `ROLLBACK`.
  Qualquer `INSERT`, `UPDATE`, `DELETE` ou `CREATE` dentro dela falha com o código
  `25006` (provado em `tests/integration/scoreboard.test.ts`).
- Limite de 60 s por consulta e de 2 s de espera por trava.
- Sem função nova no banco: as consultas moram no script. Se o placar se mostrar
  útil, ele vira migration depois da primeira publicação.

## A semana

Segunda 00:00 a segunda 00:00, horário de Brasília (`America/Sao_Paulo`). O
"mês" da métrica 5 é o mês em que a semana começa.

## O que cada número significa

Toda taxa sai como **numerador de denominador (porcentagem)**. Sem denominador,
sai "sem base", nunca zero.

### Quem fica fora da conta

Lojas da lista de exclusão: não entram em nenhum numerador nem denominador, nem
com suas vendas, movimentos ou assinaturas. A saída informa quantas lojas
excluídas existem de fato no banco, para conferir a lista.

### Venda paga

| Canal | Tabela | Conta como venda quando | Data da venda |
| --- | --- | --- | --- |
| Site | `orders` | `status` em PAID, PREPARING, SHIPPED ou DELIVERED e `payment_status` diferente de REFUNDED | `created_at` do pedido |
| Balcão (PDV) | `pos_sales` | toda venda concluída (o balcão só grava vendas concluídas) | `created_at` |
| Marketplace | `sales_channel_orders` | `external_status = 'paid'` (critério que a regra de estoque usa) ou `vexo_status` pago; fora cancelados e os com estoque estornado (`stock_status = 'reversed'`) | `ordered_at` do canal |

Não conta: pedido pendente, cancelado, reembolsado; carrinho; venda de loja excluída.

### Principal — lojas que concluíram vendas com baixa de estoque conciliada

- **Numerador:** lojas com pelo menos uma venda paga da semana **conciliada**.
- **Denominador:** lojas que tiveram venda paga na semana. A saída também mostra
  o mesmo numerador sobre as lojas ativas.
- **Venda conciliada** liga a venda ao estoque da **mesma loja**:
  1. a venda tem itens com estoque controlado (`order_items.stock_reserved`,
     `pos_sale_items.stock_tracked` ou linhas presentes de `sales_channel_stock_lines`);
  2. existe movimento em `inventory_movements` com motivo `sale`, ligado à venda
     (`reference_type` = `order`, `pos_sale` ou `sales_channel_order`) e com o
     `tenant_id` da venda;
  3. a quantidade baixada (soma dos `delta`, em módulo) é igual à dos itens;
  4. o saldo atual de cada item movimentado (`product_inventory.stock_quantity`) é
     igual ao `balance_after` do último movimento dele (o saldo não foi mexido por fora do histórico).
- **Não conta como conciliada:** venda sem movimento de baixa; quantidade
  diferente da vendida; saldo que não bate com o histórico; venda só de itens sem
  estoque controlado; pedido de marketplace cujo anúncio ainda não está ligado a um produto.

### 1. Lojas com ao menos uma venda paga

- **Numerador:** lojas distintas com venda paga na semana, em qualquer canal.
- **Denominador:** lojas ativas ao fim da semana (`tenants.status = 'active'`,
  criadas antes do fim da semana), mais qualquer loja que vendeu, para a taxa
  nunca passar de 100%.

### 2. Lojas novas com a primeira venda em até 7 dias

- **Coorte:** lojas criadas dentro da semana (`tenants.created_at`).
- **Numerador:** da coorte, as que tiveram a primeira venda paga (qualquer canal,
  em qualquer data) antes de `created_at + 7 dias`.
- Lojas da coorte ainda dentro dos 7 dias e sem venda aparecem à parte como
  "ainda observando"; elas contam no denominador e podem virar numerador depois.

### 3. Divergências de estoque a cada 1.000 movimentos

- **Movimentos:** linhas de `inventory_movements` criadas na semana (todo tipo).
- **Divergências:** ajustes de contagem aprovados (`inventory_movements.reason =
  'count_adjustment'`) mais decisões do usuário sobre divergência de canal
  (`sales_channel_stock_decisions` criadas na semana). A saída mostra as duas partes.
- **Taxa:** divergências ÷ movimentos × 1.000. Os números absolutos saem juntos.
- **Limite conhecido:** a divergência de canal ainda não resolvida e o instante em
  que ela foi detectada não são gravados hoje; só a decisão é. Medir tempo até
  resolver exige uma coluna nova (migration) e está fora desta ordem.

### 4. Assinaturas pagas e confirmadas

- **Denominador:** assinaturas `active` ou `past_due`, criadas antes do fim da semana.
- **Numerador:** das `active`, as que têm fatura (`billing_invoices`) `PAID`,
  **confirmada por evento do gateway** (`confirmed_by_event_id` preenchido), com o
  período de cobrança cobrindo a semana. Fatura marcada paga sem confirmação do
  evento não conta. Período de teste (`trialing`) não é assinatura paga.

### 5. Lojas que saíram no mês

- **Saiu** = a assinatura foi cancelada (`subscriptions.cancelled_at`, a mais antiga
  da loja) ou a loja foi excluída (`tenants.status = 'deleted'`, pela data de `updated_at`).
- **Denominador:** lojas que existiam no início do mês e não tinham saído antes.
- **Numerador:** as que saíram dentro do mês.

## Como saber que o placar está certo

`tests/integration/scoreboard.test.ts` monta lojas fictícias no Postgres real e
vende com as funções reais do banco (carrinho, PDV e marketplace):

- site, balcão, interna (excluída) e sem venda → **2 de 3**;
- venda paga sem baixa de estoque → não conta como conciliada;
- venda com saldo mexido por fora do histórico → não conta;
- fatura paga sem confirmação do gateway → não conta;
- escrita dentro do script → recusada (`25006`);
- saída sem ID, e-mail, nome de loja ou conexão.

```bash
npm run db:test:reset
RUN_INTEGRATION_TESTS=1 npx vitest run tests/integration/scoreboard.test.ts
```

## O que fica de fora

A "fila de publicação" (dias que o código aprovado espera para ir ao ar) vem do
Git, não do banco, e não faz parte deste script.
