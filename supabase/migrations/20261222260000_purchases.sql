-- Compras, fornecedores e recebimento parcial (JON-186).
--
-- Dinheiro sempre em centavos (bigint). Fluxo:
--   fornecedor → pedido de compra (itens com custo unitário; frete rateado
--   por valor, maior resto, soma exata) → recebimentos parciais idempotentes
--   (chave por loja) com recebido/recusado por item → devolução ao
--   fornecedor. Cada recebimento soma no estoque central
--   (product_inventory, que já propaga para canais e ERP conectado), grava o
--   histórico geral de movimentos (inventory_movements, reaproveitável pelos
--   próximos módulos), atualiza o custo médio e emite parcelas para contas a
--   pagar conforme a condição negociada (dias após o recebimento).
--
-- Pendência por item = pedido − recebido. Recusado não reduz a pendência
-- (o fornecedor ainda deve a peça); encerrar o pedido abandona o restante.

insert into public.permissions (key, group_name, description) values
  ('purchases.view', 'purchases', 'Ver fornecedores e pedidos de compra'),
  ('purchases.manage', 'purchases', 'Cadastrar fornecedores, comprar, receber e devolver mercadoria');

with role_permission_pairs (role_key, permission_key) as (
  values
    ('OWNER', 'purchases.view'), ('OWNER', 'purchases.manage'),
    ('ADMIN', 'purchases.view'), ('ADMIN', 'purchases.manage'),
    ('MANAGER', 'purchases.view'), ('MANAGER', 'purchases.manage')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from role_permission_pairs rp
join public.roles r on r.key = rp.role_key
join public.permissions p on p.key = rp.permission_key;

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  name text not null check (char_length(trim(name)) between 1 and 160),
  document text check (document is null or document ~ '^([0-9]{11}|[0-9]{14})$'),
  email text check (email is null or char_length(email) <= 200),
  phone text check (phone is null or char_length(phone) <= 40),
  notes text check (notes is null or char_length(notes) <= 1000),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index suppliers_tenant_document on public.suppliers (tenant_id, document) where document is not null;
create index suppliers_tenant_name on public.suppliers (tenant_id, lower(name));

create table public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  number integer not null,
  supplier_id uuid not null references public.suppliers (id),
  status text not null default 'ordered' check (status in ('ordered', 'partially_received', 'received', 'closed', 'cancelled')),
  expected_at date,
  freight_cents bigint not null default 0 check (freight_cents >= 0),
  payment_terms_days integer[] not null default '{0}'
    check (cardinality(payment_terms_days) between 1 and 12 and 0 <= all (payment_terms_days) and 365 >= all (payment_terms_days)),
  notes text check (notes is null or char_length(notes) <= 1000),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  constraint purchase_orders_tenant_number unique (tenant_id, number)
);
create index purchase_orders_tenant on public.purchase_orders (tenant_id, created_at desc);

create table public.purchase_order_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  purchase_order_id uuid not null references public.purchase_orders (id) on delete cascade,
  product_id uuid not null references public.products (id),
  variant_id uuid references public.product_variants (id),
  position integer not null default 0,
  quantity_ordered integer not null check (quantity_ordered between 1 and 1000000),
  unit_cost_cents bigint not null check (unit_cost_cents between 0 and 100000000000),
  freight_share_cents bigint not null default 0 check (freight_share_cents >= 0),
  quantity_received integer not null default 0 check (quantity_received >= 0),
  quantity_rejected integer not null default 0 check (quantity_rejected >= 0),
  quantity_returned integer not null default 0 check (quantity_returned >= 0),
  constraint purchase_order_items_received check (quantity_received <= quantity_ordered),
  constraint purchase_order_items_returned check (quantity_returned <= quantity_received)
);
create unique index purchase_order_items_unique_line
  on public.purchase_order_items (purchase_order_id, product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index purchase_order_items_order on public.purchase_order_items (purchase_order_id);

-- Recebimentos e devoluções (cabeçalho) com chave idempotente por loja.
create table public.purchase_receipts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  purchase_order_id uuid not null references public.purchase_orders (id),
  kind text not null check (kind in ('receipt', 'return')),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 120),
  location_label text not null default 'Estoque central' check (char_length(location_label) between 1 and 80),
  notes text check (notes is null or char_length(notes) <= 1000),
  total_cents bigint not null default 0,
  created_by uuid references auth.users (id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now(),
  constraint purchase_receipts_key unique (tenant_id, idempotency_key)
);
create index purchase_receipts_order on public.purchase_receipts (purchase_order_id, created_at);

