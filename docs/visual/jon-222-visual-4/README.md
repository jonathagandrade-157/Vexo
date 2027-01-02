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

## Fechamento — antes (`b022c11`, fim da visual 3) e depois (fim da visual 4)

Mesmo roteiro de captura nos dois builds de produção, no mesmo ambiente local isolado e com o mesmo catálogo sintético. Arquivos em `fechamento/antes/` e `fechamento/depois/`. Telas que não existiam antes (modelos novos, busca aberta no celular, confirmação de modelo) só têm "depois".

| Tela | Antes | Depois |
| --- | --- | --- |
| `360-commerce-categoria` | A categoria abria a página inicial inteira, com a lista lá embaixo. | Página de resultados: título da categoria, "Ver todos os produtos" e fileira de categorias com a atual marcada. |
| `360-commerce-ordem-ancora` | Ao ordenar, a âncora `#produtos` deixava o total e a ordem escondidos sob o cabeçalho fixo. | Página de resultados da busca, com título, "Limpar busca", categorias, total e ordem visíveis. |
| `360-commerce-busca-sem-acento` | "ceramica" não achava "Caneca Cerâmica Verde" e caía na página inicial. | Acha o produto. A busca ignora acentos e maiúsculas (coluna `search_name`, migration 20261225120000). |
| `360-commerce-parametro-repetido` | `?q=a&q=b` derrubava a página ("Ops! Tivemos um problema"). | Usa o primeiro valor e abre normalmente. |
| `360-commerce-inicio` | Sem busca no celular. | Botão de busca no cabeçalho; `360-commerce-busca-aberta` mostra o campo aberto. |
| `1280-commerce-sem-promocao` | Sem produto em promoção, o cabeçalho tinha "Promoções" e a página tinha uma seção vazia. | Nem o link nem a seção aparecem. |
| `1280-{premium,minimal,editorial,fashion}-cor-de-apoio` | Cor secundária `#1E8A4C` salva, mas sem nenhum efeito nesses 4 modelos. | Faixa de 6 px na base do destaque com a cor de apoio. Ela é decorativa, sem texto sobre ela. Loja sem cor de apoio: faixa transparente, página igual à de antes. |
| `1280-aparencia-modelos` | Miniaturas cinza iguais e sem filtro. | Miniatura esquemática de cada modelo nas cores da loja e filtro por segmento. |
| `1280-aparencia-modelo-confirmar` | Clicar num modelo trocava a prévia sem aviso; só "Salvar" no fim da página. | A prévia mostra o modelo com os produtos da loja. Um aviso explica que a loja publicada continua no modelo atual e oferece "Aplicar modelo" ou "Desfazer". |
| `360-cadastro` | Uma tela longa. | Primeira etapa do cadastro em duas etapas. |
| Mercado, Tecnologia e Beleza (`360/390/1280-*-inicio`, `360-*-lista`, `360-*-categoria`, `360-mercado-ofertas`, `1280-beleza-todos-os-produtos`) | Não existiam. | Item A com as correções: busca no celular, quantidade do Mercado, coleções do Beleza contadas no servidor, legenda da capa sobre placa escura (AA), fileiras alinhadas à margem. |

A cor de apoio nos outros 4 modelos não mudou: Commerce (degradê do destaque sem banner), Mercado (fundo do topo), Tecnologia (filete) e Beleza (topo, atalhos e capa sem foto).

Durante esta captura, o botão de busca fechado a 360 px mostrava a lupa e o X ao mesmo tempo. Corrigido em `bde4f58`, e o E2E agora confere um ícone por vez.

## Revisão

Capturas feitas depois dos ajustes da revisão: prévia sem corte, Aparência no celular, cabeçalho agrupado e textos. Mesmo ambiente local isolado e mesmo catálogo sintético. Arquivos em `revisao/`.

| Tela | O que mostra |
| --- | --- |
| `360-{modelo}-busca-fechada` e `360-{modelo}-busca-aberta`, nos 8 modelos | Busca, menu e carrinho juntos à direita, com 44 px cada. Busca fechada mostra só a lupa; aberta, só o X e o campo sob o cabeçalho. Mercado e Tecnologia têm o campo sempre à vista numa linha própria, por isso só uma captura. |
| `360-cadastro-etapa1-erro` e `1280-cadastro-etapa1-erro` | Etapa 1 sem aceitar os termos: o erro aparece junto da caixa. "Continuar" sem ícone de brilho. |
| `360-cadastro-etapa2-erro` e `1280-cadastro-etapa2-erro` | Etapa 2 com CPF/CNPJ inválido: o erro aparece no campo e há um resumo acima do botão. |
| `1280-aparencia-previa` | Prévia no computador com a borda direita dentro do quadro e altura até o fim da tela. Menu com "Sair". |
| `360-aparencia-modelo-tocado` | Depois de tocar no Beleza, o aviso com "Aplicar modelo", "Desfazer" e "Ver prévia" rola para a tela. |
| `360-aparencia-ver-previa` | "Ver prévia" leva à prévia, já no modo Celular, com "Aplicar modelo" e "Desfazer" logo acima. O quadro ocupa a largura útil: na primeira versão desta captura saía com cerca de 90 px. Botões "Computador" e "Celular". |
| `1280-aparencia-previa-celular` | Prévia em Celular no computador: o quadro se ajusta à coluna, como antes. |

As outras telas pedidas na revisão já estão nas seções anteriores:
- Beleza a 360 e a 1280: `360-beleza-inicio` e `1280-beleza-inicio`.
- Resultados com a fileira de categorias: `fechamento/depois/360-commerce-categoria` e `360-commerce-ordem-ancora`.
