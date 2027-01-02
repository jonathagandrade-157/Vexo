# Runbook — margem e rentabilidade (JON-193)

Migration `20261222330000_profitability.sql` (146ª). Tela: **Financeiro →
Margem**. Ver: dono, admin e gerente (`margin.view`). Configurar taxas,
informar custo e calcular vendas anteriores: dono e admin (`margin.manage`).

## Como a margem é calculada

Margem de contribuição = receita líquida − mercadoria − comissão − taxa fixa −
frete assumido. Ela é calculada **antes de impostos e despesas fixas**.

| Componente | De onde vem | Quando é fixado |
| --- | --- | --- |
| Receita | itens da venda − desconto + frete cobrado do cliente − devoluções | na venda / na devolução |
| Mercadoria | custo médio do item (compras) | na venda |
| Comissão, taxa fixa, frete assumido | regra do canal vigente na data da venda | na venda |
| Repasse previsto | receita − taxas retidas pelo canal (marketplace) | calculado |
| Recebido | baixas do título no Financeiro (repasse importado, Pix, cartão) | quando o dinheiro entra |

A venda é fotografada no fim da transação em que se confirma:

- pedido do site com pagamento aprovado;
- venda do PDV;
- pedido de marketplace pago.

Mudar o custo médio ou a regra depois não altera vendas passadas.

## Lucro desta venda (JON-259)

O pedido do site (`/painel/pedidos/[id]`) e o comprovante do balcão
(`/painel/pdv/vendas/[id]`) mostram o bloco **"Nesta venda sobrou R$ X"** com a
conta aberta: itens − desconto + frete cobrado − devolução = receita líquida;
menos custo, taxas do canal e frete pago pela loja.

- **Mesma conta do relatório.** O número vem de `margin_order`, que usa a mesma
  `private.margin_rows` do `margin_report`; a tela não recalcula nada e se recusa
  a mostrar um valor se os componentes não somarem o do banco. Sem função nova e
  sem migration. O teste de integração compara com o `margin_report` do mesmo dia,
  campo a campo.
- **Custo que falta.** "Falta o custo de N itens" lista cada item, com atalho para
  o produto; quem tem `margin.manage` informa o custo ali mesmo. Enquanto falta, o
  lucro mostrado está acima do real, e a tela diz isso.
- **Quem vê.** Só `margin.view` (dono, administrador e gerente). O caixa, que só
  tem `pos.operate`, não recebe o bloco nem os números no HTML. Outra loja não lê a
  venda (RLS e a checagem da função).
- **Não vai no recibo.** O bloco fica fora do comprovante do cliente e some na
  impressão (`print:hidden`).
- **Quando aparece.** Pedido do site: depois do pagamento aprovado (antes, a tela
  diz isso). Venda antiga de antes da margem: use "Calcular vendas anteriores" em
  Financeiro → Margem. Venda cancelada ou estornada mostra a situação, sem valor.

## Sem contar a mesma taxa duas vezes

- **Margem prevista**: desconta as taxas da regra.
- **Margem realizada**: parte do recebido. Num marketplace, o repasse já vem sem
  comissão e frete. Por isso a margem realizada é recebido − mercadoria, sem
  descontar as taxas de novo.

Exemplo de aceite: venda de R$ 100 com R$ 45 de mercadoria, 14% de comissão e
R$ 6 de frete.

| Indicador | Valor |
| --- | --- |
| Margem prevista | R$ 35 |
| Repasse previsto | R$ 80 |
| Recebido | R$ 77 |
| Diferença | −R$ 3 (conferir na Conciliação) |
| Margem realizada | R$ 32 |

## Devolução parcial (pós-venda do PDV)

Quando o caso é resolvido:

- a receita das peças devolvidas sai;
- o custo das peças **aptas** volta ao estoque;
- o custo das **avariadas** vira perda (continua na margem).

A comissão é estornada na proporção só se a regra disser que o canal a devolve.

Exemplo: 3 livros de R$ 50 (custo R$ 27), taxa de cartão de 2% sem estorno.

| Momento | Conta | Margem |
| --- | --- | --- |
| Venda | 150 − 81 − 3 | R$ 66 |
| Devolução de 2 livros (1 apto, 1 avariado) | 50 − 54 − 3 | −R$ 7 |

## Avisos da tela

- **Custo ausente**: o item não tinha custo médio na venda. A margem fica
  superestimada até alguém informar o custo. O custo informado vale só para
  aquela venda e fica registrado na auditoria. Um custo já fotografado nunca é
  reescrito.
- **Sem regra de taxa**: não havia regra do canal na data da venda, então
  comissão e frete foram considerados zero. Cadastrar a regra agora não muda o
  passado.
- **Calculada depois**: são vendas de antes desta funcionalidade, calculadas
  pelo botão "Calcular vendas anteriores do período", com custo e taxa da data
  do cálculo.

## Limitações conhecidas

- O título do Financeiro de um pedido de marketplace continua com o valor
  bruto (JON-189). A diferença "real" de repasse está nesta tela, que usa o
  previsto líquido.
- Devolução parcial de pedidos do site e de marketplace ainda não tem fluxo na
  VEXO. O estorno total tira o pedido dos totais.
- Desconto de pedido do site: o checkout ainda não aplica desconto
  (`discount_total = 0`). O cálculo já o considera.