create table public.purchase_receipt_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  receipt_id uuid not null references public.purchase_receipts (id) on delete cascade,
  purchase_order_item_id uuid not null references public.purchase_order_items (id),
  quantity_received integer not null default 0 check (quantity_received >= 0),
  quantity_rejected integer not null default 0 check (quantity_rejected >= 0),
  quantity_returned integer not null default 0 check (quantity_returned >= 0),
  freight_cents bigint not null default 0,
  unit_landed_cost_cents bigint,
  reason text check (reason is null or char_length(reason) <= 300),
  constraint purchase_receipt_items_some check (quantity_received + quantity_rejected + quantity_returned > 0)
);
create index purchase_receipt_items_receipt on public.purchase_receipt_items (receipt_id);

-- Histórico geral de movimentos do estoque central.
create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  inventory_id uuid not null references public.product_inventory (id) on delete cascade,
  product_id uuid not null,
  variant_id uuid,
  delta integer not null check (delta <> 0),
  balance_after integer not null,
  reason text not null check (reason in ('purchase_receipt', 'purchase_return')),
  reference_type text not null,
  reference_id uuid not null,
  unit_cost_cents bigint,
  location_label text,
  actor_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index inventory_movements_inventory on public.inventory_movements (inventory_id, created_at desc);
create index inventory_movements_tenant on public.inventory_movements (tenant_id, created_at desc);

-- Eventos para contas a pagar (consumidos pelo financeiro, JON-189).
create table public.accounts_payable_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  source_type text not null check (source_type in ('purchase_receipt', 'purchase_return')),
  source_id uuid not null references public.purchase_receipts (id),
  purchase_order_id uuid not null references public.purchase_orders (id),
  supplier_id uuid not null references public.suppliers (id),
  installment integer not null check (installment >= 1),
  installments integer not null check (installments >= installment),
  due_date date not null,
  amount_cents bigint not null check (amount_cents <> 0),
  status text not null default 'open' check (status in ('open', 'settled', 'cancelled')),
  created_at timestamptz not null default now(),
  constraint accounts_payable_events_unique unique (source_id, installment)
);
create index accounts_payable_events_tenant_due on public.accounts_payable_events (tenant_id, due_date) where status = 'open';

alter table public.product_inventory add column average_cost_cents bigint check (average_cost_cents is null or average_cost_cents >= 0);

do $$
declare
  t text;
