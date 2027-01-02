# JON-222 revisão 4 — capturas antes/depois

Supabase local descartável, dados sintéticos (pedido `PED-CANC-…` cancelado
e depois aprovado pelo caminho do webhook; produtos com opção "Cor" sem
variantes e com a única variante inativa). Topo de cada tela, 360 px
(celular) e 1440 px (desktop, reduzida à metade).

| Tela | Antes | Depois |
| --- | --- | --- |
| Resumo do painel | nada indica o pagamento | item "1 pedido cancelado com pagamento recebido" com "Ver pedidos" |
| Lista de pedidos (Cancelados) | só o selo "Cancelado" | marcação "Pago após cancelar" (texto + ícone) e opção "Só pagos após cancelar" (na revisão 4b: "Cancelado com pagamento" e "Só cancelados com pagamento") |
| Pedido | "Cancelado" no topo; "Pago" só na seção de pagamento | aviso no topo: o que aconteceu, o valor e o que fazer |
| Catálogo | card sem aviso | "Sem variantes" / "Variantes inativas" com link para criar ou ativar |
| Edição (sem variantes / inativas) | nenhum aviso | aviso no topo com link para a seção de variações |

Arquivos: `antes-*` e `depois-*`, `360` e `desktop`, numerados 1 a 6.
