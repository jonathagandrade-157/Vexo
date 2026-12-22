# Ensaio dos dois pilotos de varejo (JON-195)

Dois perfis de lojista, categorias diferentes, mesma jornada de ponta a ponta.
O ensaio local roda com dados sintéticos, sem rede e sem produção. **Piloto
com lojista real só depois da autorização da JON-150** (lojistas, termos,
acompanhamento, critérios de pausa e sucesso aprovados antes do uso real).

| Perfil | Modo | Categorias e produtos do ensaio |
| --- | --- | --- |
| A — VEXO como ERP principal | nativo | livro sem variação; garrafa térmica por capacidade (500 ml / 1 L) |
| B — ERP externo preservado | conectado (catálogo, preço e estoque no ERP; fiscal e financeiro na VEXO) | cabo HDMI sem variação; secador por voltagem (127 V / 220 V) |

As categorias valem só para o ensaio. No piloto real, escolher conforme os
lojistas disponíveis, mantendo um produto simples e um com atributo opcional
em cada loja.

## Como reproduzir

Banco local descartável (mesmo do restante da suíte de integração):

```bash
export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/vexo_test RUN_INTEGRATION_TESTS=1
npm run db:test:reset
PILOT_REPORT=/tmp/pilot.json npx vitest run tests/integration/pilot-rehearsal.test.ts
```

O arquivo `PILOT_REPORT` (opcional) recebe o resultado em JSON, com métricas e
passos de cada perfil. A jornada por tela já tem testes de navegador por
módulo (`tests/e2e/merchant-*.spec.ts`, três tamanhos de tela).

## Jornada e onde fica cada passo

| # | Passo | Tela | Perfil A | Perfil B |
| --- | --- | --- | --- | --- |
| 1 | Conectar o ERP, importar o catálogo e adotar o saldo | Configurações → ERP | — | catálogo vinculado sem duplicar; saldo do ERP adotado com decisão explícita (`use_erp`) |
| 2 | Compra parcial | Compras | 4 de 8 garrafas 500 ml | 3 de 6 secadores 220 V; o recebimento vira movimento enviado ao ERP |
| 3 | Inventário | Estoque → Inventário | 1 livro a menos; operador conta, dono aprova | **bloqueado de propósito**: a contagem é feita no ERP |
| 4 | Publicação no canal | Canais de venda | Mercado Livre, 3 anúncios | Shopee, 3 anúncios |
| 5 | Vendas | PDV, site e canal | uma de cada | uma de cada |
| 6 | Troca | PDV → Pós-venda | 500 ml → 1 L, diferença de R$ 20 em dinheiro | 127 V → 220 V, sem diferença |
| 7 | Expedição | Expedição | leitura, volume, etiqueta, despacho | idem |
| 8 | Sincronização | automática (cron do ERP) | — | documentos recebidos uma vez; saldo oficial igual ao local |
| 9 | Fechamento do caixa | PDV → Fechar caixa | contado igual ao esperado | idem |
| 10 | Repasse | Financeiro → Importar repasse | previsto R$ 62,80, recebido R$ 62,00 | previsto R$ 28, recebido R$ 28 |
| 11 | Margem | Financeiro → Margem | livro R$ 30; garrafa no ML R$ 27,80 | 2 linhas sem custo |
| 12 | Isolamento e permissões | — | uma loja não lê a outra; operador não aprova nem configura | idem |

## Métricas do piloto

Medir em cada piloto autorizado (o ensaio já mede o equivalente local):

| Métrica | Como medir no piloto | Ensaio A | Ensaio B |
| --- | --- | --- | --- |
| Tempo até a primeira venda | do aceite do convite à primeira venda registrada (relógio do acompanhamento) | 7 passos de configuração | 10 passos de configuração |
| Divergência de saldo | itens com físico ≠ disponível + reservado; anúncios com quantidade ≠ VEXO; itens com saldo do ERP ≠ local ou com pendência | 0 / 0 / — | 0 / 0 / 0 |
| Diferença de repasse | previsto pela regra do canal − recebido no arquivo | R$ 0,80 (rastreada) | R$ 0,00 |
| Diferença de caixa | contado − esperado no fechamento | R$ 0,00 | R$ 0,00 |
| Linhas sem custo | vendas sem custo médio na margem | 0 | 2 |
| Evidência da jornada | capturas por tela, SHA da versão, protocolo de cada passo | relatório JSON | relatório JSON |

O tempo em milissegundos do ensaio só serve para comparar execuções; o
número que importa no piloto é o de passos e o tempo humano do lojista.

## Lacunas por perfil

Registradas sem prometer funcionalidade em desenvolvimento.

**Os dois perfis**

- Cada linha de repasse de marketplace cai em "diferença" e precisa ser
  resolvida à mão como tarifa, mesmo quando o recebido bate com a regra do
  canal. O título a receber nasce pelo valor bruto do pedido; a margem já
  calcula o previsto líquido. Impacto: uma ação manual por pedido de
  marketplace.
- Venda para retirada em outra filial devolvida antes da retirada não libera a
  reserva sozinha (ver `sales-team.md`).

**Perfil B — ERP externo**

- Inventário fica no ERP (a VEXO bloqueia a contagem de propósito e recebe o
  saldo novo na sincronização).
- O catálogo importado do ERP não traz custo médio; a margem mostra "sem
  custo" até o lojista informar uma vez na tela Margem.
- Só existe o ERP simulado. Nenhum ERP real foi declarado compatível: falta
  conta de teste (ver `erp-connector.md`). O cron do ERP não está agendado.

## GO/NO-GO

| Item | Decisão | Condição |
| --- | --- | --- |
| Perfil A — VEXO como ERP | **GO para piloto acompanhado**, depois do release | migrations 133–148 aplicadas em homologação e produção com autorização; JON-150 aprovada; repasse resolvido à mão no início |
| Perfil B — ERP externo | **NO-GO com ERP real**; GO só para ensaio | conta de teste de um ERP real, adaptador homologado, cron agendado e custo inicial informado |
| Mercado Livre, Shopee, TikTok Shop | **NO-GO para uso real** | homologação por canal (JON-181) em contas de teste |
| Fiscal | **NO-GO** | decisão fiscal e emissor homologado (`fiscal.md`) |
| PDV, compras, estoque, pós-venda, expedição, financeiro, margem | **GO** no ensaio | evidência acima; repetir no ambiente de homologação antes do piloto |

Não declarar o VEXO pronto com base só neste ensaio: o piloto real é que
confirma tempo humano, uso das telas e repasse com arquivo verdadeiro.
