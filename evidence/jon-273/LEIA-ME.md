# JON-273: lucro desta venda nos pedidos de marketplace

Código: branch `claude/jon-273-lucro-marketplace` (base: cabeça da PR #34, `59f7204`). Dados sintéticos, Supabase local descartável.

Capturas em 360 e 1280 px (tema claro):
- `lucro-pedido-marketplace-*`: pedido do Mercado Livre com regra (14% + R$ 5,00 + frete R$ 6,00): "Nesta venda sobrou R$ 38,20".
- `lucro-pedido-marketplace-sem-regra-*`: vendido antes de existir regra: R$ 66,00 com o aviso "Sem regra de taxa para este canal" e atalho para Financeiro → Margem (a linha de taxas não aparece, nunca R$ 0,00).
- `lucro-pedido-marketplace-pendente-*`: pedido ainda não pago: "O lucro aparece quando o canal confirmar o pedido como pago."
