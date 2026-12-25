# JON-222 — ordem visual 4

Capturas feitas no ambiente local isolado, com dados sintéticos e as fotos geradas das ordens anteriores. Os outros produtos da loja de teste ficaram ocultos durante a captura. Formato PNG RGB, sem redução de cores.

## Item A — três modelos novos (só "depois": não existiam antes)

| Modelo | Arquivos | O que mostrar |
| --- | --- | --- |
| Mercado | `360/390/1280-mercado-inicio.png`, `360-mercado-lista.png`, `1280-mercado-busca.png`, `360-mercado-busca-vazia.png` | Faixa curta com o nome na cor de apoio. Categorias em fileira no celular e coluna fixa no computador. Ofertas que deslizam. Card compacto com quantidade (− 1 +) e "Adicionar". |
| Tecnologia | `360/390/1280-tecnologia-inicio.png`, `360-tecnologia-lista.png`, `1280-tecnologia-busca.png`, `360-tecnologia-busca-vazia.png` | Totais reais (produtos e disponíveis). Filete na cor de apoio. Categorias em abas. Card horizontal no celular, grade densa no computador. Preço grande, desconto calculado do preço real e "Em estoque"/"Esgotado". |
| Beleza | `360/390/1280-beleza-inicio.png`, `360-beleza-lista.png`, `1280-beleza-busca.png`, `360-beleza-busca-vazia.png` | Cada categoria é uma coleção, com foto real da loja (último produto da categoria com foto) e fileira que desliza. Atalhos para as coleções na cor de apoio. Sem foto, a capa usa a cor de apoio. |

"Tênis Corrida Leve" e "Caneca Esmaltada" estão sem foto de propósito, e a Caneca Esmaltada está esgotada.

Loja vazia, produto sem foto e uma categoria só estão cobertos em `tests/unit/storefront-templates.test.ts`. A estrutura a 360/390/1280, os alvos de 44 px, o contraste AA e a quantidade do Mercado indo para o carrinho estão em `tests/e2e/storefront-new-templates.spec.ts`.
