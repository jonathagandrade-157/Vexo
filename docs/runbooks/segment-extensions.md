# Extensões por segmento varejista (JON-196)

O núcleo do VEXO atende moda, casa, livraria e presentes: produto simples ou
com variação, quantidade inteira, estoque por depósito, PDV, site e canais.
Esta etapa prioriza **uma** extensão e deixa os outros dois segmentos com
roteiro pronto para quando houver piloto pedindo.

| Segmento | Situação | Impacto no núcleo | Prioridade |
| --- | --- | --- | --- |
| Eletrônicos (nº de série, garantia, pós-venda) | **Implementado** nesta etapa | Baixo: tabelas novas ao lado do estoque; a venda só ganha um passo opcional | 1ª |
| Móveis (orçamento → encomenda → entrega agendada) | Roteiro | Médio: o orçamento da JON-194 já existe; falta encomenda sem estoque e agenda de entrega | 2ª |
| Mercado (pesagem, fração, lote e validade) | Roteiro | **Alto**: quantidade inteira está em 17 migrations, no carrinho, no PDV, nos canais e no financeiro | 3ª |

Por que eletrônicos primeiro: era o único dos três que não mexe no tipo da
quantidade nem cria um novo estado de pedido, e é o Perfil B do ensaio
(JON-195). Móveis aproveita 70% do que a JON-194 entregou. Mercado exige
trocar inteiro por decimal em quase todo o núcleo e só deve começar com um
piloto real confirmado.

---

## 1. Eletrônicos — número de série e garantia (implementado)

Migration `20261222350000_serials_warranty.sql` (148ª). Telas em
**Estoque → Números de série e garantia** (`/painel/estoque/series`) e
**Configurar** (`/painel/estoque/series/configurar`). O PDV pede a série das
unidades rastreadas.

### Roteiro de uso

1. **Configurar**: marcar o produto (ex.: secador, celular) para rastrear
   número de série e informar a garantia em meses (0–120). Só dono,
   administrador e gerente (`serials.manage`).
2. **Entrada**: depois de receber a compra, registrar as séries (uma por
   linha). O VEXO recusa mais séries do que unidades físicas, série repetida
   na lista ou já cadastrada. Duas entradas ao mesmo tempo não passam do
   físico (trava no item de estoque).
3. **Venda no PDV**: o item rastreado mostra um campo por unidade; sem todas
   as séries o botão Finalizar fica desabilitado. A venda e o vínculo das
   séries são **uma transação**: série inexistente, já vendida ou de outra
   variação desfaz a venda inteira (estoque intacto). Reenviar a mesma venda
   devolve a mesma venda e não vincula de novo.
4. **Venda do site** (ou venda sem série): aparece em *Vendas sem número de
   série* e recebe a série depois, na mesma tela.
5. **Consulta**: pela série, mostra produto, entrada, venda (com link),
   cliente, prazo da garantia e o histórico completo com quem fez cada passo.
6. **Garantia** (`warranty.operate`, inclui o operador de caixa): abrir o
   atendimento (GAR-000001) com o relato; registrar diagnóstico; resolver
   como **reparado**, **unidade trocada** (só dentro do prazo, com a série da
   unidade nova em estoque e da mesma variação) ou **recusado** (motivo
   obrigatório). Uma unidade tem no máximo um atendimento aberto.
7. **Troca**: a unidade nova sai do estoque (físico e disponível −1,
   movimento `warranty_replacement`), fica vendida ao mesmo cliente com o
   **mesmo prazo** da original; a original fica *defeituosa*.
8. **Fornecedor**: a defeituosa é marcada como devolvida ao fornecedor.
9. **Devolução comum**: depois de registrar a devolução no pós-venda
   (estoque volta), a série volta para *em estoque* — o VEXO não aceita voltar
   a série sem a unidade física.

### Garantias técnicas

