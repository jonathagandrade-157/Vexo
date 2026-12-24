# Expedição, entrega parcial e retirada na loja (JON-191)

Migration `20261222310000_fulfillment.sql` (144ª). Tela: **Painel → Expedição**
(`/painel/expedicao`). Permissão `fulfillment.operate` (Dono, Admin, Gerente,
Operador); quem tem `orders.view` vê os volumes no pedido.

## Fluxo

1. **Fila.** Pedidos do site pagos ou em preparo e pedidos de marketplace pagos
   com a baixa de estoque aplicada, agrupados por canal.
2. **Separar.** Abre a expedição com uma linha por produto/variação (SKU e
   código de barras do cadastro). O pedido do site vai para *Em preparo*.
3. **Volume.** Crie volumes de *envio* ou de *retirada na loja* (retirada só
   para pedidos do site). Leia cada peça (código de barras ou SKU; Enter envia).
   - código que não é do pedido → erro na tela e evento `scan_error`;
   - unidade além do pedido → erro ("todas as N unidades já foram separadas");
   - leitura por engano → "Tirar 1" enquanto o volume está aberto.
4. **Fechar (conferido).** Envio: informe transportadora e rastreio, imprima a
   etiqueta de conferência, despache, e depois confirme a entrega. Retirada:
   gera um código de 6 dígitos; na entrega, confira o código dito pelo cliente
   e registre quem retirou.
5. **Pedido.** Quando tudo saiu (despachado ou retirado), o pedido do site vai
   para *Enviado*; quando todos os volumes foram entregues, *Entregue*. Cada
   passo aparece no histórico do pedido.

## Garantias

- **Estoque.** A venda já reservou e baixou o estoque (checkout do site e
  importação de marketplace). A expedição só consome essa reserva: nenhum passo
  da expedição altera `product_inventory`.
- **Idempotência.** Leitura, criação de volume, fechamento, despacho, retirada e
  entrega levam uma chave; repetir com a mesma chave devolve `duplicate`.
  Despachar ou retirar um volume que já saiu também devolve `duplicate`, nunca
  um segundo evento.
- **Concorrência.** A expedição é travada (`for update`) em cada operação: duas
  leituras simultâneas da última unidade resultam em uma aceita e uma recusada.
- **Cancelamento.** Pedido com volume despachado ou retirado não pode ser
  cancelado (o cancelamento devolveria ao estoque o que já saiu); use o
  pós-venda. Antes disso, cancelar o pedido cancela os volumes abertos.
- **Isolamento.** RLS por loja; RPCs exigem `fulfillment.operate` e loja ativa.

## Fora do escopo desta etapa

- Compra de etiqueta e rastreio automático na transportadora (o código vem da
  etiqueta comprada fora). Integração exige contrato e credenciais próprias.
- Sincronizar despacho com o marketplace (Mercado Livre, Shopee, TikTok): os
  canais seguem com o envio pela plataforma; a expedição registra o volume
  localmente.

## Reproduzir localmente

```bash
export PGPASSWORD=postgres DATABASE_URL=postgresql://postgres:postgres@localhost:5432/vexo_test RUN_INTEGRATION_TESTS=1
npm run db:test:reset && npx vitest run tests/integration/fulfillment.test.ts
npx vitest run tests/unit/fulfillment-schema.test.ts
node tests/e2e/run-pdv-local.mjs tests/e2e/merchant-fulfillment.spec.ts   # Supabase local descartável
```
