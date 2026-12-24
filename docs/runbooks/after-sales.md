# Trocas, devoluções parciais e atendimento pós-venda (JON-188)

Migration `20261222280000_after_sales.sql`. Tela: **PDV → Trocas e devoluções** (`/painel/pdv/atendimento`). O comprovante de cada venda também lista os atendimentos e tem o botão "Abrir troca ou devolução".

## Permissões
| Permissão | Quem tem | O que libera |
| --- | --- | --- |
| `after_sales.operate` | dono, admin, gerente, operador | abrir, cobrar diferença, emitir vale, receber, inspecionar |
| `after_sales.refund` | dono, admin, gerente | devolver dinheiro (dinheiro, Pix ou cartão) |

## Fluxo
1. **Localizar a venda** pelo número do comprovante (completo ou os últimos dígitos).
2. **Abrir o atendimento** (`after_sales_open_case`):
   - recebe o protocolo `AT-000001`, sequencial por loja;
   - tipo **troca** ou **devolução**;
   - peças que voltam: só desta venda e até o que ainda não voltou em outro atendimento;
   - na troca, peças que o cliente leva: preço atual do catálogo, a mesma regra do PDV, com baixa de estoque na hora;
   - a diferença é calculada no servidor: positiva, o cliente paga; negativa, a loja devolve.
3. **Financeiro** (`after_sales_settle`), uma única vez por atendimento:
   - **cobrança:** cliente paga a diferença em dinheiro, Pix ou cartão;
   - **vale:** gera o código e grava em `store_credits`;
   - **reembolso** em dinheiro, Pix ou cartão: exige `after_sales.refund`.
   - Dinheiro entra ou sai da gaveta (`pos_cash_movements` com `kind = 'after_sales'`) e exige caixa aberto. Um reembolso maior que o dinheiro na gaveta é recusado.
   - **Reembolso repetido:**
     - a mesma chave volta como `duplicate`;
     - outra chave, ou um envio concorrente, recebe "já acertado";
     - `after_sales_settlements.case_id` é único, então há no máximo uma liquidação por atendimento.
4. **Recebimento físico** (`after_sales_receive`): pode ser parcial, em várias vezes; não mexe no estoque.
5. **Inspeção** (`after_sales_inspect`):
   - **aptas** voltam ao disponível e ao físico **do depósito escolhido** (movimento `after_sales_restock` com o protocolo);
   - **avariadas** (com descrição obrigatória) não voltam à venda.
   - Só se inspeciona o que já foi recebido.
6. O atendimento fica **Concluído** quando o financeiro está acertado (ou não era necessário) e todas as peças foram inspecionadas.

## Rastreio
- `after_sales_events` guarda abertura, acerto, recebimento e inspeção, cada um com operador, horário, caixa aberto e detalhe.
- A auditoria grava `AFTER_SALES_*`.
- O caixa passa a mostrar `afterSalesCashTotal` e `afterSalesCount` em `pos_session_totals`.

## Marketplace
Cancelamentos e devoluções de pedidos de canal continuam no tratamento existente (`sales_channel_resolve_stock_review`: repor ou manter). O pós-venda do balcão segue a mesma regra: estoque só volta por decisão explícita, nunca automaticamente.

## Pendências
- Usar o vale como forma de pagamento no PDV (hoje só é emitido e controlado o saldo).
- Atendimento a pedidos do site e de marketplace com inspeção por peça, ligado à revisão existente.
- Pix e cartão do pós-venda ainda não entram em `pixTotal` e `cardTotal` do fechamento (ficam no histórico do atendimento).
