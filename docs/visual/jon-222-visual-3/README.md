# JON-222 ordem visual 3 — capturas antes/depois

Antes = `4995e33` (ponta validada da visual 2). Depois = ponta de
`claude/jon-222-visual-3`. Loja local descartável, fotos sintéticas
geradas para a captura (a bolsa tem 3 fotos: a original, espelhada e um
recorte), sem banner, cores padrão. Desktop 1280×720, celular 360×800 e
390×844. Produto principal: em promoção (R$ 189,00 → R$ 159,00), com
descrição, na categoria "Coleção Outono", com 3 outros produtos na mesma
categoria.

| Captura | Antes | Depois |
| --- | --- | --- |
| `360-*-produto`, `390-*-produto` (5 modelos) | "Voltar para a loja", foto e miniaturas embaixo; preço riscado sem dizer quanto economiza; descrição em texto corrido | caminho Início > Categoria > Produto; carrossel deslizável com contador "1 / 3"; "Economize R$ 30,00 (16%)" só porque a promoção é real |
| `360-commerce-produto-rolado` | ao rolar, o botão de comprar some | barra fixa embaixo com nome, preço e "Adicionar" (aparece só depois que o botão principal sai da tela por cima); "Da mesma categoria" com os produtos ao lado, sem o atual e sem esgotados |
| `1280-commerce-produto` | foto e miniaturas embaixo | igual, com caminho, economia, descrição e entrega em blocos recolhíveis nativos; a coluna de compra acompanha a rolagem |
| `1280-premium-produto` | igual ao commerce | foto grande (3/5) e texto centralizado |
| `1280-minimal-produto` | igual ao commerce | carrossel com contador também no computador, com botões de anterior/próxima |
| `1280-editorial-produto` | igual ao commerce | foto larga (paisagem) e descrição em destaque, em letra grande, na largura toda abaixo; preço e botão na primeira tela |
| `1280-fashion-produto` | igual ao commerce | fotos duas a duas lado a lado |
| `1280-commerce-produto-opcoes` | "Preto" esgotado parecia selecionável e só avisava depois do clique | "Preto" riscado, tracejado e desativado ("Preto (esgotado)" para leitor de tela); "Branco" disponível |
| `360-commerce-lista`, `1280-commerce-lista` | commerce com uma coluna no celular; sem total nem ordenação | duas colunas no celular (como os outros modelos); "9 produtos" e "Ordenar por" acima da lista |
| `1280-aparencia-formatos` | só "Modelos" | "Formatos prontos": filtro por segmento e 50 combinações dos 5 modelos com cores; "Ver na prévia" muda só a prévia, "Aplicar formato" pede confirmação |

Não capturado, coberto por E2E: produto com 1 foto (ocupa a largura, sem
contador), sem JavaScript (carrossel desliza, blocos abrem, "Ordenar"
vira botão), dados estruturados e imagem de compartilhamento
(`tests/e2e/product-page.spec.ts`), "Desfazer" do formato e permissão
(`tests/e2e/appearance-formats.spec.ts`, `merchant-permissions.spec.ts`).

`1280-aparencia-formatos.png` foi refeita na visual 4 em cores fiéis: a versão anterior tinha sido reduzida a 125 cores e as amostras dos formatos saíam quase cinza (o navegador sempre mostrou a cor certa; o E2E de Aparência agora confere a cor calculada de Ateliê e Passarela).
