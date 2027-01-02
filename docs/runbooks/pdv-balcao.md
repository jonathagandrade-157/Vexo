# PDV de balcão

Venda presencial no painel (`/painel/pdv`) usando o catálogo, as variações e
o estoque da loja. O operador abre o caixa, vende, registra o recebimento,
emite um comprovante **não fiscal** e fecha o caixa conferindo a gaveta.

## Como abrir

1. Entre no painel com um usuário que tenha `pos.operate`. Por padrão, isso
   vale para OWNER, ADMIN, MANAGER e OPERATOR; SUPPORT não tem.
2. Menu **PDV de balcão** → `/painel/pdv`.
3. Sem caixa aberto, a tela pede o **valor inicial** da gaveta (use 0 se não
   houver troco).

| Rota | Conteúdo |
| --- | --- |
| `/painel/pdv` | Abertura de caixa, busca, venda atual, pagamento, resumo do caixa, fechamento e vendas do caixa |
| `/painel/pdv/vendas` | Histórico de vendas (paginado, filtro por caixa) e lista de caixas |
| `/painel/pdv/vendas/[id]` | Comprovante não fiscal, com botão de impressão |
| `/painel/pdv/caixas/[id]` | Relatório de fechamento: esperado, contado, diferença, Pix e cartão |

## Fluxo

1. **Abrir caixa.** Um caixa aberto por loja. O valor inicial vira o
   movimento `opening`.
2. **Localizar produto** por nome (contém), SKU (exato ou contém) ou código
   de barras (exato).
   - Cada variação ativa aparece com preço (promocional quando houver) e
     saldo próprio. Variação sem saldo fica desabilitada, e a inativa não
     aparece.
   - "Estoque não controlado" significa que o item não tem linha em
     `product_inventory`, com a mesma regra do checkout.
   - **Leitor de código de barras:** o código seguido de Enter adiciona 1
     unidade quando há exatamente um resultado exato.
3. **Quantidade.** A tela limita a quantidade ao saldo conhecido e mostra
   o total. O banco revalida tudo.
4. **Pagamento.**
   - **Dinheiro:** o operador informa o valor recebido, e a tela mostra o
     troco ou quanto falta.
   - **Pix ou cartão:** exige marcar "Confirmo que recebi…". A venda grava
     `confirmation = 'manual'`, porque não há integração com maquininha ou
     PSP. Comprovante, histórico e fechamento identificam isso.
5. **Finalizar.** Uma única transação grava a venda (`source = 'pdv'`), os
   itens, o pagamento, o movimento de caixa (só em dinheiro) e a baixa de
   estoque.
   - Produto com número de série (JON-196): o item pede uma série por
     unidade e a venda usa `pos_finalize_sale_serial`, que grava a venda e
     vincula as séries na mesma transação. Ver
     [segment-extensions.md](segment-extensions.md).
6. **Comprovante e histórico.** O link "Ver comprovante" aparece logo após
   a venda, e todas as vendas ficam em `/painel/pdv/vendas`.
   - **Nome da equipe no papel (JON-267).** O comprovante e o orçamento vão
     para o cliente, então nunca mostram e-mail da equipe: aparece
     "Atendimento: <primeiro nome>" ou, sem nome no perfil, "equipe da
     loja". A regra é aplicada na leitura (`customerFacingStaffName`), por
     isso vale também para vendas antigas, em que o PDV gravou o e-mail como
     nome (`private.pos_current_user_name`). Dentro do painel, a lista de
     vendas e o histórico continuam mostrando o que a equipe já via. Teste:
     `tests/e2e/receipt-staff-privacy.spec.ts`.
7. **Fechar caixa.**
   - A tela mostra o esperado na gaveta, o valor contado e a diferença
     (sobra ou falta), com Pix e cartão separados.
   - O fechamento grava esse retrato. Ele é o que aparece depois, mesmo se
     o catálogo mudar.

## Arquitetura

Migration `20261222150000_pdv_balcao.sql` (130ª):

| Objeto | Papel |
| --- | --- |
| `permissions` | `pos.operate` (OWNER, ADMIN, MANAGER, OPERATOR) |
| `products.barcode`, `product_variants.barcode` | Opcionais, únicos por loja quando informados. Editáveis no formulário do produto (produto simples) e na tabela de variantes |
| `pos_cash_sessions` | Caixa. Índice único parcial: um `open` por loja. Retrato do fechamento com CHECK `cash_difference = counted_cash - expected_cash` |
| `pos_sales` | Venda: `source = 'pdv'`, `cash_session_id`, `operator_id` (`auth.uid()`) e `operator_name` (cópia do perfil). `unique (tenant_id, idempotency_key)` e `request_hash` |
| `pos_sale_items` | Cópia de nome, variação, SKU e preço. `product_id`/`variant_id` com `on delete set null`, como `order_items` |
| `pos_sale_payments` | Um por venda: `method` (cash/pix/card), `received_amount`, `change_amount`, `confirmation` |
| `pos_cash_movements` | Valor com sinal: `opening` e `sale` (líquido da venda em dinheiro). **Esperado = soma dos movimentos** |

Funções (security definer, executáveis só por `authenticated`). Todas
checam `private.has_permission(tenant, 'pos.operate')` e se a loja não
está suspensa ou excluída:

