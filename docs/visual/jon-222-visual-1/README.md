# JON-222 ordem visual 1 — capturas antes/depois

Supabase local descartável, dados sintéticos: quatro produtos com fotos
geradas para o teste (camiseta, tênis, bolsa, caneca), frete fixo
"Correio padrão" (R$ 19,90, até 5 dias úteis) e "Retirada na loja",
checkout pelo WhatsApp, sem categoria e sem banner. Antes = `8ba31d0`
(revisão 4); depois = esta branch. Topo da tela em 360 px (celular) e
1440 px (desktop).

| Tela | Antes | Depois |
| --- | --- | --- |
| Home commerce (`*-commerce-home`) | hero alto, seção "Em breve, categorias por aqui", primeiro produto abaixo da dobra no celular | sem a seção vazia, hero mais baixo no celular: o primeiro produto começa na primeira tela |
| Produto commerce (`*-commerce-produto*`) | página escura em uma loja de modelo claro; botão em fonte monoespaçada; nada sobre entrega ou pagamento | página clara como a home; fonte de texto; bloco "Entrega ou retirada" e "Pagamento" com o que a loja cadastrou |
| Carrinho e checkout commerce | escuros, rótulos em monoespaçada | claros, fonte de texto |
| Fashion (`*-fashion-*`) | cabeçalho claro sobre página escura | tudo escuro, cabeçalho incluído; cor da loja ajustada só no texto para ficar legível |
| Loja com cor amarela (`*-amarelo-*`) | botão roxo do VEXO no produto, menu com "Categorias" sem destino | botão na cor da loja com texto escuro; menu sem "Categorias" quando não há categoria |

Arquivos: `360-*` e `desktop-*`, cada um com ANTES à esquerda e DEPOIS à
direita.