- RLS só de leitura (`serials.manage`, `warranty.operate` ou `pos.operate`);
  toda escrita passa por funções `security definer` que conferem loja e
  permissão com `auth.uid()`.
- Série normalizada (maiúsculas, sem espaços) e única por loja e produto.
- Rastreio não pode ser desligado com séries em estoque ou vendidas.
- Itens anteriores ao controle por depósito ganham o saldo de abertura no
  primeiro registro de séries (senão o físico apareceria como zero).
- Lojas isoladas: a série de uma loja não aparece em outra.

### Fora do escopo

- Série em canais de marketplace (o canal não informa a série; fica como
  pendência da venda, igual ao site).
- Ordem de serviço com peças, custo de reparo e prazo de assistência técnica.
- Etiqueta/código de barras da série e leitura em lote na entrada da compra.
- Nota fiscal com série (depende da decisão fiscal — ver `fiscal.md`).

### Reproduzir localmente

```bash
export PGPASSWORD=postgres DATABASE_URL=postgresql://postgres:postgres@localhost:5432/vexo_test RUN_INTEGRATION_TESTS=1
npm run db:test:reset
npx vitest run tests/integration/serials-warranty.test.ts   # 9 cenários
npx vitest run tests/unit/serials-schema.test.ts tests/unit/pos-actions.test.ts
# navegador (Supabase local descartável, E2E_ISOLATED_SUPABASE=1):
npx playwright test tests/e2e/merchant-serials.spec.ts
```

Os cenários de integração cobrem: limite de séries ao físico e entrada
concorrente; venda atômica com série inválida/ausente e reenvio; duas vendas
simultâneas da mesma unidade (só uma passa, estoque baixa uma vez); consulta
com garantia de 12 meses e isolamento entre lojas; troca na garantia,
devolução ao fornecedor e motivo do movimento; fora da garantia e recusa;
venda do site pendente; rastreio não desligável; item legado sem saldo por
depósito.

### Simulação local para os pilotos: produto comum × série (JON-222, etapa 4)

Roda em `tests/integration/serial-vs-quantity-return.test.ts`, com loja
descartável e dados sintéticos. Não substitui o ensaio com o lojista nem o
aparelho físico. A sequência:

1. **Compra:** o mesmo pedido traz 10 cabos (por quantidade) e 2 celulares
   (por série); um único recebimento. O cabo não aceita série.
2. **Venda:** uma venda no PDV leva 3 cabos e os 2 celulares (séries A e B).
   Cabos ficam em 7, celulares em 0.
3. **Devolução:** a cliente devolve 1 celular (R$ 1.500 restituídos). Até a
   peça voltar pelo pós-venda, a série B **não** volta. Depois, só dono ou
   gerente escolhe qual série voltou (B). Uma peça física aceita uma série só:
   a A não pode voltar junto.
4. **Rastreio individual:**
   - A: entrada e venda, ainda com a cliente;
   - B: entrada, venda e devolução, depois revendida a outro cliente (a
     história continua);
   - no estoque: compra, venda, atendimento e revenda, cada um com o seu
     documento.
5. **Cabos:** continuam em 7, sem efeito da devolução do celular.

**Para o piloto:** a devolução comum de um item com série tem **dois
passos**. Primeiro o pós-venda (a peça volta ao estoque), depois *Números de
série*, consulta da série → **Voltou ao estoque (pós-venda)**. Se o segundo passo ficar
para trás, a série aparece como vendida embora a peça esteja na loja. O
saldo continua certo e a série não pode ser vendida. No ensaio, confirmar se
o lojista acha o segundo passo sem ajuda.

---

## 2. Móveis — orçamento, encomenda e entrega agendada (roteiro)

**Critério de aceite**: transformar um orçamento em encomenda com entrega
agendada.

### O que já existe

- Orçamento com validade, cliente, vendedor e conversão única em venda
  (JON-194, `sales_quotes`, `quote_save`).
