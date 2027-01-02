# Compras, fornecedores e recebimento parcial (JON-186)

Migration `20261222260000_purchases.sql`. Tela: **Compras** (`/painel/compras`).

## Permissões
| Permissão | Quem tem | O que libera |
| --- | --- | --- |
| `purchases.view` | dono, admin, gerente | ver |
| `purchases.manage` | dono, admin, gerente | cadastrar, comprar, receber, devolver e encerrar |

O operador não vê compras.

## Fluxo
1. **Fornecedor** (`purchase_save_supplier`): nome; CPF ou CNPJ opcional, único por loja.
2. **Pedido de compra** (`purchase_order_create`):
   - itens com custo unitário em centavos;
   - produto com variações exige a variação;
   - número sequencial por loja;
   - frete rateado pelo valor de cada linha, pelo método do maior resto (`private.allocate_cents`), com soma exata em centavos;
   - condição de pagamento: dias após o recebimento, por exemplo `{30,60}`.
3. **Recebimento** (`purchase_receive`), com uma chave idempotente por recebimento:
   - por item: recebido e recusado, com motivo, e o local;
   - a pendência é pedido − recebido; o recusado não baixa a pendência, porque o fornecedor ainda deve a peça;
   - reenviar a mesma chave devolve `duplicate` sem mexer em nada;
   - o pedido fica travado (`FOR UPDATE`), então recebimentos concorrentes são serializados.
   - Efeitos de cada recebimento:
     - soma no estoque central (`product_inventory`), o que já propaga para canais e ERP conectado;
     - grava em `inventory_movements`;
     - atualiza o custo médio ponderado (`average_cost_cents`);
     - emite parcelas em `accounts_payable_events` (mercadoria + frete proporcional ao acumulado recebido, sem sobra de centavos).
4. **Devolução** (`purchase_return`):
   - até o recebido ainda não devolvido;
   - exige saldo em estoque;
   - movimento negativo e crédito (parcelas negativas) com o fornecedor.
5. **Encerrar** (`purchase_order_close`): o que falta deixa de ser esperado. O pedido fica `closed` se algo foi recebido, ou `cancelled` se nada foi.

## Contrato para o financeiro (JON-189)
`accounts_payable_events` tem uma linha por parcela:
- `source_type`: `purchase_receipt` (positivo) ou `purchase_return` (crédito, negativo);
- `due_date`: data do recebimento no fuso de São Paulo + dias da condição;
- `status`: `open`, `settled` ou `cancelled`.

O módulo financeiro consome e liquida essas linhas.

## Local
Ainda não existe estoque por filial (JON-187 e JON-194). O local fica registrado no recebimento e no movimento; o saldo continua sendo o central.
