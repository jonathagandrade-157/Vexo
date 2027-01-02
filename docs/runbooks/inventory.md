# Inventário, reservas, perdas e transferências (JON-187)

Migration `20261222270000_inventory_control.sql`. Tela: **Estoque** (`/painel/estoque`).

## Os três números
| Número | De onde vem | Quem usa |
| --- | --- | --- |
| **Físico** | soma de `stock_location_balances` (por depósito) | contagem, transferência, avaria |
| **Reservado** | `stock_reservations` ativas | separação para cliente, vitrine, conserto |
| **Disponível** | `product_inventory.stock_quantity` = físico − reservado | site, PDV, canais (fila de publicação existente) |

Nenhum fluxo de venda mudou: tudo continua baixando o disponível.

Como o físico acompanha as mudanças externas:
- O gatilho `private.inventory_external_change` repassa ao físico toda mudança externa no disponível: venda, cancelamento, compra ou edição do produto.
- Uma entrada vai para o depósito padrão.
- Uma saída sai do padrão e, depois, dos demais.

## Depósitos
- **Estoque central** nasce sozinho no primeiro toque de cada loja, com o saldo que o item já tinha (movimento `opening_balance`).
- Um depósito só pode ser desativado se estiver vazio.

## Operações
Cada operação tem chave idempotente por loja (`inventory_operations`). Reenviar a mesma chave devolve `duplicate` e não repete o movimento.

| Operação | Físico | Disponível | Permissão |
| --- | --- | --- | --- |
| Reservar | = | − | `inventory.manage` |
| Liberar reserva | = | + | `inventory.manage` |
| Reserva concluída (peça saiu) | − | = | `inventory.manage` |
| Perda ou avaria (com descrição) | − no depósito | − | `inventory.manage` |
| Transferência | − origem, + destino | = | `inventory.manage` |
| Ajuste por contagem aprovada | ± diferença | ± diferença | contar: `inventory.count`; aprovar: `inventory.manage` |

- **Avaria ou perda:** não consome peças reservadas; é preciso liberar a reserva antes.
- **Permissões:** o operador só conta; dono, admin e gerente fazem tudo.
- **ERP conectado:** quando o sistema de gestão controla o estoque (JON-185), as operações daqui são recusadas com `erp_controls_stock`; a leitura continua liberada.

## Contagem (celular ou leitor)
1. Abrir uma contagem para um depósito.
2. Ler o código de barras ou o SKU:
   - o leitor USB ou Bluetooth digita o código e envia Enter;
   - no celular, digita-se o código;
   - cada leitura soma a quantidade informada.
3. O saldo do sistema fica oculto durante a contagem.
4. Cada linha guarda o saldo do depósito no momento em que o item foi contado pela primeira vez.
5. Encerrar e enviar para revisão; a tela mostra as divergências.
6. Um gerente aprova ou recusa:
   - aprovar aplica só **contado − saldo da contagem**, então uma venda feita entre a contagem e a aprovação continua valendo;
   - recusar não muda nada.
7. A trilha fica em `stock_counts` e `stock_count_lines` (com `applied_delta`), em `inventory_movements` e na auditoria (`STOCK_COUNT_APPROVED` ou `STOCK_COUNT_REJECTED`).

## Explicação ao lojista
Todo movimento fica em `inventory_movements` com motivo, depósito, delta de físico e delta de disponível. A tela do item mostra "O que mudou e por quê" com o texto de `MOVEMENT_EXPLANATIONS`.

## Pendências
- Venda direto de um depósito específico (filial vendendo o próprio saldo) depende da JON-194 (multiloja).
- Câmera do celular lendo o código de barras: hoje entra digitado ou pelo leitor.
