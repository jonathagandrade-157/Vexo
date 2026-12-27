# JON-222 Comprador 1: "Meus pedidos"

Capturas locais (loja e pedidos sintéticos, Supabase descartável em
loopback, Resend falso). Larguras de 360 px e 1280 px, escala 1. Geradas
pelo navegador do E2E local; a falha da lista foi provocada tirando por um
instante a permissão de `buyer_orders_page` no banco descartável.

| Tela | 360 px | 1280 px |
| --- | --- | --- |
| E-mail | `meus-pedidos-360-1-email.png` | `meus-pedidos-1280-1-email.png` |
| Código (espera de 60 s para pedir outro) | `meus-pedidos-360-2-codigo.png` | `meus-pedidos-1280-2-codigo.png` |
| Código errado (a espera continua) | `meus-pedidos-360-3-codigo-erro.png` | `meus-pedidos-1280-3-codigo-erro.png` |
| Lista (foco do teclado visível) | `meus-pedidos-360-4-lista.png` | `meus-pedidos-1280-4-lista.png` |
| Lista vazia | `meus-pedidos-360-5-lista-vazia.png` | `meus-pedidos-1280-5-lista-vazia.png` |
| Falha ao carregar a lista | `meus-pedidos-360-6-lista-erro.png` | `meus-pedidos-1280-6-lista-erro.png` |

## Revisão (B1 a B7)

- **B1:** página e ações usam a mesma regra de loja
  (`features/buyer-orders/store.ts`): loja pronta ou bloqueada por cobrança.
- **B2:** "Usar outro e-mail" volta ao passo do e-mail já preenchido, sem
  chamar o servidor.
- **B3:** "Pedir um novo código" usa `formNoValidate` (o campo do código vazio
  não impede) e mostra um aviso quando o código novo é pedido. A espera de
  60 s entre pedidos é conferida no servidor (por navegador e e-mail, fora da
  cota do e-mail), e a tela conta o tempo; um código errado não zera a espera.
- **B4:**
  - o cookie do navegador é reaproveitado (só renova o prazo);
  - ordem dos limites: o IP primeiro (10 em 15 minutos sem verificação, teto
    de 30 por hora); IP recusado para ali, sem contar nada do e-mail;
  - o e-mail continua com 3 em 15 minutos e só é contado depois do IP
    liberado ou do Turnstile resolvido;
  - envio do código com `after()`; a tela diz que o código chega em instantes
    se houver pedidos;
  - vencido, travado e inválido dão a mesma resposta;
  - `TURNSTILE_SECRET_KEY` está em `.env.example` e no runbook de publicação,
    com o comportamento sem a chave;
  - no domínio próprio, o redirecionamento e a paginação usam `/meus-pedidos`
    (rota incluída na lista do proxy).
- **B5:** anel de foco na cor da loja em campos, botões, cartões e links;
  "Meus pedidos" no rodapé com pelo menos 44 px de altura.
- **B6:** página além da última leva à última.
- **B7:** comentário solto removido de `actions.ts`.
