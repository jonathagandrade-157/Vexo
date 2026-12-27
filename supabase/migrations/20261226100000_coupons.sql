-- JON-222 Vendas 1 — cupom de desconto. Migration aditiva: tabelas novas,
-- colunas novas anuláveis/com default em orders, funções novas e uma troca
-- de CHECK que só relaxa a regra antiga.
--
-- Troca do CHECK `discount_total = 0`: a regra antiga vira
-- `0 <= discount_total <= subtotal`. Todo pedido existente (desconto 0)
-- já satisfaz a nova, então ela é criada NOT VALID e validada em seguida,
-- sem reescrever a tabela. `orders_total_matches_components`
-- (total = subtotal + frete - desconto) continua igual e passa a valer
-- de verdade para o desconto.
--
-- Ordem de publicação: banco ANTES do código. O código atual chama
-- `checkout_cart_secure` (18 parâmetros), que continua existindo e agora
-- só delega para `checkout_cart_secure_v2` sem cupom: o comportamento
-- antigo não muda. O código novo chama a v2. Se o código fosse primeiro,
-- a chamada à v2 falharia (função inexistente) e o checkout pararia.
--
-- Frete grátis: o frete cobrado vira 0 e o valor que o cliente deixou de
-- pagar fica em `orders.coupon_shipping_discount` (informativo). Assim o
-- desconto nunca passa do subtotal, o total enviado ao gateway é o que o
-- cliente paga e a margem enxerga frete cobrado 0 (a loja absorve o frete).
--
-- Única função existente reescrita: private.tenant_access_status. O corpo
-- passa para private.tenant_commercial_status (sem a checagem de membro) e
-- a função antiga só checa membro e delega: mesmo resultado para todos os
-- chamadores. O checkout (service_role) usa o cálculo sem membro, então
-- painel e checkout aceitam cupom nos mesmos estados de assinatura.
--
-- Usos presos: não existe cancelamento automático de pedido pendente, e o
-- uso não é liberado por prazo (o pagamento pode chegar depois). O painel
-- separa pagos de aguardando pagamento e a loja pode ampliar o limite.

-- ---------------------------------------------------------------------
-- Permissões
-- ---------------------------------------------------------------------

insert into public.permissions (key, group_name, description) values
  ('coupons.view', 'coupons', 'Ver cupons, usos e vendas com cupom'),
  ('coupons.manage', 'coupons', 'Criar, alterar limites, pausar e reativar cupons');

with role_permission_pairs (role_key, permission_key) as (
  values
    ('OWNER', 'coupons.view'), ('OWNER', 'coupons.manage'),
    ('ADMIN', 'coupons.view'), ('ADMIN', 'coupons.manage'),
    ('MANAGER', 'coupons.view'), ('MANAGER', 'coupons.manage')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from role_permission_pairs rp
join public.roles r on r.key = rp.role_key
join public.permissions p on p.key = rp.permission_key;

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------

-- O código fica gravado já normalizado (maiúsculas, sem espaços nas
-- pontas): a busca é sempre por igualdade exata, o que torna o cupom
-- insensível a maiúsculas sem índice funcional.
create table public.coupons (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9_-]{2,29}$'),
  kind text not null check (kind in ('percent', 'fixed', 'free_shipping')),
  percent_off numeric(5, 2),
  amount_off numeric(10, 2),
  min_subtotal numeric(10, 2) not null default 0 check (min_subtotal >= 0),
  starts_at timestamptz,
  ends_at timestamptz,
  usage_limit integer check (usage_limit is null or usage_limit > 0),
  per_customer_limit integer check (per_customer_limit is null or per_customer_limit > 0),
  status text not null default 'active' check (status in ('active', 'paused')),
  -- Usos reservados (pedido criado e não cancelado sem pagamento).
  uses_count integer not null default 0,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint coupons_tenant_code_key unique (tenant_id, code),
  constraint coupons_tenant_id_id_key unique (tenant_id, id),
  constraint coupons_kind_values check (
    (kind = 'percent' and percent_off > 0 and percent_off <= 100 and amount_off is null)
    or (kind = 'fixed' and amount_off > 0 and percent_off is null)
    or (kind = 'free_shipping' and percent_off is null and amount_off is null)
  ),
  constraint coupons_period check (starts_at is null or ends_at is null or ends_at > starts_at),
  constraint coupons_uses_within_limit check (uses_count >= 0 and (usage_limit is null or uses_count <= usage_limit))
);

