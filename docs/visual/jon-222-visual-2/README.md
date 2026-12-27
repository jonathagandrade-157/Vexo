# JON-222 ordem visual 2 — capturas antes/depois

Antes = `3de91bd` (candidata aceita). Depois = ponta de
`claude/jon-222-visual-2`. Loja local descartável, fotos sintéticas
geradas para a captura, sem banner e sem categoria. Desktop 1280×720,
celular 360×800 e 390×844.

| Captura | Antes | Depois |
| --- | --- | --- |
| `360-*-vitrine`, `1280-*-vitrine` (fashion, editorial, premium, minimal, commerce) | sem banner, hero de 420–480 px vazio; no fashion metade da primeira tela preta | hero compacto com nome, descrição e botão; a 360×800 foto e preço do primeiro produto inteiros (commerce: uma coluna, o produto começa na primeira tela); a 1280×720 a primeira fileira aparece em mais da metade |
| `1280-fashion-ofertas` | "Sale Season" | "Temporada de ofertas" (editorial: "Ofertas exclusivas"; aba do checkout: "Finalizar compra") |
| `1280-*-checkout-fim-do-formulario` (claro, escuro, amarelo) | no fim do formulário a coluna direita fica vazia | resumo e botão acompanham a rolagem abaixo do cabeçalho, com miniatura em cada linha |
| `360-*-checkout-topo`, `390-commerce-checkout-topo` | o comprador preenche tudo sem ver o que compra nem quanto custa | resumo recolhido no topo: "Resumo do pedido", quantidade de itens, rótulo ("Total sem frete" antes do CEP) e total |
| `360-premium-vitrine`, `360-premium-checkout-topo`, `1280-premium-checkout-fim-do-formulario` | Premium no celular empilha marca, menu e carrinho (cerca de 190 px) e o cabeçalho fixo cobre o nome da loja, o botão do hero e o título "Finalizar compra" | cabeçalho em uma linha (nome longo truncado, menu e carrinho com 44 px); o cabeçalho é sticky e a página começa abaixo dele em todos os modelos |
| `1280-editorial-vitrine`, `1280-minimal-vitrine` | lupa da busca sobre o texto | lupa ao lado do texto |
| `360-commerce-checkout-resumo-aberto` | — | aberto ao toque: itens com miniatura |
| `360-commerce-checkout-depois-do-cep` | — | o total do topo muda com o frete e o rótulo vira "Total" |

Com banner (não capturado: a loja de teste não tem imagem de banner), os
modelos mantêm a altura e o respiro de antes; o E2E
`storefront-hero.spec.ts` confere a altura com banner.
