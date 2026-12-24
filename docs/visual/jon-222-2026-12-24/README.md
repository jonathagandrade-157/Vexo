# Capturas visuais — JON-222, 24/12/2026

Código da candidata `ea8da78` (build de produção local), Supabase local
descartável, **somente dados sintéticos** (loja "Loja E2E", produto
"Produto comprador …", e-mails `@example.test`). Nenhuma tela foi alterada.
Telas a 360 × 800 e 1440 × 900, escala 2. Tempos medidos em loopback com o
servidor já aquecido, do `goto` até a rede ficar ociosa: servem para
comparar as telas entre si, **não** representam a rede de um cliente.

| Tela | 360 px | Desktop | Tempo 360 / desktop | Clareza | Velocidade | Aparência no celular | Confiança |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Vitrine | [360](360-1-vitrine.png) | [desktop](desktop-1-vitrine.png) | 0,8 s / 0,7 s | 3 | 4 | 3 | 2 |
| Produto | [360](360-2-produto.png) | [desktop](desktop-2-produto.png) | 0,6 s / 0,6 s | 3 | 4 | 4 | 2 |
| Checkout | [360](360-3-checkout.png) | [desktop](desktop-3-checkout.png) | 0,5 s / 0,4 s | 4 | 5 | 4 | 3 |
| Painel | [360](360-4-painel.png) | [desktop](desktop-4-painel.png) | 1,1 s / 1,7 s | 4 | 3 | 4 | 4 |
| PDV | [360](360-5-pdv.png) | [desktop](desktop-5-pdv.png) | 1,0 s / 1,4 s | 4 | 4 | 3 | 4 |
| Master | [360](360-6-master.png) | [desktop](desktop-6-master.png) | 1,2 s / 1,1 s | 4 | 4 | 3 | 4 |

Notas de 1 a 5. Base de cada nota:

- **Vitrine.** No celular o hero ocupa a primeira tela inteira só com nome
  e botão; o primeiro produto aparece depois de rolar. O comprador vê o
  texto interno "Em breve, categorias por aqui." Sem foto, os cards ficam
  cinza com "Sem foto": os dados sintéticos não têm imagens, mas loja nova
  real começa assim.
- **Produto.** Cabeçalho claro sobre corpo escuro na mesma loja, enquanto
  a vitrine é clara: parece outro site. Não há descrição, prazo, troca nem
  forma de pagamento perto do preço. O botão "Adicionar ao carrinho" fica
  visível na primeira tela a 360 px.
- **Checkout.** Blocos claros e opções de pagamento grandes. A frase "a
  entrega será combinada diretamente com o vendedor" é honesta, mas sem
  prazo nem custo. No desktop a coluna da direita fica vazia nessa altura
  da página.
- **Painel.** O card de vendas por canal é claro e os estados zerados são
  legíveis. É a tela mais lenta medida (1,7 s no desktop). O rodapé do card
  em fonte monoespaçada é mais difícil de ler.
- **PDV.** O estado "caixa fechado" e a ação "Abrir caixa" são claros, e o
  aviso "sem valor fiscal" é explícito. A 360 px, cinco botões
  secundários empurram a ação principal para baixo.
- **Master.** Indicadores claros, com destaque para lojas pendentes. A 360
  px é um card por linha, uma lista longa. "Receita recorrente: Em breve".

Em todas as telas, a fonte monoespaçada em menus, botões e rótulos destoa
dos títulos e pesa em textos longos. O avatar mostra só "0"/"O", sem nome.

Para telas novas, a referência visual (21st.dev, Pinterest) não foi
consultada nesta sessão: esses hosts não estão liberados aqui.