create trigger set_updated_at before update on public.coupons
  for each row execute function private.set_updated_at();

create table public.coupon_redemptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  coupon_id uuid not null,
  order_id uuid not null unique references public.orders(id) on delete cascade,
  customer_email text not null,
  discount_amount numeric(10, 2) not null default 0 check (discount_amount >= 0),
  shipping_discount numeric(10, 2) not null default 0 check (shipping_discount >= 0),
  status text not null default 'reserved' check (status in ('reserved', 'released')),
  created_at timestamptz not null default now(),
  released_at timestamptz,
  constraint coupon_redemptions_coupon_fk foreign key (tenant_id, coupon_id) references public.coupons(tenant_id, id),
  constraint coupon_redemptions_released_at check ((status = 'released') = (released_at is not null))
);

create index coupon_redemptions_customer_idx on public.coupon_redemptions (coupon_id, customer_email) where status = 'reserved';
create index coupon_redemptions_tenant_idx on public.coupon_redemptions (tenant_id, created_at desc);

alter table public.orders
  add column coupon_id uuid,
  add column coupon_code text,
  add column coupon_shipping_discount numeric(10, 2) not null default 0;

alter table public.orders
  add constraint orders_coupon_fk foreign key (tenant_id, coupon_id) references public.coupons(tenant_id, id),
  add constraint orders_coupon_shipping_discount_check check (coupon_shipping_discount >= 0),
  add constraint orders_coupon_consistency check ((coupon_id is null) = (coupon_code is null));

create index orders_coupon_idx on public.orders (tenant_id, coupon_id) where coupon_id is not null;

-- Cupom escolhido no carrinho, gravado só pelo servidor (ação com limite de
-- tentativas) no carrinho do próprio visitante. A prévia do carrinho e do
-- checkout relê daqui, sem passar pelo limitador: quem não tem o carrinho
-- não consegue gravar, então isso não abre um caminho para adivinhar
-- códigos. A palavra final continua sendo a do checkout.
alter table public.carts
  add column coupon_code text check (coupon_code is null or coupon_code ~ '^[A-Z0-9][A-Z0-9_-]{2,29}$');

alter table public.orders drop constraint orders_discount_total_check;
alter table public.orders
  add constraint orders_discount_total_range check (discount_total >= 0 and discount_total <= subtotal) not valid;
alter table public.orders validate constraint orders_discount_total_range;

-- Leitura no painel com coupons.view; escrita só pelas funções abaixo.
do $$
declare
  t text;
