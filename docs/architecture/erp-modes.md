# Modos ERP: VEXO principal e ERP conectado (JON-185)

Migration `20261222250000_erp_modes.sql`. Tela: **Configurações → Sistema de
gestão** (`/painel/configuracoes/erp`).

## Modelo

`public.tenant_erp_settings` (uma linha por loja; ausência = nativo):

| Campo | Valores |
| --- | --- |
| `mode` | `native` (padrão) ou `connected` |
| `erp_name` | obrigatório no conectado |
| `authorities` | `{catalog, price, stock, fiscal, finance}` → `vexo` \| `erp` |

Regras no banco (CHECK):
- No modo nativo tudo é `vexo`.
- O modo conectado exige `erp_name` e ao menos um dado `erp`.

Permissões:
- `erp.view`: dono, admin e gerente.
- `erp.manage`: só o dono.

Histórico: `tenant_erp_mode_changes`, mais a auditoria `ERP_MODE_CHANGED`.

## Estoque (único dado com regra ativa nesta etapa)

| | Nativo | Conectado com estoque no ERP |
| --- | --- | --- |
| Saldo oficial | VEXO (`product_inventory`) | ERP |
| Venda (site, PDV, canais) | baixa na VEXO | baixa na VEXO **na hora** (não vende o que não existe) e grava um evento em `erp_stock_events` |
| Confirmação do ERP | recusada (`erp_not_stock_authority`) | `erp_confirm_stock` |

### Contrato do conector (service_role)

1. **Saída.** `erp_pending_stock_events(tenant, limit)` devolve os eventos `{id, product_id, variant_id, delta, created_at}` em ordem. O conector envia cada um ao ERP, usando o `id` do evento como chave idempotente do lado do ERP.
2. **Confirmação.** `erp_confirm_stock(tenant, product, variant, erp_balance, erp_version, absorbed_event_ids[])`:
   - `erp_version` cresce por item (por exemplo o carimbo de alteração do ERP). Uma versão menor ou igual à última devolve `stale` e não muda nada. Isso cobre o ERP repetido e fora de ordem.
   - `absorbed_event_ids` lista os eventos da VEXO que o saldo do ERP já inclui.
   - Saldo local = `erp_balance` + soma dos eventos ainda não absorvidos, nunca abaixo de 0. Uma confirmação que ainda não viu a venda não a desfaz.
   - Aplicar a confirmação não gera evento novo: a transação marca `vexo.erp_apply`.
   - É serializada por item (`FOR UPDATE`): confirmações concorrentes da mesma versão aplicam uma única vez.
3. **Saldo de partida.** `erp_stage_stock_baseline(tenant, [{product_id, variant_id, erp_balance}])` é enviado antes de ligar o modo conectado, para a prévia.

### Troca de modo

- `erp_preview_mode_change(tenant, mode, authorities)` (`erp.manage`) devolve as divergências quando a autoridade do estoque muda.
  - Indo para o ERP: item sem saldo de partida (`missing_erp_balance`) ou com saldo diferente (`different_balance`).
  - Voltando para a VEXO: eventos não confirmados (`unconfirmed_movements`) ou saldo diferente de ERP mais pendentes.
- `erp_change_mode(tenant, mode, authorities, erp_name, resolution)`:
  - Recalcula as divergências com o estoque da loja travado.
  - Com divergência, só segue com `keep_vexo` ou `use_erp`; sem isso dá `P0001 divergences_require_resolution`.
  - `use_erp` com saldo do ERP ausente é recusado.
  - Indo para o ERP, o saldo de partida vira o estado versão 0.
  - Voltando para a VEXO, os pendentes são encerrados (já decididos pela resolução).
  - Uma troca por loja de cada vez (advisory lock).

## Contratos para os módulos seguintes

Cada módulo consulta `authorities` antes de gravar o dado:

| Dado | Quando `erp` | Módulo |
| --- | --- | --- |
| `catalog` | O painel não cria nem edita produto ou variação localmente; o catálogo chega pelo conector | JON-192 |
| `price` | Preço e promoção só pelo conector; o painel mostra o preço "controlado por {ERP}" | JON-192 |
| `stock` | Ativo (acima). Compras, recebimento, inventário, perdas e transferências viram eventos para o ERP em vez de alterar o saldo oficial | JON-186, JON-187 |
| `fiscal` | A VEXO não emite nota; encaminha o pedido ao ERP e guarda a chave retornada | JON-190 |
| `finance` | Contas a pagar e receber e a conciliação vêm do ERP; a VEXO só registra o recebimento do pedido | JON-189 |

Pendências desta etapa:
- Bloquear na interface a edição de catálogo e preço quando forem `erp`. Hoje é só exibição; a regra entra com o conector (JON-192).
- Conector real de um ERP: JON-192, com credenciais próprias.
