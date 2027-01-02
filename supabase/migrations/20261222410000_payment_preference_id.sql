-- =====================================================================
-- Preference do Mercado Pago em coluna própria (JON-222, "Pagar agora")
-- =====================================================================
-- attach_payment_preference grava o id da preference em
-- payments.external_id, mas apply_payment_update (webhook e conciliação)
-- sobrescreve external_id com o id do PAGAMENTO. Depois de uma recusa, ou de
-- um pendente já notificado, o link da cobrança se perdia e o "Pagar agora"
-- não conseguia reabrir a mesma preference.
--
-- Aditiva: nova coluna preference_id, gravada só por
-- attach_payment_preference e nunca alterada pelo webhook. external_id
-- continua sendo gravado como antes (compatibilidade). create_payment_for_order
-- não muda: o "on conflict do update" dela não lista preference_id, então uma
-- nova chamada para o mesmo pedido (reenvio do checkout) mantém a preference.
--
-- Linhas antigas ficam com preference_id nulo: não há como saber com
-- segurança se external_id ainda é a preference. A aplicação tenta
-- external_id só conferindo external_reference no gateway e, se não bater,
-- orienta o cliente a falar com a loja.
--
-- Rollback: recriar attach_payment_preference a partir de
-- 20260817220043_payment_checkout_functions.sql e
-- `alter table public.payments drop column preference_id`.

alter table public.payments
  add column preference_id text check (preference_id is null or char_length(preference_id) between 1 and 128);

comment on column public.payments.preference_id is
  'Id da preference de checkout criada para o pedido. Gravado só por attach_payment_preference; o webhook nunca o altera (external_id passa a ser o id do pagamento).';

create or replace function public.attach_payment_preference(p_tenant_id uuid, p_order_id uuid, p_external_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.payments
  set external_id = p_external_id,
      preference_id = p_external_id
  where order_id = p_order_id and tenant_id = p_tenant_id;

  if not found then
    raise exception 'payment not found for this order' using errcode = 'P0002';
  end if;
end;
$$;
