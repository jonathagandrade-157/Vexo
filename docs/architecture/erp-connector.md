# Conector de ERP (JON-192)

Migration `20261222320000_erp_connector.sql`. Código em `lib/erp/` (contrato,
worker, callback, ERP simulado, repositório de servidor), painel em
**Configurações → Sistema de gestão (ERP) → Conector e sincronização**.

## Contrato do provedor (`lib/erp/types.ts`)

| Operação | Entrada | Saída | Erros |
| --- | --- | --- | --- |
| `listCatalog()` | — | itens com `external_id`, nome, SKU, preço, `version` e variações (`external_id`, SKU, atributos) | transporte |
| `postSale(doc)` | documento com `key` (idempotência), origem site/PDV, itens por `external_id`, `moves_stock:false` | `externalId`, `duplicate` | transporte, recusa |
| `pushStockEvent(e)` | `event_id`, `external_id`, `delta` | aceito | transporte, recusa |
| `getBalances(ids)` | `external_id`s vinculados | saldo, `version`, eventos já absorvidos | transporte |

`ErpTransportError` (indisponível, resposta perdida) → nova tentativa com a
mesma chave; `ErpRejectedError` → revisão, com o motivo exibido no registro.

## Garantias

- **Idempotência**: cada venda/movimento/item de catálogo tem chave única por
  conexão; o adaptador real precisa repassá-la ao ERP (ou consultar por ela
  antes de reenviar) para que uma resposta perdida não gere dois pedidos.
- **Sem baixa dupla**: a venda vai sem movimentar estoque; o estoque chega ao
  ERP pelos movimentos (outbox do JON-185). Um adaptador cujo ERP baixe
  estoque ao incluir o pedido precisa desligar essa baixa — é o principal risco
  de compatibilidade a validar.
- **Autoridade**: com catálogo/preço do ERP, triggers recusam edição local
  desses campos (imagem e campos de vitrine continuam livres). Com estoque do
  ERP, o saldo oficial (versão crescente) recalcula o local = saldo ERP +
  movimentos ainda não absorvidos.
- **Isolamento**: tudo amarrado à conexão de uma loja; o painel só lê por RLS
  (`erp.view`), ações exigem `erp.manage`; as funções do worker são só do
  `service_role`; o segredo do callback fica em `private` (o painel não lê).
- **Concorrência**: `for update skip locked` + lease de 2 min; uma tentativa
  antiga que termina depois de outra é descartada (`stale`).

## Callback

`POST /api/webhooks/erp/{connectionId}` com `x-vexo-erp-timestamp`,
`x-vexo-erp-event-id` e `x-vexo-erp-signature` = HMAC-SHA256 hex de
`"{timestamp}.{corpo}"`. Tipos: `stock.changed`, `catalog.changed`,
`sale.accepted`. Conexão inexistente e assinatura errada: 401 igual; pausada:
409; repetido: `duplicate`. Limite de 256 KB e por IP.

## ERP do piloto (candidato: Omie)

A escolha depende da demanda dos pilotos. Capacidades da Omie conferidas **só
no catálogo de operações** do MCP oficial (sem listar dados de empresa):

| Necessidade | Operação Omie | Situação |
| --- | --- | --- |
| Importar catálogo | `geral/produtos:ListarProdutos` / `ListarProdutosResumido` | existe (leitura) |
| Variações | `produtos/variacao:ListarVariacoes`, `geral/prodcaract:ListarCaractProduto` | existe (leitura) |
| Saldo oficial | `estoque/consulta:ListarPosEstoque` | existe (leitura) |
| Extrato do item | `estoque/consulta:MovimentoEstoque` | existe (leitura) |
| Enviar venda | `produtos/pedido:IncluirPedido` / `produtos/pedidovenda:AdicionarPedido` | existe (escrita) |
| Movimento de estoque | serviço `estoque/ajuste` | listagem existe; inclusão a confirmar |
| Venda sem baixar estoque | parâmetros gerais (reserva de estoque dos pedidos) | a confirmar em conta de teste |
| Chave de idempotência / callback | — | a confirmar na documentação e em conta de teste |

Nenhuma chamada de escrita foi feita. Compatibilidade só será declarada depois
de rodar o mesmo roteiro do teste de integração numa conta de teste.
