# JON-222 Vendas 1 — cupom de desconto (capturas)

Dados sintéticos, laboratório local descartável. Geradas pelo teste
`tests/e2e/coupons.spec.ts` ("capturas 360, 390 e 1280") em 360, 390 e 1280 px.

| Tela | Arquivos |
| --- | --- |
| Carrinho com erro ("Cupom inválido. Confira o código.") | `cupom/cupom-carrinho-erro-{360,390,1280}.png` |
| Carrinho com cupom aplicado (Desconto (CÓDIGO) e novo total) | `cupom/cupom-carrinho-ok-{360,390,1280}.png` |
| Checkout com a linha de desconto e o cupom no resumo | `cupom/cupom-checkout-{360,390,1280}.png` |
| Painel: lista com usos, pagos e aguardando pagamento | `cupom/cupom-painel-{360,390,1280}.png` |

No painel em 360 e 390, a barra de navegação inferior é fixa e aparece no
meio da captura de página inteira; na tela ela fica no rodapé. Os códigos
sintéticos têm 16 caracteres e quebram em linha; códigos reais costumam ser curtos.