- Expedição, entrega parcial e retirada (JON-191, `fulfillment.md`).
- Reserva de estoque (`stock_reservations`) e filial de retirada.

### O que falta

1. **Encomenda sem estoque**: hoje a conversão vira venda do PDV e baixa o
   estoque na hora. Móveis vende sob encomenda (fabricação/fornecedor). É
   preciso um pedido com estado *aguardando produto* que não exige saldo e
   reserva quando a compra chega.
2. **Sinal e saldo**: pagamento parcial na encomenda e o restante na entrega
   (título a receber em duas parcelas no financeiro).
3. **Agenda de entrega**: data e janela (manhã/tarde), endereço, equipe ou
   transportadora, capacidade por dia, reagendamento com histórico.
4. **Montagem**: serviço vinculado à entrega (opcional).

### Impacto no núcleo — médio

- Novo estado de pedido (encomendado → recebido → agendado → entregue) que
  não pode quebrar o ciclo atual de site/PDV.
- Financeiro: título parcelado por sinal/saldo.
- Estoque: reserva ligada à compra (JON-186) em vez de ao saldo atual.

### Issues de implementação (quando priorizado)

1. *Encomenda a partir do orçamento*: converter em pedido sem baixa de
   estoque, vínculo opcional com pedido de compra, reserva no recebimento.
2. *Sinal e saldo da encomenda*: dois títulos, saldo cobrado na entrega.
3. *Agenda de entrega*: janela, capacidade diária, reagendamento, tela do dia.
4. *Teste do segmento*: orçamento → encomenda → compra recebida → entrega
   agendada → entregue, com concorrência na capacidade do dia.

---

## 3. Mercado — pesagem, fração, lote e validade (roteiro)

**Critério de aceite**: pesar 0,750 kg e rastrear lote.

### O que falta

1. **Quantidade decimal**: kg com 3 casas. Hoje `quantity integer` aparece
   em 17 migrations (itens do PDV, pedido, carrinho, reservas, movimentos,
   saldos, compras, devoluções, canais, comissões).
2. **Unidade de medida** por produto (un, kg, g, L) e preço por kg.
3. **Balança**: leitura do peso no PDV (manual primeiro; integração com
   balança/etiqueta EAN-13 de peso variável depois).
4. **Lote e validade**: entrada da compra com lote e data; saída por FEFO
   (vence primeiro, sai primeiro); bloqueio de lote vencido; relatório de
   vencimento.

### Impacto no núcleo — alto

- Trocar inteiro por `numeric(12,3)` exige migrar tabelas grandes, revisar
  todas as funções que somam ou comparam quantidade, o arredondamento de
  valores (preço × peso) e os adaptadores de canal (marketplaces só aceitam
  inteiro).
- Lote cria uma dimensão nova no saldo (item × depósito × lote).
- Risco de regressão em moda/casa é o maior dos três: precisa de rodada
  completa de testes em todas as áreas.

### Issues de implementação (quando priorizado)

1. *Unidade de medida e quantidade decimal* — migration de tipo com
   compatibilidade (produtos `un` continuam inteiros), revisão das funções e
   do carrinho.
2. *Venda por peso no PDV* — peso manual, preço por kg, arredondamento.
3. *Lote e validade* — entrada com lote, saldo por lote, FEFO, bloqueio de
   vencido, relatório.
4. *Etiqueta de peso variável* — leitura do EAN-13 da balança.
5. *Teste do segmento* — 0,750 kg vendido, lote rastreado da compra à venda,
   regressão completa de moda e casa.

---

## Pendências e decisões

- Nenhuma destas extensões está em produção: as migrations 148–149 seguem a mesma
  fila de autorização das 133–147 (PR, merge, migration remota, deploy).
- Escolher o próximo segmento depende de piloto real (JON-150).
- Série em marketplace e nota fiscal com série dependem de JON-181 e da
  decisão fiscal.
