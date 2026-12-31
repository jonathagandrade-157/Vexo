# Movimento sóbrio

Trechos de `motion.md` (upstream, MIT), mais as regras da JON-266 (que vencem).

- **Hover** em botões, cartões e links, em cor e preenchimento: o botão muda o preenchimento, o cartão linkado muda a borda e o título, o link de texto desenha a linha, a seta se move. Nada levanta e nada projeta sombra: cor e preenchimento em 100 a 400 ms.
- Uma foto pode crescer dentro da moldura (1,02 a 1,06) só onde a foto é o link; o toque comprime para 0,97.
- Imagens que aparecem entram quietas: opacidade de 0 a 1 com 14 px de subida, uma vez, com ease-out. Sem recorte, sem escala, sem parallax.
- Nunca esconder conteúdo com uma animação guiada pela rolagem; o estado final em repouso, com movimento reduzido, tem de estar completo e na ordem de leitura.
- Só o Only Seller (JON-266, vence o upstream): 120–200 ms para toque e estado; até 250 ms para gaveta e diálogo; sair mais rápido que entrar; nada acima de 300 ms em ação frequente; ação repetida não anima; tudo interrompível; `prefers-reduced-motion` troca por instantâneo; durações e curvas só pelos tokens `--dur-*` e `--ease-*`.
