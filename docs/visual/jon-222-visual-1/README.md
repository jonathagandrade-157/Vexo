# JON-222 ordem visual 1 — capturas antes/depois

Supabase local descartável, dados sintéticos: quatro produtos com fotos
geradas para o teste (camiseta, tênis, bolsa, caneca), frete fixo
"Correio padrão" (R$ 19,90, até 5 dias úteis) e "Retirada na loja",
checkout pelo WhatsApp, sem categoria e sem banner. Antes = `8ba31d0`
(revisão 4); depois = esta branch. Topo da tela em 360 px (celular) e
1440 px (desktop).

| Tela | Antes | Depois |
| --- | --- | --- |
| Home commerce (`*-commerce-home`) | hero alto, seção "Em breve, categorias por aqui", primeiro produto abaixo da dobra no celular | sem a seção vazia, hero mais baixo no celular e respiro antes de "Destaques da Coleção": o primeiro produto começa na primeira tela |
| Produto commerce (`*-commerce-produto*`) | página escura em uma loja de modelo claro; botão em fonte monoespaçada; nada sobre entrega ou pagamento | página clara como a home; fonte de texto; bloco "Entrega ou retirada" e "Pagamento" com o que a loja cadastrou |
| Carrinho e checkout commerce | escuros, rótulos em monoespaçada; resumo com "Frete: Grátis" antes do CEP; texto de exemplo dos campos quase invisível | claros, fonte de texto; resumo diz "Informe o CEP" e "Total sem frete" até o frete ser conhecido; texto de exemplo legível (4,8:1) e mais claro que o valor digitado |
| Pedido commerce (`*-commerce-pedido`) | página escura, texto e botão do WhatsApp em monoespaçada | página clara como o resto da loja, fonte de texto, botão do WhatsApp com texto escuro legível |
| Fashion (`*-fashion-*`, inclusive carrinho, checkout e pedido) | cabeçalho claro sobre página escura | tudo escuro, cabeçalho incluído; cor da loja ajustada só no texto para ficar legível |
| Loja com cor amarela (`*-amarelo-*`) | botão roxo do VEXO no produto, menu com "Categorias" sem destino | botão na cor da loja com texto escuro; menu sem "Categorias" quando não há categoria |

Prazo de entrega com plural certo ("até 1 dia útil", "até 5 dias úteis")
no produto e no checkout (antes "até 5 dia(s) útil(eis)").

Arquivos: `360-*` e `desktop-*` (desktop reduzido à metade), cada um com
ANTES à esquerda e DEPOIS à direita. Depois = `1daede1` (com a revisão 4b
incorporada).
