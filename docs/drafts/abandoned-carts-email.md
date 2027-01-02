# Carrinho abandonado: e-mail automático (rascunho, desligado)

Estado: **só desenho e rascunho. Nada aqui envia e-mail.** O recurso entregue na K5 é o lembrete manual pelo WhatsApp.
O envio automático depende da configuração do Resend da plataforma, que está pendente com o dono.

## O que já existe e será reaproveitado

- Tabela `public.abandoned_carts` (rascunho `supabase/migrations/20270102133000_abandoned_carts.sql`): e-mail, aceite com data e versão, itens, total, `reminded_at`.
- Links assinados (`lib/security/cart-resume-token.ts`): retomada (7 dias) e exclusão (30 dias). O e-mail usa os mesmos links da mensagem do WhatsApp.
- Regra de "abandonado" (1 hora sem pedido) em `features/abandoned-carts/core.ts` (`cartStatus`).
- Chave do plano `abandoned_cart_recovery`. O envio automático terá chave própria (`abandoned_cart_email`), para o master ligar e desligar separado do lembrete manual.

## Desenho

1. **Quem entra na fila**: linha com `contact_email` preenchido, `consent_at` não nulo, `order_id` nulo, `reminded_at` nulo, status "abandonado" (mais de 1 hora parada) e menos de 7 dias de idade.
2. **Quando**: uma rota de cron (`/api/cron/abandoned-cart-emails`, mesmo Bearer `CRON_SECRET` da rota de conciliação) a cada 15 minutos.
3. **Quantos**: um único e-mail por carrinho. Sem sequência, sem segundo lembrete. `reminded_at` é gravado antes do envio (reserva) e desfeito se o envio falhar de forma definitiva.
4. **Teto**: no máximo N e-mails por loja por hora (valor inicial sugerido: 30), para uma loja com erro de configuração não virar fonte de spam.
5. **Conteúdo** (texto puro e HTML simples, remetente da plataforma com o nome da loja):
   - assunto: "Você deixou itens no carrinho da {loja}";
   - corpo: lista de itens (nome e quantidade, sem preço), botão "Voltar ao meu carrinho" (link de retomada), que mostra preço e estoque de hoje;
   - rodapé obrigatório: por que o cliente recebeu, o link "Apagar meus dados" (link de exclusão) e o nome da loja.
6. **Descadastro**: o link de exclusão apaga o contato e o registro. Sem ele o e-mail não sai.
7. **Quem liga**: o lojista, por loja, numa opção da própria tela "Carrinhos abandonados" (desligada por padrão), só se o plano tiver a chave e a plataforma tiver o envio configurado. Sem Resend configurado a opção aparece desativada com a explicação.
8. **Master**: a chave `abandoned_cart_email` na matriz de planos; ficha da loja mostra "E-mail automático: ligado/desligado" e a contagem de envios (só números, nunca o contato).

## Rascunho do que falta (não aplicado)

- Coluna `email_sent_at timestamptz` e `email_status text` em `abandoned_carts` (ou reaproveitar `reminded_at` com uma coluna `reminded_via`).
- Tabela ou coluna de ajuste por loja: `tenant_settings.abandoned_cart_email_enabled boolean not null default false`.
- RPC `abandoned_cart_email_claim(p_limit int)` só para `service_role`, com `for update skip locked`, que devolve as linhas a enviar já reservadas.
- Teste com o stub do Resend (como o e-mail do comprador): envia uma vez, respeita o teto, não envia sem aceite, sem e-mail, já pedido, já lembrado, plano sem a chave, loja com a opção desligada.

## Antes de ligar

- O dono configura o Resend da plataforma (domínio remetente verificado). Isso é credencial e DNS: decisão do dono, não do executor.
- Texto legal do rodapé revisado pelo dono.
- Migration aplicada em produção com GO do dono, antes do código que a usa.
