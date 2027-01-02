# Financeiro do lojista (JON-189)

Contas a pagar e a receber da loja, fluxo de caixa previsto x realizado e
conciliação de repasses e extratos. Migration `20261222290000_finance.sql`.

**Fora do escopo:** a assinatura do VEXO (`billing_*`). Ela é a relação do
lojista com a plataforma e continua em Configurações → Plano. Nenhum título
financeiro nasce de cobrança da assinatura.

## Permissões

| Permissão | Quem | O que libera |
| --- | --- | --- |
| `finance.view` | Dono, Admin, Gerente | ver títulos, fluxo e conciliação |
| `finance.manage` | Dono, Admin | liquidar, estornar, lançar, importar, revisar diferenças |

Toda escrita passa por RPC `security definer`, que confere a permissão e se a
loja está ativa. As tabelas só têm `select` por RLS.

## Títulos: de onde nascem

Um título (`finance_titles`, código `FIN-000001`) por parcela. Cada fonte cria
o seu título **uma vez**: o índice único `(source_type, source_id, installment)`
impede duplicidade, mesmo que o evento de origem se repita.

| Origem | Direção | Vencimento | Liquidação automática |
| --- | --- | --- | --- |
| Parcela de compra recebida (`accounts_payable_events`, JON-186) | a pagar | o da parcela | não; pagar quita e marca a parcela da compra como `settled` |
| Devolução ao fornecedor (parcela negativa) | a receber do fornecedor | o da parcela | não |
| Venda no balcão: dinheiro ou Pix | a receber | dia da venda | sim, na hora |
| Venda no balcão: cartão | a receber da adquirente | D+30 | não; concilia pelo extrato |
| Pós-venda: cobrança da diferença | a receber | dia (cartão D+30) | sim, salvo cartão |
| Pós-venda: reembolso | a pagar | dia | sim |
| Pós-venda: vale | — | — | não gera título; o vale fica em `store_credits` |
| Pedido do site | a receber | dia do pedido | `APPROVED` quita; `REFUNDED` estorna e cancela; `CANCELLED`/`REJECTED` sem pagamento cancela |
| Pedido de marketplace pago | a receber (repasse) | pedido + 30 | não; concilia pelo relatório de repasse; cancelado sem repasse cancela |
| Lançamento manual (aluguel, energia...) | qualquer | mensal a partir do 1º | não |

## Liquidar e estornar

- **Liquidação parcial:** qualquer valor até o saldo em aberto. A situação vai
  de `open` para `partial` e depois `paid`. Cada liquidação tem chave de
  idempotência: o reenvio devolve `duplicate`.
- **Estorno:** cria um movimento negativo ligado ao original (`reversal_of`,
  único). Só pode ser feito uma vez; um estorno não pode ser estornado. Se a
  liquidação veio de uma linha de extrato, a linha volta a "Sem par".
- Saldo em aberto = valor − pago − ajustes. O banco nunca deixa passar do valor
  (`finance_titles_balance`).

## Fluxo de caixa

`finance_cash_flow(loja, de, até)`, até 400 dias. Por dia:

- **previsto:** o saldo em aberto dos títulos por vencimento;
- **realizado:** as liquidações e os estornos por data.

O painel mostra os últimos 7 e os próximos 30 dias.

## Conciliação

1. Importe o arquivo em Financeiro → Conciliação.
   - **Repasse do marketplace:** `data;pedido;lote;bruto;taxa;frete;ajuste;líquido`.
     O pedido é o número no marketplace. O líquido é o que caiu na conta.
   - **Extrato bancário identificado:** `data;descrição;referência;valor`, com
     valor negativo para saídas. A referência é o código `FIN-` ou o número da
     venda/pedido.
   - Aceita `;` ou `,`, cabeçalho opcional, valores `1.234,56` ou `1234.56` e
     datas `dd/mm/aaaa` ou `aaaa-mm-dd`. Até 5.000 linhas e 2 MB.
2. **Idempotência:** o hash SHA-256 do conteúdo identifica o arquivo
   (`unique (tenant_id, file_hash)`). O mesmo arquivo, mesmo com outro nome,
   devolve "já importado" e não cria linha nem liquidação.
3. Cada linha casa com o título em aberto da mesma referência e liquida o valor
   recebido:
   - igual ao esperado → `Conciliada`;
   - diferente → `Diferença a revisar`. Exemplo: repasse esperado de R$ 80
     chega como R$ 77. A linha guarda esperado 80, recebido 77, diferença 3, e
     o título fica `partial` com R$ 3 em aberto.
4. **Revisar a diferença:**
   - **Taxa / Frete / Ajuste:** registra `finance_adjustments` ligado à linha e
     ao título, e o título fica quitado;
   - **Reabrir para cobrança:** o saldo continua em aberto.
5. **Reprocessar:** tenta de novo só as linhas sem par. Use quando o pedido ou o
   título chegou depois do arquivo.

Rastreabilidade: linha (arquivo, número da linha) → título → liquidação
(`statement_line_id`) → ajuste (`statement_line_id`) → auditoria
(`FINANCE_STATEMENT_IMPORTED`, `FINANCE_SETTLED`, `FINANCE_SETTLEMENT_REVERSED`,
`FINANCE_DIFFERENCE_RESOLVED`, `FINANCE_TITLE_CREATED`).

## Limites conhecidos

- O casamento é por referência exata. Linhas sem referência ficam sem par até
  o arquivo trazer uma referência ou o título ser liquidado à mão.
- O vencimento do cartão (D+30) e do repasse (pedido + 30) é uma estimativa.
  Prazos por adquirente ou marketplace ficam para uma fase futura.
- Pedidos do site e de marketplace **anteriores** à migration não geram título
  retroativo. Só os eventos a partir da aplicação criam títulos.

## Testes

- `tests/integration/finance.test.ts` (5): compra parcelada; recebimento em
  duas datas; estorno; títulos do PDV, do site e do marketplace; R$ 80 → R$ 77
  com diferença rastreável; mesmo arquivo duas vezes; reprocessamento;
  permissões, isolamento e assinatura SaaS fora.
- `tests/unit/finance-schema.test.ts`: leitura de valores, datas, extrato e
  repasse.
- `tests/e2e/merchant-finance.spec.ts`: a jornada no navegador em 3 tamanhos de
  tela.