- `pos_open_cash_session(tenant, valor)`
- `pos_search_catalog(tenant, termo)`: escapa `%` e `_`, até 40 linhas.
- `pos_finalize_sale(tenant, caixa, chave, itens, método, recebido, total_esperado)`
- `pos_cash_session_summary(tenant, caixa)`: fonte única do esperado. Com
  o caixa fechado, devolve o retrato gravado.
- `pos_close_cash_session(tenant, caixa, contado, observação)`

As tabelas só têm SELECT via RLS para quem tem `pos.operate` na loja.
INSERT, UPDATE e DELETE diretos são negados. As Server Actions
(`features/pos/actions.ts`) usam o cliente da sessão do usuário, nunca
service role.

### Garantias da finalização

- **Atomicidade.** Venda, itens, pagamento, movimento e baixa ficam na
  mesma transação. Qualquer falha desfaz tudo.
- **Idempotência.**
  - A tela gera uma chave por conteúdo de venda; mudar itens ou pagamento
    gera outra.
  - A função faz `pg_advisory_xact_lock` pela chave e, se a venda já
    existe, devolve a mesma venda com `replayed = true`, sem nova baixa.
  - A mesma chave com outro conteúdo (outro `request_hash`) é recusada.
  - Clique duplo, repetição após timeout e duas abas recebem a mesma venda.
- **Concorrência de estoque.** Usa o mesmo `UPDATE … WHERE stock_quantity
  >= qtd` de `create_order_from_cart`, na mesma ordem canônica de
  travamento. Duas vendas pela última unidade: uma conclui e a outra
  recebe "Estoque insuficiente", sem deixar rastro. O CHECK
  `stock_quantity >= 0` continua como segunda camada.
- **Caixa.**
  - A venda trava a linha do caixa (`FOR UPDATE`). Nenhuma venda entra
    depois do fechamento, e o fechamento não calcula o esperado no meio de
    uma venda.
  - Uma repetição de venda já gravada continua devolvendo a venda mesmo
    com o caixa fechado.
- **Preço.** É sempre recalculado no banco. `p_expected_total` precisa
  bater com o recalculado, senão a venda é desfeita ("O preço de algum item
  mudou").

### O que não mudou

`orders`, `order_items`, `create_order_from_cart`, `checkout_cart_secure`,
`update_order_status`, Mercado Pago e e-mails ficaram intocados. Por que
não usar `orders`:

- exige e-mail, telefone e endereço do comprador;
- aceita só as origens `vexo_checkout`/`whatsapp`;
- o ciclo de status, a cobrança e o e-mail não se aplicam ao balcão.

O teste de integração confirma que checkout online e PDV baixam o mesmo
estoque sem interferência.

## Validação

| Cenário | Onde foi validado |
| --- | --- |
| Abre com R$ 100, venda de R$ 80 em dinheiro recebendo R$ 100 (troco R$ 20), venda de R$ 50 em Pix, esperado R$ 180 | Integração (Postgres) e navegador |
| 10 camisetas pretas M, vende 1 e repete: saldo 9, uma venda, G igual | Integração (sequencial e em paralelo) |
| Clique duplo no botão Finalizar | Navegador (uma venda, uma baixa) e integração |
| Duas vendas simultâneas pela última unidade | Integração (conexões independentes) |
| Isolamento entre lojas (funções, RLS, busca, chave reaproveitada) | Integração |
| Caixa fechado: não vende, não fecha de novo, um caixa aberto por loja | Integração (no navegador: após o fechamento o PDV volta a pedir abertura) |
| Permissões (SUPPORT, não membro, anon, escrita direta) | Integração |
| Busca por nome, SKU e código de barras | Integração; no navegador, nome, variação com saldo e código de barras + Enter |

No navegador (Supabase local descartável, build de produção), o teste do
PDV passou 6/6: desktop, Pixel 7 e 360 px, duas repetições cada. Os 30
testes de checkout online e de painel (`isolated-commerce.spec.ts`)
continuaram passando nos 3 tamanhos.

Arquivos: `tests/integration/pdv-balcao.test.ts`,
`tests/unit/pos-schema.test.ts`, `tests/unit/pos-actions.test.ts` e
`tests/e2e/merchant-pdv.spec.ts`. O teste de navegador roda no job isolado
da CI (`npm run test:e2e:supabase`).

## Limitações e pendências

- **Sangria e suprimento** não existiam no VEXO e não foram criados. O
  modelo de movimentos já suporta valores com sinal: basta acrescentar os
  tipos e a tela.
- Um pagamento por venda: sem pagamento dividido, desconto ou acréscimo.
- Sem cancelamento ou estorno de venda de PDV nem troca. A venda é
  `completed` e imutável. Um estorno deve devolver o estoque uma única
  vez, com chave própria.
- Um caixa por loja: sem múltiplos terminais simultâneos.
- Pix e cartão são **registro manual**: sem integração com maquininha,
  TEF ou PSP.
- **Sem documento fiscal** (NFC-e/SAT). O comprovante diz "não tem valor
  fiscal".
- Se a resposta da venda se perder e o operador **alterar** a venda antes
  de repetir, a nova tentativa usa outra chave. A tela orienta a repetir
  sem alterar.
- Produto com variações: o código de barras fica na variação. O campo do
  formulário do produto vale para produto simples.

## Referências externas (BAAS)

Não há referência à BAAS no repositório, no histórico do git nem nos
repositórios acessíveis a esta sessão. Nada dela foi reaproveitado. Se a
BAAS tiver fluxos de caixa, sangria/suprimento ou fiscal a reaproveitar,
isso depende de acesso a essa base.
