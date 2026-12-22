# Runbook — conector de ERP (JON-192)

Migration `20261222320000_erp_connector.sql` (145ª). Tela: **Configurações →
Sistema de gestão (ERP) → Conector e sincronização**.

## O que o lojista vê

- **Registros que precisam de atenção**: falhou (nova tentativa agendada),
  precisa de revisão, parado após 6 tentativas — com motivo em português e
  botão **Reprocessar** (zera as tentativas e envia de novo com a mesma chave).
- **Conciliação de estoque**: saldo VEXO × saldo do ERP × movimentos ainda não
  confirmados, por item vinculado.

## Problemas comuns

| Sintoma | Causa | Ação |
| --- | --- | --- |
| Vários "ERP indisponível" | ERP fora do ar | Nada se perde; o cron tenta de novo. Depois, Reprocessar os parados. |
| "Produto não existe na VEXO" | Item novo no ERP com catálogo da VEXO | Criar o produto com o mesmo SKU e reprocessar, ou passar o catálogo ao ERP. |
| "Correspondência ambígua" | SKU repetido | Corrigir o SKU e reprocessar. |
| "Item sem vínculo com o ERP" | Movimento de item não importado | Importar o catálogo e reprocessar. |
| Diferença na conciliação | Movimentos pendentes ou saldo antigo | "Sincronizar agora" e "Ler saldo oficial". |
| Callback 401 | Segredo trocado ou relógio fora (5 min) | Gerar novo segredo e atualizar no ERP. |

## Pendências para produção (exigem autorização)

1. Escolher o ERP do piloto e obter **conta de teste**; escrever o adaptador e
   rodar o roteiro de `tests/integration/erp-connector.test.ts` contra ela.
2. Aplicar as migrations 133–145 no ambiente de homologação e depois produção.
3. Agendar `/api/cron/sync-erp` em `vercel.json` (deploy).
4. Cancelamento/devolução de venda ainda não é enviado ao ERP.
