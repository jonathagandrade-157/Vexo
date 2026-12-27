# JON-222 Vendas 1 — cupom de desconto (capturas)

Dados sintéticos, laboratório local descartável. Geradas pelo teste
`tests/e2e/coupons.spec.ts` ("capturas 360, 390 e 1280") em 360, 390 e 1280 px.

| Tela | Arquivos |
| --- | --- |
| Carrinho com erro ("Cupom inválido. Confira o código.") | `cupom/cupom-carrinho-erro-{360,390,1280}.png` |
| Carrinho com cupom aplicado (Desconto (CÓDIGO) e novo total) | `cupom/cupom-carrinho-ok-{360,390,1280}.png` |
| Checkout com a linha de desconto e o cupom no resumo | `cupom/cupom-checkout-{360,390,1280}.png` |
| Painel: lista com usos, pagos e aguardando pagamento | `cupom/cupom-painel-{360,390,1280}.png` |

Capturas extras ("capturas extras", mesmo arquivo de teste), com códigos curtos
como numa loja real (VERAO10, FRETEGRATIS):

| Tela | Arquivos |
| --- | --- |
| Painel no tema escuro, com "Link do cupom" aberto (destino, link e "Copiar link"); cartões não esticam quando o vizinho abre; aviso no cupom de frete grátis quando não há frete para zerar | `cupom/cupom-painel-escuro-{390,1280}.png` |
| "Novo cupom" aberto com erros (12,345 e "cem"), tema escuro | `cupom/cupom-novo-erros-escuro-{390,1280}.png` |
| Painel sem cupons (estado vazio) | `cupom/cupom-vazio-{390,1280}.png` |
| Faixa "Cupom VERAO10 guardado" ao abrir o link, no produto | `cupom/cupom-link-faixa-360.png` |
| Cupom guardado abaixo do mínimo: aviso neutro "Faltam R$ 80,00 em produtos para usar o cupom VERAO10." | `cupom/cupom-aviso-360.png` |
| Carrinho com VERAO10 aplicado | `cupom/cupom-carrinho-verao10-360.png` |
| Carrinho em 360 px com o campo aberto e o teclado (tela de 360 × 400) | `cupom/cupom-carrinho-teclado-360.png` |

No painel em 360 e 390, a barra de navegação inferior é fixa e aparece no
meio da captura de página inteira; na tela ela fica no rodapé. Os códigos
sintéticos têm 16 caracteres e quebram em linha; códigos reais costumam ser
curtos (ver as capturas extras). Com o teclado aberto, o teste confere que o
campo e o botão "Aplicar" ficam dentro da área visível. Os campos de data do
painel aparecem como mm/dd/yyyy porque o navegador do teste está em inglês;
num navegador em português aparecem como dd/mm/aaaa.

## Frete grátis, opção A (só texto)

Cupom de frete grátis abaixo do mínimo, em loja que cobra frete pelo site:
"Faltam R$ X em produtos para ganhar frete grátis com o cupom CÓDIGO." O
preço não muda: o frete grátis continua decidido pelo cupom no checkout.
Sem promessa quando o cupom é recusado por outro motivo (vencido, esgotado,
limite) ou quando a loja só tem retirada. Cupom comum mantém "Faltam R$ X em
produtos para usar o cupom CÓDIGO." Regra em
`features/coupons/cart-coupon-view.ts`, com testes em
`tests/unit/cart-coupon-view.test.ts` (valor exato, um centavo abaixo, cupom
comum, só retirada, outras recusas) e em `tests/e2e/coupons.spec.ts`.