begin
  foreach t in array array['suppliers', 'purchase_orders'] loop
    execute format('create trigger set_updated_at before update on public.%I for each row execute function private.set_updated_at()', t);
  end loop;
  foreach t in array array['suppliers', 'purchase_orders', 'purchase_order_items', 'purchase_receipts', 'purchase_receipt_items', 'inventory_movements', 'accounts_payable_events'] loop
    execute format('create trigger prevent_tenant_id_change before update on public.%I for each row execute function private.prevent_tenant_id_change()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy "tenant staff with purchases.view can select" on public.%I for select to authenticated
      using (private.has_permission(tenant_id, 'purchases.view') or private.is_platform_admin())$p$, t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------
-- Auxiliares
-- ---------------------------------------------------------------------

create function private.purchases_require(p_tenant_id uuid, p_permission text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.has_permission(p_tenant_id, p_permission) then
    raise exception 'insufficient permission for purchases' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status = 'active') then
    raise exception 'store is not active' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.purchases_require(uuid, text) from public;

-- Divide p_total em centavos proporcionalmente aos pesos (maior resto;
-- empate pela ordem). Soma sempre exata. Pesos todos zero = partes iguais.
create function private.allocate_cents(p_total bigint, p_weights bigint[])
returns bigint[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  n integer := coalesce(cardinality(p_weights), 0);
  v_sum numeric;
  v_exact numeric;
  v_base bigint;
  v_result bigint[] := '{}';
  v_rest numeric[] := '{}';
  v_left bigint;
  i integer;
begin
  if n = 0 then
    return v_result;
  end if;
  select coalesce(sum(w), 0) into v_sum from unnest(p_weights) w;
  for i in 1..n loop
    v_exact := case when v_sum = 0 then p_total::numeric / n else p_total::numeric * p_weights[i] / v_sum end;
    v_base := floor(v_exact);
    v_result := v_result || v_base;
    v_rest := v_rest || (v_exact - v_base);
  end loop;
  select p_total - sum(x) into v_left from unnest(v_result) x;
  for i in select t.idx::integer from unnest(v_rest) with ordinality as t(r, idx) order by t.r desc, t.idx limit v_left loop
    v_result[i] := v_result[i] + 1;
  end loop;
  return v_result;
end;
$$;

-- Parcelas da condição negociada a partir de uma data-base.
create function private.purchase_emit_payables(p_receipt_id uuid, p_amount_cents bigint, p_source text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_po record;
  v_parts bigint[];
  v_n integer;
  i integer;
begin
  if p_amount_cents = 0 then
    return;
  end if;
  select o.id, o.tenant_id, o.supplier_id, o.payment_terms_days, r.created_at
    into v_po
    from public.purchase_receipts r join public.purchase_orders o on o.id = r.purchase_order_id
   where r.id = p_receipt_id;
  v_n := cardinality(v_po.payment_terms_days);
  v_parts := private.allocate_cents(abs(p_amount_cents), array_fill(1::bigint, array[v_n]));
  for i in 1..v_n loop
    continue when v_parts[i] = 0;
    insert into public.accounts_payable_events (tenant_id, source_type, source_id, purchase_order_id, supplier_id, installment, installments, due_date, amount_cents)
    values (v_po.tenant_id, p_source, p_receipt_id, v_po.id, v_po.supplier_id, i, v_n,
            (v_po.created_at at time zone 'America/Sao_Paulo')::date + v_po.payment_terms_days[i],
            sign(p_amount_cents)::bigint * v_parts[i]);
  end loop;
end;
$$;
revoke all on function private.purchase_emit_payables(uuid, bigint, text) from public;

create function private.purchase_actor_name()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select left(coalesce(nullif(trim(pr.full_name), ''), pr.email), 200) from public.profiles pr where pr.id = auth.uid();
$$;
revoke all on function private.purchase_actor_name() from public;

-- ---------------------------------------------------------------------
-- Fornecedores
-- ---------------------------------------------------------------------

create function public.purchase_save_supplier(
  p_tenant_id uuid, p_supplier_id uuid, p_name text, p_document text, p_email text, p_phone text, p_notes text, p_is_active boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_document text := nullif(regexp_replace(coalesce(p_document, ''), '[^0-9]', '', 'g'), '');
begin
  perform private.purchases_require(p_tenant_id, 'purchases.manage');
  if p_supplier_id is null then
    insert into public.suppliers (tenant_id, name, document, email, phone, notes, is_active)
    values (p_tenant_id, trim(p_name), v_document, nullif(trim(p_email), ''), nullif(trim(p_phone), ''), nullif(trim(p_notes), ''), coalesce(p_is_active, true))
    returning id into v_id;
  else
    update public.suppliers
       set name = trim(p_name), document = v_document, email = nullif(trim(p_email), ''), phone = nullif(trim(p_phone), ''),
           notes = nullif(trim(p_notes), ''), is_active = coalesce(p_is_active, is_active)
     where id = p_supplier_id and tenant_id = p_tenant_id
    returning id into v_id;
    if v_id is null then
      raise exception 'supplier not found for this store' using errcode = 'P0002';
    end if;
  end if;
  perform private.log_audit(p_tenant_id, 'SUPPLIER_SAVED', 'suppliers', v_id::text, null, jsonb_build_object('name', trim(p_name)));
  return v_id;
end;
$$;
revoke execute on function public.purchase_save_supplier(uuid, uuid, text, text, text, text, text, boolean) from public, anon;
grant execute on function public.purchase_save_supplier(uuid, uuid, text, text, text, text, text, boolean) to authenticated;

-- ---------------------------------------------------------------------
-- Pedido de compra
-- ---------------------------------------------------------------------

-- p_items: [{product_id, variant_id|null, quantity, unit_cost_cents}]
create function public.purchase_order_create(
  p_tenant_id uuid, p_supplier_id uuid, p_items jsonb, p_freight_cents bigint, p_expected_at date, p_payment_terms_days integer[], p_notes text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order_id uuid;
  v_number integer;
  v_shares bigint[];
  v_ids uuid[];
  v_weights bigint[];
  i integer;
begin
  perform private.purchases_require(p_tenant_id, 'purchases.manage');
  if not exists (select 1 from public.suppliers s where s.id = p_supplier_id and s.tenant_id = p_tenant_id and s.is_active) then
    raise exception 'supplier not found for this store' using errcode = 'P0002';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 300 then
    raise exception 'invalid_items' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('purchase_number:' || p_tenant_id::text, 0));
  select coalesce(max(number), 0) + 1 into v_number from public.purchase_orders where tenant_id = p_tenant_id;

  insert into public.purchase_orders (tenant_id, number, supplier_id, expected_at, freight_cents, payment_terms_days, notes, created_by)
  values (p_tenant_id, v_number, p_supplier_id, p_expected_at, coalesce(p_freight_cents, 0),
          coalesce(nullif(p_payment_terms_days, '{}'), '{0}'), nullif(trim(p_notes), ''), auth.uid())
  returning id into v_order_id;

  -- Cada linha precisa ser desta loja; produto com variações exige a variação.
  insert into public.purchase_order_items (tenant_id, purchase_order_id, product_id, variant_id, position, quantity_ordered, unit_cost_cents)
  select p_tenant_id, v_order_id, (e.value ->> 'product_id')::uuid, nullif(e.value ->> 'variant_id', '')::uuid, e.ord::integer,
         (e.value ->> 'quantity')::integer, (e.value ->> 'unit_cost_cents')::bigint
  from jsonb_array_elements(p_items) with ordinality as e(value, ord);

  if exists (
    select 1 from public.purchase_order_items it
    left join public.products p on p.id = it.product_id and p.tenant_id = p_tenant_id
    left join public.product_variants v on v.id = it.variant_id and v.product_id = it.product_id and v.tenant_id = p_tenant_id
    where it.purchase_order_id = v_order_id
      and (p.id is null
           or (it.variant_id is not null and v.id is null)
           or (it.variant_id is null and exists (select 1 from public.product_variants pv where pv.product_id = it.product_id)))
  ) then
    raise exception 'item does not belong to this store or is missing its variation' using errcode = 'P0002';
  end if;

  -- Rateio do frete por valor da linha, em centavos, soma exata.
  select array_agg(id order by position), array_agg(quantity_ordered::bigint * unit_cost_cents order by position)
    into v_ids, v_weights
    from public.purchase_order_items where purchase_order_id = v_order_id;
  v_shares := private.allocate_cents(coalesce(p_freight_cents, 0), v_weights);
  for i in 1..cardinality(v_ids) loop
    update public.purchase_order_items set freight_share_cents = v_shares[i] where id = v_ids[i];
  end loop;

  perform private.log_audit(p_tenant_id, 'PURCHASE_ORDER_CREATED', 'purchase_orders', v_order_id::text, null,
    jsonb_build_object('number', v_number, 'supplier_id', p_supplier_id, 'items', cardinality(v_ids), 'freight_cents', coalesce(p_freight_cents, 0)));
  return jsonb_build_object('id', v_order_id, 'number', v_number);
end;
$$;
revoke execute on function public.purchase_order_create(uuid, uuid, jsonb, bigint, date, integer[], text) from public, anon;
grant execute on function public.purchase_order_create(uuid, uuid, jsonb, bigint, date, integer[], text) to authenticated;

create function private.purchase_refresh_status(p_order_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  update public.purchase_orders o
     set status = case
       when o.status in ('closed', 'cancelled') then o.status
       when not exists (select 1 from public.purchase_order_items i where i.purchase_order_id = o.id and i.quantity_received < i.quantity_ordered) then 'received'
       when exists (select 1 from public.purchase_order_items i where i.purchase_order_id = o.id and (i.quantity_received > 0 or i.quantity_rejected > 0)) then 'partially_received'
       else 'ordered'
     end
   where o.id = p_order_id
  returning status into v_status;
  return v_status;
end;
$$;
revoke all on function private.purchase_refresh_status(uuid) from public;

-- Linha de estoque central do item (criada se o produto ainda não controlava estoque).
create function private.purchase_inventory_row(p_tenant_id uuid, p_product_id uuid, p_variant_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select id into v_id from public.product_inventory
   where tenant_id = p_tenant_id and product_id = p_product_id and variant_id is not distinct from p_variant_id
   for update;
  if v_id is null then
    insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity)
    values (p_tenant_id, p_product_id, p_variant_id, 0)
    returning id into v_id;
  end if;
  return v_id;
end;
$$;
revoke all on function private.purchase_inventory_row(uuid, uuid, uuid) from public;

-- p_items: [{item_id, received, rejected, reason}]
create function public.purchase_receive(
  p_tenant_id uuid, p_order_id uuid, p_idempotency_key text, p_items jsonb, p_location_label text, p_notes text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order record;
  v_existing record;
  v_receipt_id uuid;
  v_line record;
  v_inv record;
  v_inv_id uuid;
  v_freight bigint;
  v_value bigint;
  v_total bigint := 0;
  v_unit bigint;
  v_status text;
begin
  perform private.purchases_require(p_tenant_id, 'purchases.manage');
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'invalid_items' using errcode = '22023';
  end if;

  select * into v_order from public.purchase_orders where id = p_order_id and tenant_id = p_tenant_id for update;
  if v_order.id is null then
    raise exception 'purchase order not found for this store' using errcode = 'P0002';
  end if;

  -- Reenvio do mesmo recebimento: devolve o que já foi gravado.
  select id, purchase_order_id, kind into v_existing from public.purchase_receipts where tenant_id = p_tenant_id and idempotency_key = p_idempotency_key;
  if v_existing.id is not null then
    if v_existing.purchase_order_id <> p_order_id or v_existing.kind <> 'receipt' then
      raise exception 'idempotency key already used for another operation' using errcode = '23505';
    end if;
    return jsonb_build_object('status', 'duplicate', 'receipt_id', v_existing.id, 'order_status', v_order.status,
      'pending', (select coalesce(sum(quantity_ordered - quantity_received), 0) from public.purchase_order_items where purchase_order_id = p_order_id));
  end if;
  if v_order.status in ('closed', 'cancelled', 'received') then
    raise exception 'purchase order is not open for receiving' using errcode = 'P0001';
  end if;

  insert into public.purchase_receipts (tenant_id, purchase_order_id, kind, idempotency_key, location_label, notes, created_by, created_by_name)
  values (p_tenant_id, p_order_id, 'receipt', p_idempotency_key, coalesce(nullif(trim(p_location_label), ''), 'Estoque central'),
          nullif(trim(p_notes), ''), auth.uid(), private.purchase_actor_name())
  returning id into v_receipt_id;

  for v_line in
    select it.*, coalesce(x.received, 0) as rcv, coalesce(x.rejected, 0) as rej, nullif(trim(x.reason), '') as why
    from jsonb_to_recordset(p_items) as x(item_id uuid, received integer, rejected integer, reason text)
    left join public.purchase_order_items it on it.id = x.item_id and it.purchase_order_id = p_order_id
    order by it.position
  loop
    if v_line.id is null then
      raise exception 'item does not belong to this purchase order' using errcode = 'P0002';
    end if;
    if v_line.rcv < 0 or v_line.rej < 0 or v_line.rcv + v_line.rej = 0 then
      raise exception 'invalid quantities' using errcode = '22023';
    end if;
    if v_line.rcv + v_line.rej > v_line.quantity_ordered - v_line.quantity_received then
      raise exception 'quantity above what is still pending' using errcode = 'P0001',
        detail = format('pendente %s', v_line.quantity_ordered - v_line.quantity_received);
    end if;

    -- Frete proporcional ao acumulado recebido: sem sobra de centavos no fim.
    v_freight := round(v_line.freight_share_cents::numeric * (v_line.quantity_received + v_line.rcv) / v_line.quantity_ordered)
               - round(v_line.freight_share_cents::numeric * v_line.quantity_received / v_line.quantity_ordered);
    v_value := v_line.rcv::bigint * v_line.unit_cost_cents + v_freight;
    v_unit := case when v_line.rcv > 0 then round(v_value::numeric / v_line.rcv) end;

    update public.purchase_order_items
       set quantity_received = quantity_received + v_line.rcv, quantity_rejected = quantity_rejected + v_line.rej
     where id = v_line.id;
    insert into public.purchase_receipt_items (tenant_id, receipt_id, purchase_order_item_id, quantity_received, quantity_rejected, freight_cents, unit_landed_cost_cents, reason)
    values (p_tenant_id, v_receipt_id, v_line.id, v_line.rcv, v_line.rej, v_freight, v_unit, v_line.why);

    if v_line.rcv > 0 then
      v_inv_id := private.purchase_inventory_row(p_tenant_id, v_line.product_id, v_line.variant_id);
      select id, stock_quantity, average_cost_cents into v_inv from public.product_inventory where id = v_inv_id;
      perform set_config('vexo.inventory_reason', 'purchase_receipt', true);
      update public.product_inventory
         set stock_quantity = stock_quantity + v_line.rcv,
             average_cost_cents = round(
               (greatest(v_inv.stock_quantity, 0)::numeric * coalesce(v_inv.average_cost_cents, v_unit) + v_value)
               / (greatest(v_inv.stock_quantity, 0) + v_line.rcv))
       where id = v_inv.id;
      insert into public.inventory_movements (tenant_id, inventory_id, product_id, variant_id, delta, balance_after, reason, reference_type, reference_id, unit_cost_cents, location_label, actor_id)
      values (p_tenant_id, v_inv.id, v_line.product_id, v_line.variant_id, v_line.rcv, v_inv.stock_quantity + v_line.rcv, 'purchase_receipt',
              'purchase_receipt', v_receipt_id, v_unit, coalesce(nullif(trim(p_location_label), ''), 'Estoque central'), auth.uid());
      v_total := v_total + v_value;
    end if;
  end loop;

  perform set_config('vexo.inventory_reason', '', true);
  update public.purchase_receipts set total_cents = v_total where id = v_receipt_id;
  perform private.purchase_emit_payables(v_receipt_id, v_total, 'purchase_receipt');
  v_status := private.purchase_refresh_status(p_order_id);

  perform private.log_audit(p_tenant_id, 'PURCHASE_RECEIVED', 'purchase_orders', p_order_id::text, null,
    jsonb_build_object('receipt_id', v_receipt_id, 'total_cents', v_total, 'status', v_status));
  return jsonb_build_object('status', 'received', 'receipt_id', v_receipt_id, 'order_status', v_status, 'total_cents', v_total,
    'pending', (select coalesce(sum(quantity_ordered - quantity_received), 0) from public.purchase_order_items where purchase_order_id = p_order_id));
end;
$$;
revoke execute on function public.purchase_receive(uuid, uuid, text, jsonb, text, text) from public, anon;
grant execute on function public.purchase_receive(uuid, uuid, text, jsonb, text, text) to authenticated;

-- Devolução ao fornecedor. p_items: [{item_id, quantity, reason}]
create function public.purchase_return(p_tenant_id uuid, p_order_id uuid, p_idempotency_key text, p_items jsonb, p_notes text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order record;
  v_existing record;
  v_receipt_id uuid;
  v_line record;
  v_inv record;
  v_total bigint := 0;
begin
  perform private.purchases_require(p_tenant_id, 'purchases.manage');
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'invalid_items' using errcode = '22023';
  end if;
  select * into v_order from public.purchase_orders where id = p_order_id and tenant_id = p_tenant_id for update;
  if v_order.id is null then
    raise exception 'purchase order not found for this store' using errcode = 'P0002';
  end if;
  select id, purchase_order_id, kind into v_existing from public.purchase_receipts where tenant_id = p_tenant_id and idempotency_key = p_idempotency_key;
  if v_existing.id is not null then
    if v_existing.purchase_order_id <> p_order_id or v_existing.kind <> 'return' then
      raise exception 'idempotency key already used for another operation' using errcode = '23505';
    end if;
    return jsonb_build_object('status', 'duplicate', 'receipt_id', v_existing.id);
  end if;

  insert into public.purchase_receipts (tenant_id, purchase_order_id, kind, idempotency_key, notes, created_by, created_by_name)
  values (p_tenant_id, p_order_id, 'return', p_idempotency_key, nullif(trim(p_notes), ''), auth.uid(), private.purchase_actor_name())
  returning id into v_receipt_id;

  for v_line in
    select it.*, coalesce(x.quantity, 0) as qty, nullif(trim(x.reason), '') as why
    from jsonb_to_recordset(p_items) as x(item_id uuid, quantity integer, reason text)
    left join public.purchase_order_items it on it.id = x.item_id and it.purchase_order_id = p_order_id
    order by it.position
  loop
    if v_line.id is null then
      raise exception 'item does not belong to this purchase order' using errcode = 'P0002';
    end if;
    if v_line.qty <= 0 or v_line.qty > v_line.quantity_received - v_line.quantity_returned then
      raise exception 'quantity above what was received' using errcode = 'P0001';
    end if;
    select id, stock_quantity into v_inv from public.product_inventory
     where tenant_id = p_tenant_id and product_id = v_line.product_id and variant_id is not distinct from v_line.variant_id
     for update;
    if v_inv.id is null or v_inv.stock_quantity < v_line.qty then
      raise exception 'insufficient_stock' using errcode = 'P0001';
    end if;
    update public.purchase_order_items set quantity_returned = quantity_returned + v_line.qty where id = v_line.id;
    insert into public.purchase_receipt_items (tenant_id, receipt_id, purchase_order_item_id, quantity_returned, unit_landed_cost_cents, reason)
    values (p_tenant_id, v_receipt_id, v_line.id, v_line.qty, v_line.unit_cost_cents, v_line.why);
    perform set_config('vexo.inventory_reason', 'purchase_return', true);
    update public.product_inventory set stock_quantity = stock_quantity - v_line.qty where id = v_inv.id;
    insert into public.inventory_movements (tenant_id, inventory_id, product_id, variant_id, delta, balance_after, reason, reference_type, reference_id, unit_cost_cents, actor_id)
    values (p_tenant_id, v_inv.id, v_line.product_id, v_line.variant_id, -v_line.qty, v_inv.stock_quantity - v_line.qty, 'purchase_return',
            'purchase_receipt', v_receipt_id, v_line.unit_cost_cents, auth.uid());
    v_total := v_total + v_line.qty::bigint * v_line.unit_cost_cents;
  end loop;

  perform set_config('vexo.inventory_reason', '', true);
  update public.purchase_receipts set total_cents = -v_total where id = v_receipt_id;
  -- Crédito com o fornecedor (valor negativo) na mesma condição.
  perform private.purchase_emit_payables(v_receipt_id, -v_total, 'purchase_return');
  perform private.log_audit(p_tenant_id, 'PURCHASE_RETURNED', 'purchase_orders', p_order_id::text, null,
    jsonb_build_object('receipt_id', v_receipt_id, 'total_cents', v_total));
  return jsonb_build_object('status', 'returned', 'receipt_id', v_receipt_id, 'total_cents', v_total);
end;
$$;
revoke execute on function public.purchase_return(uuid, uuid, text, jsonb, text) from public, anon;
grant execute on function public.purchase_return(uuid, uuid, text, jsonb, text) to authenticated;

-- Encerra o pedido: o que falta receber deixa de ser esperado.
create function public.purchase_order_close(p_tenant_id uuid, p_order_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  perform private.purchases_require(p_tenant_id, 'purchases.manage');
  update public.purchase_orders o
     set status = case when exists (select 1 from public.purchase_order_items i where i.purchase_order_id = o.id and i.quantity_received > 0) then 'closed' else 'cancelled' end,
         closed_at = now()
   where o.id = p_order_id and o.tenant_id = p_tenant_id and o.status in ('ordered', 'partially_received')
  returning status into v_status;
  if v_status is null then
    raise exception 'purchase order not open for this store' using errcode = 'P0001';
  end if;
  perform private.log_audit(p_tenant_id, 'PURCHASE_ORDER_CLOSED', 'purchase_orders', p_order_id::text, null, jsonb_build_object('status', v_status));
  return v_status;
end;
$$;
revoke execute on function public.purchase_order_close(uuid, uuid) from public, anon;
grant execute on function public.purchase_order_close(uuid, uuid) to authenticated;

-- Catálogo para montar o pedido (produto simples ou cada variação).
create function public.purchase_catalog(p_tenant_id uuid, p_query text)
returns table (product_id uuid, variant_id uuid, product_name text, variant_label text, sku text, stock_quantity integer, average_cost_cents bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_q text := nullif(trim(coalesce(p_query, '')), '');
begin
  perform private.purchases_require(p_tenant_id, 'purchases.view');
  return query
  with candidates as (
    select p.id as product_id, null::uuid as variant_id, p.name as product_name, null::text as variant_label, p.sku as sku,
           inv.stock_quantity, inv.average_cost_cents
    from public.products p
    left join public.product_inventory inv on inv.product_id = p.id and inv.variant_id is null
    where p.tenant_id = p_tenant_id
      and not exists (select 1 from public.product_variants v where v.product_id = p.id)
    union all
    select p.id, v.id, p.name, private.sales_channel_variant_label(v.id), v.sku, inv.stock_quantity, inv.average_cost_cents
    from public.products p
    join public.product_variants v on v.product_id = p.id
    left join public.product_inventory inv on inv.variant_id = v.id
    where p.tenant_id = p_tenant_id
  )
  select c.product_id, c.variant_id, c.product_name, c.variant_label, c.sku, c.stock_quantity, c.average_cost_cents
  from candidates c
  where v_q is null or c.product_name ilike '%' || v_q || '%' or coalesce(c.sku, '') ilike '%' || v_q || '%'
  order by c.product_name, c.variant_label nulls first
  limit 50;
end;
$$;
revoke execute on function public.purchase_catalog(uuid, text) from public, anon;
grant execute on function public.purchase_catalog(uuid, text) to authenticated;
