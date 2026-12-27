# Painel do lojista: fontes (JON-222 visual 5, parte D)

Menus, botões e rótulos do painel (`font-label`) passam de JetBrains Mono
para Inter, como a loja já fazia. A monoespaçada fica só em códigos:
código do cupom, número do pedido, número de série e código de retirada
(`font-mono`).

- Regra em `app/globals.css` (`:root:has([data-panel]) .font-label`),
  com `data-panel` no layout do painel. O `:has` cobre também diálogos e
  menus que abrem fora da árvore do painel. O Master não muda.
- `tests/e2e/panel-fonts.spec.ts` confere a fonte calculada (menu e botão
  em Inter, código do cupom e número do pedido em JetBrains Mono) e a
  ausência de rolagem lateral a 360 px em início, pedidos, produtos e
  cupons.

Capturas com dados sintéticos, ambiente local: `antes-*` (1ce8270) e
`depois-*`, telas início, pedidos, produtos e cupons, a 360 e 1280 px, nos
temas claro e escuro. Nenhuma tela teve rolagem lateral, antes ou depois
(largura da página menos a da janela = 0 nas 32 capturas). Com Inter os
rótulos ficam mais estreitos; nenhum texto passou a quebrar em mais linhas.
