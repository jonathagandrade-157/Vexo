# JON-222 visual 5, parte D: Pedidos (selos, "Ver detalhe") e loja suspensa

Dados sintéticos, laboratório local. Antes: `../fontes-painel/depois-pedidos-*.png` (commit 673bdd6).

| Arquivo | O que mostra |
|---|---|
| `depois-pedidos-selos-1280-claro.png` / `-escuro.png` | Os 6 status e as 2 origens; a tabela cabe em 1280 sem rolar e "Ver detalhe" fica à vista, em Inter. |
| `depois-pedidos-selos-360-claro.png` / `-escuro.png` | Celular: cartões (a tabela é só a partir de 768). |
| `depois-loja-suspensa-{360,1280}-{claro,escuro}.png` | Loja suspensa: o que acontece (clientes não compram, painel fechado, dados guardados), sem "fale com o suporte" sem canal. |

Contraste dos selos medido no navegador (`tests/e2e/orders-table.spec.ts`): todos >= 4,5:1 nos dois temas.
Antes, no claro, "Em preparação" (amber-400 sobre bege) e "WhatsApp" (purple-400 sobre lilás) ficavam bem abaixo disso.