begin
  foreach t in array array['coupons', 'coupon_redemptions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy "tenant staff can select" on public.%I for select to authenticated
      using (private.has_permission(tenant_id, 'coupons.view') or private.is_platform_admin())$p$, t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------
-- Regra do cupom (fonte única: prévia e checkout usam a mesma função)
-- ---------------------------------------------------------------------

create function private.coupon_normalize(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select upper(btrim(coalesce(p_code, '')));
$$;

-- O plano libera cupom para a loja? `private.tenant_has_feature` só
-- responde a membros da loja; o checkout roda como service_role, então
-- aqui a mesma junção plano → recursos é lida sem a checagem de membro.
-- Loja com cobrança bloqueada já tem a vitrine fechada antes de chegar aqui.
-- Estado comercial da loja SEM a checagem de membro: o mesmo cálculo de
-- private.tenant_access_status (que agora só acrescenta a checagem e
-- delega para cá, com comportamento idêntico). O checkout roda como
-- service_role, que não é membro da loja; o cupom precisa da MESMA regra
-- do painel, ou uma loja com cobrança pendente (past_due → ACTIVE)
-- criaria o cupom e o comprador o veria "inválido", e um trial vencido
-- (trialing com trial expirado → EXPIRED) aceitaria cupom no checkout.
create function private.tenant_commercial_status(p_tenant_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tenant public.tenants;
  v_sub public.subscriptions;
  v_trial public.trial_records;
begin
  select * into v_tenant from public.tenants where id = p_tenant_id;
  if v_tenant.id is null then
    return 'CANCELLED';
  end if;

  if v_tenant.status in ('suspended', 'deleted') then
    return 'SUSPENDED';
  end if;

  select * into v_trial from public.trial_records where tenant_id = p_tenant_id;

  select * into v_sub from public.subscriptions where tenant_id = p_tenant_id;
  if v_sub.id is not null then
    if v_sub.status = 'trialing' then
      if v_trial.id is not null then
        if v_trial.status = 'converted' then
          return 'ACTIVE';
        end if;
        if v_trial.status = 'active' and v_trial.ends_at > now() then
          return 'TRIALING';
        end if;
        return 'EXPIRED';
      end if;
      -- Subscription 'trialing' sem nenhum trial_records associado
      -- (fora do fluxo normal da Etapa 3/16) — usa o espelho em
      -- subscriptions.trial_end, se houver; sem nenhuma data, mantém o
      -- status declarado pela própria subscription.
      if v_sub.trial_end is not null and v_sub.trial_end <= now() then
        return 'EXPIRED';
      end if;
      return 'TRIALING';
    end if;

    return case v_sub.status
      when 'active' then 'ACTIVE'
      -- past_due: cobrança pendente, mas ainda não bloqueado
      -- automaticamente (prompt §9/§30: "não implementar cobrança/
      -- bloqueio automático" nesta etapa) — tratado como ACTIVE até uma
      -- etapa futura decidir a política de carência.
      when 'past_due' then 'ACTIVE'
      when 'suspended' then 'SUSPENDED'
      else 'CANCELLED' -- cancelled, expired
    end;
  end if;

  -- Sem subscription ainda: cai para trial_records (Etapa 3, intocada).
  if v_trial.id is not null then
    if v_trial.status = 'converted' then
      return 'ACTIVE';
    end if;
    if v_trial.status = 'active' and v_trial.ends_at > now() then
      return 'TRIALING';
    end if;
    return 'EXPIRED';
  end if;

  -- Nem subscription nem trial_records: nenhuma relação comercial
  -- conhecida — resposta conservadora (fail-closed), nunca presume
  -- acesso que nunca foi concedido.
  return 'EXPIRED';
end;
$$;
revoke all on function private.tenant_commercial_status(uuid) from public, anon, authenticated;

create or replace function private.tenant_access_status(p_tenant_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (private.is_tenant_member(p_tenant_id) or private.is_platform_admin()) then
    return 'CANCELLED';
  end if;
  return private.tenant_commercial_status(p_tenant_id);
end;
$$;

-- Plano com o recurso 'coupons' e loja com acesso (ACTIVE ou TRIALING),
-- exatamente como private.tenant_has_feature, sem exigir membro.
create function private.coupon_plan_allows(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.tenant_commercial_status(p_tenant_id) in ('ACTIVE', 'TRIALING')
     and exists (
       select 1
       from public.subscriptions s
       join public.plan_features pf on pf.plan_id = s.plan_id
       join public.features f on f.id = pf.feature_id
       where s.tenant_id = p_tenant_id
         and f.key = 'coupons'
         and f.is_active
     );
$$;

-- Avalia o cupom contra um subtotal. Desconto arredondado uma única vez,
-- em centavos, e nunca acima do subtotal. Frete grátis devolve 0 aqui: o
-- abatimento do frete é aplicado depois que o frete existe.
-- Status: ok | invalid | not_started | expired | sold_out | minimum_not_met | customer_limit.
create function private.coupon_quote(
  p_coupon public.coupons,
  p_subtotal numeric,
  p_customer_email text,
  p_now timestamptz default now()
)
returns table (status text, discount numeric)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_customer_uses integer;
  v_discount numeric(10, 2);
begin
  if p_coupon.id is null or p_coupon.status <> 'active' then
    return query select 'invalid'::text, 0::numeric;
    return;
  end if;
  if p_coupon.starts_at is not null and p_now < p_coupon.starts_at then
    return query select 'not_started'::text, 0::numeric;
    return;
  end if;
  if p_coupon.ends_at is not null and p_now >= p_coupon.ends_at then
    return query select 'expired'::text, 0::numeric;
    return;
  end if;
  if p_coupon.usage_limit is not null and p_coupon.uses_count >= p_coupon.usage_limit then
    return query select 'sold_out'::text, 0::numeric;
    return;
  end if;
  if coalesce(p_subtotal, 0) < p_coupon.min_subtotal then
    return query select 'minimum_not_met'::text, 0::numeric;
    return;
  end if;
  if p_coupon.per_customer_limit is not null and nullif(btrim(coalesce(p_customer_email, '')), '') is not null then
    select count(*) into v_customer_uses
    from public.coupon_redemptions r
    where r.coupon_id = p_coupon.id
      and r.status = 'reserved'
      and r.customer_email = lower(btrim(p_customer_email));
    if v_customer_uses >= p_coupon.per_customer_limit then
      return query select 'customer_limit'::text, 0::numeric;
      return;
    end if;
  end if;

  v_discount := case p_coupon.kind
    when 'percent' then round(p_subtotal * p_coupon.percent_off / 100, 2)
    when 'fixed' then p_coupon.amount_off
    else 0
  end;
  return query select 'ok'::text, least(greatest(v_discount, 0), p_subtotal);
end;
$$;

-- Prévia para o carrinho/checkout (service_role, chamada pelo servidor
-- com o subtotal que ele mesmo calculou). Nunca revela nada de um código
-- inexistente, pausado, de outra loja ou de loja sem o recurso no plano:
-- tudo isso é "invalid".
create function public.coupon_check(
  p_tenant_id uuid,
  p_code text,
  p_subtotal numeric,
  p_customer_email text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_coupon public.coupons;
  v_quote record;
begin
  if not private.coupon_plan_allows(p_tenant_id) then
    return jsonb_build_object('status', 'invalid');
  end if;
  select * into v_coupon from public.coupons c
  where c.tenant_id = p_tenant_id and c.code = private.coupon_normalize(p_code);
  select * into v_quote from private.coupon_quote(v_coupon, p_subtotal, p_customer_email);
  if v_quote.status = 'invalid' then
    return jsonb_build_object('status', 'invalid');
  end if;
  return jsonb_build_object(
    'status', v_quote.status,
    'code', v_coupon.code,
    'kind', v_coupon.kind,
    'discount', v_quote.discount,
    'minSubtotal', v_coupon.min_subtotal
  );
end;
$$;

-- Reserva no pedido recém-criado, dentro da transação do checkout. O
-- `for update` na linha do cupom serializa pedidos concorrentes do mesmo
-- cupom: o limite total e o limite por cliente são conferidos com a
-- contagem já atualizada pelo pedido anterior. Qualquer recusa levanta
-- exceção e desfaz o pedido inteiro (itens, estoque, carrinho).
create function private.coupon_reserve(p_tenant_id uuid, p_order_id uuid, p_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_coupon public.coupons;
  v_order public.orders;
  v_quote record;
  v_email text;
begin
  if not private.coupon_plan_allows(p_tenant_id) then
    raise exception 'coupon_invalid' using errcode = 'P0001';
  end if;
  select * into v_coupon from public.coupons c
  where c.tenant_id = p_tenant_id and c.code = private.coupon_normalize(p_code)
  for update;
  if not found then
    raise exception 'coupon_invalid' using errcode = 'P0001';
  end if;

  select * into v_order from public.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id for update;
  if not found then
    raise exception 'order not found for this store' using errcode = 'P0002';
  end if;
  v_email := lower(btrim(v_order.customer_email));

  select * into v_quote from private.coupon_quote(v_coupon, v_order.subtotal, v_email);
  if v_quote.status <> 'ok' then
    raise exception 'coupon_%', v_quote.status using errcode = 'P0001';
  end if;

  insert into public.coupon_redemptions (tenant_id, coupon_id, order_id, customer_email, discount_amount)
  values (p_tenant_id, v_coupon.id, p_order_id, v_email, v_quote.discount);

  update public.coupons set uses_count = uses_count + 1 where id = v_coupon.id;

  update public.orders
  set coupon_id = v_coupon.id,
      coupon_code = v_coupon.code,
      discount_total = v_quote.discount,
      total = subtotal + shipping_total - v_quote.discount
  where id = p_order_id and tenant_id = p_tenant_id;
end;
$$;

-- Frete grátis: depois do frete aplicado. Sem frete a cobrar, o cupom não
-- tem efeito e é recusado (não gasta um uso à toa).
create function private.coupon_apply_free_shipping(p_tenant_id uuid, p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_kind text;
begin
  select * into v_order from public.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id for update;
  if v_order.coupon_id is null then
    return;
  end if;
  select c.kind into v_kind from public.coupons c where c.id = v_order.coupon_id;
  if v_kind <> 'free_shipping' then
    return;
  end if;
  if v_order.shipping_total <= 0 then
    raise exception 'coupon_no_shipping' using errcode = 'P0001';
  end if;
  update public.orders
  set coupon_shipping_discount = v_order.shipping_total,
      shipping_total = 0,
      total = subtotal - discount_total
  where id = p_order_id and tenant_id = p_tenant_id;
  update public.coupon_redemptions
  set shipping_discount = v_order.shipping_total
  where order_id = p_order_id;
end;
$$;

-- ---------------------------------------------------------------------
-- Checkout com cupom
-- ---------------------------------------------------------------------

create function public.checkout_cart_secure_v2(
  p_tenant_id uuid,
  p_cart_id uuid,
  p_owner_token_hash text,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_shipping_address jsonb,
  p_order_source text,
  p_payment_channel text,
  p_requested_payment_method text,
  p_cash_change_for numeric,
  p_shipping_kind text,
  p_shipping_method_id uuid,
  p_expected_shipping_price numeric,
  p_me_service_id text,
  p_me_service_name text,
  p_me_price numeric,
  p_me_estimated_days integer,
  p_coupon_code text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing_order_id uuid;
  v_order_id uuid;
  v_order_total numeric;
  v_shipping_required boolean;
  v_coupon_code text := nullif(private.coupon_normalize(p_coupon_code), '');
begin
  if p_owner_token_hash is null
     or p_owner_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'cart ownership could not be verified' using errcode = '42501';
  end if;

  -- O lock serializa checkout concorrente do mesmo carrinho. O segredo
  -- bruto nunca chega ao banco: a comparação é somente entre hashes.
  select c.checkout_order_id
    into v_existing_order_id
  from public.carts c
  where c.id = p_cart_id
    and c.tenant_id = p_tenant_id
    and c.owner_token_hash = p_owner_token_hash
  for update;

  if not found then
    raise exception 'cart ownership could not be verified' using errcode = '42501';
  end if;

  if v_existing_order_id is not null then
    return jsonb_build_object('orderId', v_existing_order_id, 'created', false);
  end if;

  select coalesce(s.enabled, false)
    into v_shipping_required
  from public.shipping_settings s
  where s.tenant_id = p_tenant_id;
  v_shipping_required := coalesce(v_shipping_required, false);

  if p_shipping_kind not in ('none', 'method', 'melhor_envio') then
    raise exception 'invalid shipping selection' using errcode = 'P0001';
  end if;
  if p_shipping_kind = 'none' and v_shipping_required then
    raise exception 'shipping method is required' using errcode = 'P0001';
  end if;

  perform set_config('vexo.checkout_stock_adjustment', 'on', true);
  v_order_id := public.create_order_from_cart(
    p_tenant_id,
    p_cart_id,
    p_customer_name,
    p_customer_email,
    p_customer_phone,
    p_shipping_address,
    p_order_source,
    p_payment_channel,
    p_requested_payment_method,
    p_cash_change_for
  );

  -- Cupom antes do frete: as funções de frete já recalculam
  -- total = subtotal + frete - desconto.
  if v_coupon_code is not null then
    perform private.coupon_reserve(p_tenant_id, v_order_id, v_coupon_code);
  end if;

  if p_shipping_kind = 'method' then
    if p_shipping_method_id is null or p_expected_shipping_price is null then
      raise exception 'invalid shipping selection' using errcode = 'P0001';
    end if;
    perform public.apply_shipping_to_order(
      p_tenant_id,
      v_order_id,
      p_shipping_method_id,
      p_expected_shipping_price
    );
  elsif p_shipping_kind = 'melhor_envio' then
    if p_me_service_id is null
       or p_me_service_name is null
       or p_me_price is null
       or p_me_price < 0 then
      raise exception 'invalid shipping selection' using errcode = 'P0001';
    end if;
    perform public.apply_melhor_envio_shipping_to_order(
      p_tenant_id,
      v_order_id,
      p_me_service_id,
      p_me_service_name,
      p_me_price,
      p_me_estimated_days
    );
  end if;

  if v_coupon_code is not null then
    perform private.coupon_apply_free_shipping(p_tenant_id, v_order_id);
  end if;

  select o.total into v_order_total
  from public.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id;

  -- O gateway não cobra zero: um cupom que zeraria um pedido a pagar
  -- online é recusado (raro: desconto igual ao subtotal e frete zero).
  if v_coupon_code is not null and p_payment_channel = 'gateway' and v_order_total <= 0 then
    raise exception 'coupon_zero_total' using errcode = 'P0001';
  end if;

  -- Troco validado contra o total final, já com frete e desconto.
  if p_cash_change_for is not null and p_cash_change_for < v_order_total then
    raise exception 'cash change amount is less than the order total' using errcode = 'P0001';
  end if;

  update public.carts
  set checkout_order_id = v_order_id
  where id = p_cart_id and tenant_id = p_tenant_id;

  return jsonb_build_object('orderId', v_order_id, 'created', true);
end;
$$;

-- A versão antiga continua com a mesma assinatura e o mesmo efeito (sem
-- cupom) para o código já publicado durante a transição.
create or replace function public.checkout_cart_secure(
  p_tenant_id uuid,
  p_cart_id uuid,
  p_owner_token_hash text,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_shipping_address jsonb,
  p_order_source text,
  p_payment_channel text,
  p_requested_payment_method text,
  p_cash_change_for numeric,
  p_shipping_kind text,
  p_shipping_method_id uuid,
  p_expected_shipping_price numeric,
  p_me_service_id text,
  p_me_service_name text,
  p_me_price numeric,
  p_me_estimated_days integer
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.checkout_cart_secure_v2(
    p_tenant_id, p_cart_id, p_owner_token_hash, p_customer_name, p_customer_email, p_customer_phone,
    p_shipping_address, p_order_source, p_payment_channel, p_requested_payment_method, p_cash_change_for,
    p_shipping_kind, p_shipping_method_id, p_expected_shipping_price, p_me_service_id, p_me_service_name,
    p_me_price, p_me_estimated_days, null
  );
$$;

-- ---------------------------------------------------------------------
-- Liberação do uso: pedido cancelado sem pagamento
-- ---------------------------------------------------------------------

-- Trigger de restrição adiado para o fim da transação: update_order_status
-- trava o pedido e depois as linhas de estoque; travar o cupom só no
-- commit mantém a mesma ordem do checkout (estoque antes do cupom) e
-- evita deadlock entre um cancelamento e um checkout simultâneos.
create function private.coupon_release_on_cancel()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.coupon_id is null
     or new.status <> 'CANCELLED'
     or old.status <> 'PENDING'
     or new.payment_status = 'APPROVED' then
    return null;
  end if;
  update public.coupon_redemptions
  set status = 'released', released_at = now()
  where order_id = new.id and status = 'reserved';
  if found then
    update public.coupons set uses_count = uses_count - 1 where id = new.coupon_id and uses_count > 0;
  end if;
  return null;
end;
$$;

create constraint trigger coupon_release_on_cancel
  after update of status on public.orders
  deferrable initially deferred
  for each row
  execute function private.coupon_release_on_cancel();

-- ---------------------------------------------------------------------
-- Painel
-- ---------------------------------------------------------------------

-- Datas chegam como data/hora local de São Paulo ("2026-12-31T23:59")
-- e são convertidas aqui, nunca no navegador nem no fuso do servidor.
create function public.coupon_create(
  p_tenant_id uuid,
  p_code text,
  p_kind text,
  p_percent_off numeric,
  p_amount_off numeric,
  p_min_subtotal numeric,
  p_starts_local text,
  p_ends_local text,
  p_usage_limit integer,
  p_per_customer_limit integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not private.has_permission(p_tenant_id, 'coupons.manage') then
    raise exception 'insufficient permission to manage coupons' using errcode = '42501';
  end if;
  if not private.tenant_has_feature(p_tenant_id, 'coupons') then
    raise exception 'coupons are not included in the current plan' using errcode = '42501';
  end if;
  insert into public.coupons (
    tenant_id, code, kind, percent_off, amount_off, min_subtotal,
    starts_at, ends_at, usage_limit, per_customer_limit, created_by
  ) values (
    p_tenant_id,
    private.coupon_normalize(p_code),
    p_kind,
    case when p_kind = 'percent' then p_percent_off end,
    case when p_kind = 'fixed' then p_amount_off end,
    coalesce(p_min_subtotal, 0),
    case when nullif(btrim(p_starts_local), '') is not null then (p_starts_local::timestamp at time zone 'America/Sao_Paulo') end,
    case when nullif(btrim(p_ends_local), '') is not null then (p_ends_local::timestamp at time zone 'America/Sao_Paulo') end,
    p_usage_limit,
    p_per_customer_limit,
    auth.uid()
  )
  returning id into v_id;
  perform private.log_audit(p_tenant_id, 'COUPON_CREATED', 'coupons', v_id::text, null,
    jsonb_build_object('code', private.coupon_normalize(p_code), 'kind', p_kind, 'usage_limit', p_usage_limit,
                       'per_customer_limit', p_per_customer_limit));
  return v_id;
end;
$$;

-- Ajuste do que pode mudar depois de criado: limite total, limite por
-- cliente e data de fim (código, tipo e valor ficam fixos, porque já
-- foram divulgados e usados). Serve para destravar um cupom esgotado por
-- pedidos que nunca foram pagos, sem liberar usos por prazo. A linha do
-- cupom é travada como no checkout, então o limite nunca fica abaixo dos
-- usos já reservados, nem numa corrida com um pedido em andamento.
create function public.coupon_update_limits(
  p_tenant_id uuid,
  p_coupon_id uuid,
  p_usage_limit integer,
  p_per_customer_limit integer,
  p_ends_local text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.coupons;
  v_ends timestamptz := case when nullif(btrim(p_ends_local), '') is not null then (p_ends_local::timestamp at time zone 'America/Sao_Paulo') end;
begin
  if not private.has_permission(p_tenant_id, 'coupons.manage') then
    raise exception 'insufficient permission to manage coupons' using errcode = '42501';
  end if;
  if not private.tenant_has_feature(p_tenant_id, 'coupons') then
    raise exception 'coupons are not included in the current plan' using errcode = '42501';
  end if;
  select * into v_old from public.coupons where id = p_coupon_id and tenant_id = p_tenant_id for update;
  if v_old.id is null then
    raise exception 'coupon not found for this store' using errcode = 'P0002';
  end if;
  if p_usage_limit is not null and p_usage_limit < v_old.uses_count then
    raise exception 'coupon_limit_below_uses' using errcode = 'P0001';
  end if;
  update public.coupons
     set usage_limit = p_usage_limit, per_customer_limit = p_per_customer_limit, ends_at = v_ends
   where id = p_coupon_id;
  perform private.log_audit(p_tenant_id, 'COUPON_UPDATED', 'coupons', p_coupon_id::text,
    jsonb_build_object('usage_limit', v_old.usage_limit, 'per_customer_limit', v_old.per_customer_limit, 'ends_at', v_old.ends_at),
    jsonb_build_object('usage_limit', p_usage_limit, 'per_customer_limit', p_per_customer_limit, 'ends_at', v_ends));
end;
$$;

-- Pausar vale mesmo sem o recurso no plano (é sempre seguro); reativar exige o recurso.
create function public.coupon_set_status(p_tenant_id uuid, p_coupon_id uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.has_permission(p_tenant_id, 'coupons.manage') then
    raise exception 'insufficient permission to manage coupons' using errcode = '42501';
  end if;
  if p_status not in ('active', 'paused') then
    raise exception 'invalid coupon status' using errcode = 'P0001';
  end if;
  if p_status = 'active' and not private.tenant_has_feature(p_tenant_id, 'coupons') then
    raise exception 'coupons are not included in the current plan' using errcode = '42501';
  end if;
  update public.coupons set status = p_status where id = p_coupon_id and tenant_id = p_tenant_id;
  if not found then
    raise exception 'coupon not found for this store' using errcode = 'P0002';
  end if;
  perform private.log_audit(p_tenant_id, case when p_status = 'active' then 'COUPON_ACTIVATED' else 'COUPON_PAUSED' end,
    'coupons', p_coupon_id::text, null, jsonb_build_object('status', p_status));
end;
$$;

-- Usos e vendas por cupom, separando pagos de aguardando pagamento.
-- Pago = pedido com o cupom em PAID e etapas seguintes. Aguardando =
-- pedido PENDING: o uso está reservado, mas o dinheiro ainda não entrou
-- (não há cancelamento automático de pendentes; a loja vê quantos usos
-- estão presos e pode ampliar o limite com coupon_update_limits).
create function public.coupon_report(p_tenant_id uuid)
returns table (
  coupon_id uuid,
  reserved_uses integer,
  paid_orders integer,
  paid_total numeric,
  paid_discount numeric,
  awaiting_orders integer,
  awaiting_total numeric
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (private.has_permission(p_tenant_id, 'coupons.view') or private.is_platform_admin()) then
    raise exception 'insufficient permission to view coupons' using errcode = '42501';
  end if;
  return query
  select
    c.id,
    c.uses_count,
    count(o.id) filter (where o.status in ('PAID', 'PREPARING', 'SHIPPED', 'DELIVERED'))::integer,
    coalesce(sum(o.total) filter (where o.status in ('PAID', 'PREPARING', 'SHIPPED', 'DELIVERED')), 0)::numeric,
    coalesce(sum(o.discount_total + o.coupon_shipping_discount) filter (where o.status in ('PAID', 'PREPARING', 'SHIPPED', 'DELIVERED')), 0)::numeric,
    count(o.id) filter (where o.status = 'PENDING')::integer,
    coalesce(sum(o.total) filter (where o.status = 'PENDING'), 0)::numeric
  from public.coupons c
  left join public.orders o
    on o.tenant_id = c.tenant_id
   and o.coupon_id = c.id
  where c.tenant_id = p_tenant_id
  group by c.id, c.uses_count;
end;
$$;

-- ---------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------

revoke all on function private.coupon_normalize(text) from public, anon, authenticated;
revoke all on function private.coupon_plan_allows(uuid) from public, anon, authenticated;
revoke all on function private.coupon_quote(public.coupons, numeric, text, timestamptz) from public, anon, authenticated;
revoke all on function private.coupon_reserve(uuid, uuid, text) from public, anon, authenticated;
revoke all on function private.coupon_apply_free_shipping(uuid, uuid) from public, anon, authenticated;
revoke all on function private.coupon_release_on_cancel() from public, anon, authenticated;

revoke all on function public.coupon_check(uuid, text, numeric, text) from public, anon, authenticated;
grant execute on function public.coupon_check(uuid, text, numeric, text) to service_role;

revoke all on function public.checkout_cart_secure_v2(
  uuid, uuid, text, text, text, text, jsonb, text, text, text, numeric, text, uuid, numeric, text, text, numeric, integer, text
) from public, anon, authenticated;
grant execute on function public.checkout_cart_secure_v2(
  uuid, uuid, text, text, text, text, jsonb, text, text, text, numeric, text, uuid, numeric, text, text, numeric, integer, text
) to service_role;

revoke all on function public.coupon_create(uuid, text, text, numeric, numeric, numeric, text, text, integer, integer) from public, anon;
grant execute on function public.coupon_create(uuid, text, text, numeric, numeric, numeric, text, text, integer, integer) to authenticated;
revoke all on function public.coupon_set_status(uuid, uuid, text) from public, anon;
grant execute on function public.coupon_set_status(uuid, uuid, text) to authenticated;
revoke all on function public.coupon_update_limits(uuid, uuid, integer, integer, text) from public, anon;
grant execute on function public.coupon_update_limits(uuid, uuid, integer, integer, text) to authenticated;
revoke all on function public.coupon_report(uuid) from public, anon;
grant execute on function public.coupon_report(uuid) to authenticated;

comment on table public.coupons is 'JON-222 Vendas 1: cupons por loja. Código normalizado em maiúsculas; escrita só por coupon_create/coupon_set_status e pelo checkout.';
comment on function public.checkout_cart_secure_v2(
  uuid, uuid, text, text, text, text, jsonb, text, text, text, numeric, text, uuid, numeric, text, text, numeric, integer, text
) is 'Checkout privilegiado com cupom opcional: reserva o uso na mesma transação que cria o pedido.';
