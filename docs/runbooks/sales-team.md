# Runbook — clientes, equipe comercial, caixas e filiais (JON-194)

Migration `20261222340000_branches_sales_team.sql` (147ª). Telas:

| Tela | Caminho | Quem usa |
| --- | --- | --- |
| Clientes e histórico | Clientes | ver: `customers.view`; editar: `customers.update` |
| Orçamentos | PDV → Orçamentos | `quotes.operate` (dono, admin, gerente, operador) |
| Retiradas em outra filial | PDV → Retiradas | `pos.operate` na filial de origem/retirada |
| Comissões | PDV → Comissões | equipe: `commissions.view`; vendedor: só o próprio extrato; taxas: `commissions.manage` |
| Filiais e caixas | Configurações → Filiais e caixas | ver: `branches.view`; criar e definir acesso: `branches.manage` |

## Filiais e caixas

- Toda loja ganha, no primeiro uso, a filial **Loja principal** (o depósito
  padrão) com o **Caixa 1**. Lojas que já tinham caixa aberto passam para ele.
- Nova filial cria um depósito com o mesmo nome e o Caixa 1 dela.
- Cada caixa tem no máximo **uma sessão aberta** e fecha sozinho: o esperado
  em dinheiro é só das vendas daquele caixa.
- A venda no balcão tira o físico primeiro do depósito da filial do caixa;
  faltando lá, dos demais.
- Acesso por filial: membro sem filiais marcadas atua em todas; com filiais
  marcadas, só nelas (abrir caixa, vender, orçar, entregar retirada). Dono e
  admin sempre atuam em todas.
- Loja com um caixa só usa o PDV como antes, sem tela de escolha.

## Orçamento

- Congela o preço do dia; não reserva estoque. Validade de 1 a 90 dias.
- Converter gera **uma** venda: a chave da venda é o próprio orçamento.
  Conversões repetidas ou simultâneas devolvem a mesma venda.
- Se o preço de algum item mudou, a conversão é recusada: faça um novo
  orçamento para o cliente aprovar o valor atual.

## Comissão

- Taxa padrão da loja e taxa individual (a individual vence), versionadas: a
  taxa vigente na venda vale para sempre naquela venda.
- A comissão nasce com a venda que tem vendedor (balcão ou orçamento).
- Pós-venda **resolvido** gera ajuste com a mesma taxa sobre a diferença do
  caso: devolução tira, troca por item mais caro soma.
- A comissão é um extrato para pagamento; não lança título no Financeiro.

## Retirada em outra filial

1. Na venda, escolher "Retira em <filial>". O disponível cai na hora e as
   peças ficam **reservadas** (físico = disponível + reservado).
2. Se a filial de retirada já tem as peças, a retirada nasce "Pronto para
   retirar"; senão, "Aguardando transferência".
3. A filial de origem registra o envio (transferência entre depósitos).
4. A filial de retirada entrega com o **código de 6 dígitos** mostrado ao fim
   da venda e o nome de quem retirou. Repetir a entrega não baixa de novo.

## Pós-venda com vários caixas

Troca, devolução e reembolso em dinheiro usam o caixa aberto **por quem
atende**; se a pessoa não abriu nenhum e só há um caixa aberto na loja, usa
esse.

## Pendências e limites conhecidos

- Devolução de uma venda **antes** da retirada em outra filial não cancela a
  reserva sozinha: libere a reserva no Estoque e cancele a retirada
  manualmente (fluxo dedicado fica para uma próxima etapa).
- O histórico do cliente reúne balcão, orçamentos e pedidos do site já
  vinculados a `orders.customer_id`; o checkout online ainda não vincula
  cliente automaticamente.
- A tela Clientes segue o plano (recurso `customers`); cadastrar cliente no
  balcão não depende do plano.
- Aplicar a migration em homologação e produção exige autorização própria.
