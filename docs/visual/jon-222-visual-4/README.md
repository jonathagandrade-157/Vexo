# JON-222 — ordem visual 4

Capturas feitas no ambiente local isolado, com dados sintéticos e as fotos geradas das ordens anteriores. Os outros produtos da loja de teste ficaram ocultos durante a captura. Formato PNG RGB, sem redução de cores.

## Item A — três modelos novos (só "depois": não existiam antes)

| Modelo | Arquivos | O que mostrar |
| --- | --- | --- |
| Mercado | `360/390/1280-mercado-inicio.png`, `360-mercado-lista.png`, `1280-mercado-busca.png`, `360-mercado-busca-vazia.png` | Faixa curta com o nome na cor de apoio. Categorias em fileira no celular e coluna fixa no computador. Ofertas que deslizam. Card compacto com quantidade (− 1 +) e "Adicionar". |
| Tecnologia | `360/390/1280-tecnologia-inicio.png`, `360-tecnologia-lista.png`, `1280-tecnologia-busca.png`, `360-tecnologia-busca-vazia.png` | Total real de produtos da loja (desde o item D, contado no banco). Filete na cor de apoio. Categorias em abas. Card horizontal no celular, grade densa no computador. Preço grande, desconto calculado do preço real e "Em estoque"/"Esgotado". |
| Beleza | `360/390/1280-beleza-inicio.png`, `360-beleza-lista.png`, `1280-beleza-busca.png`, `360-beleza-busca-vazia.png` | Cada categoria é uma coleção, com foto real da loja (último produto da categoria com foto) e fileira que desliza. Atalhos para as coleções na cor de apoio. Sem foto, a capa usa a cor de apoio. |

"Tênis Corrida Leve" e "Caneca Esmaltada" estão sem foto de propósito, e a Caneca Esmaltada está esgotada.

Loja vazia, produto sem foto e uma categoria só estão cobertos em `tests/unit/storefront-templates.test.ts`. A estrutura a 360/390/1280, os alvos de 44 px, o contraste AA e a quantidade do Mercado indo para o carrinho estão em `tests/e2e/storefront-new-templates.spec.ts`.

## Item D — lista paginada no servidor (24 por página)

Medido localmente com 1.204 produtos ativos sintéticos (o teto de linhas da API local é 1.000), modelo Commerce, 1280 px, build de produção.

| Página | HTML antes | HTML depois | Cards antes → depois | Total mostrado antes → depois | Carregamento antes → depois |
| --- | --- | --- | --- | --- | --- |
| Início | 5,8 MB | 287 KB | 1.142 → 48 (24 da lista + 24 ofertas) | "1000 produtos" → "1.204 produtos" | 1,65 s → 0,37 s |
| Menor preço | 5,8 MB | 290 KB | 1.142 → 48 | "1000" → "1.204" | 1,40 s → 0,17 s |
| Busca "sintético" | 5,0 MB | 152 KB | 996 → 24 | "996" → "1.200" (os 1.200 que casam) | 1,15 s → 0,15 s |

Antes, a página trazia o catálogo inteiro e a API cortava em 1.000 linhas: o total era falso, a busca não achava produtos depois do corte e a ordem por preço valia só para os 1.000 primeiros. Agora busca, categoria e ordem valem para o catálogo inteiro antes do corte de 24. A ordem por preço usa o preço cobrado (`products.effective_price`, migration 20261225110000).
