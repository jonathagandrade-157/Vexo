-- PDV de balcão — caixa da loja, venda presencial, pagamento registrado
-- pelo operador, movimentação de caixa e baixa de estoque atômica.
--
-- Decisões de desenho (ver docs/runbooks/pdv-balcao.md):
--
-- 1. A venda de balcão NÃO entra em public.orders. orders exige e-mail,
--    telefone e endereço de entrega do comprador, aceita só as origens
--    vexo_checkout/whatsapp e o seu ciclo (PENDING → PAID → PREPARING →
--    SHIPPED → DELIVERED, cancelamento devolvendo estoque, cobrança no
--    Mercado Pago, e-mail de confirmação) não se aplica a uma venda
--    entregue e paga no balcão. O checkout online, create_order_from_cart
--    e update_order_status ficam intocados.
--
-- 2. Reaproveita o catálogo e o estoque existentes: o preço é o da
--    variante (ou do produto simples), promocional quando houver, e a
--    baixa usa o mesmo UPDATE condicional de create_order_from_cart em
--    public.product_inventory (escopado por variant_id, `stock_quantity
--    >= quantidade`), na mesma ordem canônica de travamento
--    (coalesce(variant_id, product_id)). Ausência de linha de estoque
--    continua significando "estoque não controlado".
--
-- 3. Escritas só por funções security definer executáveis por
--    `authenticated`. O operador vem de auth.uid() (nunca de parâmetro) e
--    cada função checa private.has_permission(tenant, 'pos.operate'). As
--    tabelas só têm SELECT via RLS para a equipe com a permissão.
--
-- 4. Idempotência da venda: o navegador gera uma chave por venda e a
--    reenvia em qualquer repetição. A função serializa pela chave
--    (advisory lock de transação) e devolve a venda já gravada quando a
--    chave já existe — um clique duplo ou uma repetição após falha nunca
--    baixa o estoque duas vezes. Reusar a chave com outro conteúdo é
--    rejeitado.
--
-- 5. Um caixa aberto por loja (índice único parcial). Cada venda trava a
--    linha do caixa (FOR UPDATE), então o fechamento nunca calcula o
--    esperado enquanto uma venda está sendo gravada, e nenhuma venda
--    entra num caixa já fechado.
--
-- 6. Sangria e suprimento não existiam no VEXO. O movimento de caixa tem
--    valor com sinal e o esperado é a soma dos movimentos, então esses
--    tipos podem ser acrescentados depois sem mudar o cálculo.

-- ---------------------------------------------------------------------
-- Permissão
-- ---------------------------------------------------------------------
insert into public.permissions (key, group_name, description) values
  ('pos.operate', 'pos', 'Operar o PDV de balcão: abrir e fechar o caixa, vender e ver o histórico');

with role_permission_pairs (role_key, permission_key) as (
  values
    ('OWNER', 'pos.operate'),
    ('ADMIN', 'pos.operate'),
    ('MANAGER', 'pos.operate'),
    ('OPERATOR', 'pos.operate')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from role_permission_pairs rp
join public.roles r on r.key = rp.role_key
join public.permissions p on p.key = rp.permission_key;

-- ---------------------------------------------------------------------
-- Código de barras no catálogo (opcional, aditivo)
-- ---------------------------------------------------------------------
alter table public.products
  add column barcode text,
  add constraint products_barcode_format
    check (barcode is null or (barcode <> '' and barcode = trim(barcode) and char_length(barcode) <= 64));

alter table public.product_variants
  add column barcode text,
  add constraint product_variants_barcode_format
    check (barcode is null or (barcode <> '' and barcode = trim(barcode) and char_length(barcode) <= 64));

create unique index products_tenant_barcode_unique
  on public.products (tenant_id, barcode)
  where barcode is not null;

create unique index product_variants_tenant_barcode_unique
  on public.product_variants (tenant_id, barcode)
  where barcode is not null;

comment on column public.products.barcode is
  'PDV — código de barras (EAN/GTIN ou código interno) do produto simples. Opcional, único por loja quando informado. Produtos com variantes usam product_variants.barcode.';
comment on column public.product_variants.barcode is
  'PDV — código de barras (EAN/GTIN ou código interno) da variante. Opcional, único por loja quando informado.';

-- ---------------------------------------------------------------------
-- Caixas
-- ---------------------------------------------------------------------
create table public.pos_cash_sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  status text not null default 'open' check (status in ('open', 'closed')),
  opening_amount numeric(12, 2) not null check (opening_amount >= 0),
  opened_by uuid references auth.users (id) on delete set null,
  opened_by_name text check (opened_by_name is null or char_length(opened_by_name) <= 200),
  opened_at timestamptz not null default now(),
  closed_by uuid references auth.users (id) on delete set null,
  closed_by_name text check (closed_by_name is null or char_length(closed_by_name) <= 200),
  closed_at timestamptz,
  expected_cash numeric(12, 2),
  counted_cash numeric(12, 2) check (counted_cash is null or counted_cash >= 0),
  cash_difference numeric(12, 2),
  cash_sales_total numeric(12, 2),
  pix_total numeric(12, 2),
  card_total numeric(12, 2),
  sale_count integer,
  closing_note text check (closing_note is null or char_length(closing_note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pos_cash_sessions_closed_snapshot check (
    (status = 'open' and closed_at is null and counted_cash is null and expected_cash is null)
    or (status = 'closed' and closed_at is not null and counted_cash is not null and expected_cash is not null
        and cash_difference = counted_cash - expected_cash)
  )
);

comment on table public.pos_cash_sessions is
  'PDV — um caixa (turno) da loja. Abertura com valor inicial; no fechamento grava um retrato do dinheiro esperado, do contado, da diferença e dos totais de Pix e cartão. Escrita só por pos_open_cash_session/pos_close_cash_session.';

create unique index pos_cash_sessions_one_open_per_tenant
  on public.pos_cash_sessions (tenant_id)
  where status = 'open';

create index pos_cash_sessions_tenant_opened_idx
  on public.pos_cash_sessions (tenant_id, opened_at desc);

alter table public.pos_cash_sessions enable row level security;

create trigger set_updated_at before update on public.pos_cash_sessions
  for each row execute function private.set_updated_at();
create trigger prevent_tenant_id_change before update on public.pos_cash_sessions
  for each row execute function private.prevent_tenant_id_change();

create policy "tenant staff with pos.operate can select cash sessions"
  on public.pos_cash_sessions for select
  to authenticated
  using (private.has_permission(tenant_id, 'pos.operate'));

revoke all on public.pos_cash_sessions from anon, authenticated;
grant select on public.pos_cash_sessions to authenticated;

-- ---------------------------------------------------------------------
-- Vendas
-- ---------------------------------------------------------------------
create sequence public.pos_sales_sale_number_seq;
revoke all on sequence public.pos_sales_sale_number_seq from public, anon, authenticated;

create table public.pos_sales (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  cash_session_id uuid not null references public.pos_cash_sessions (id),
  sale_number text not null unique,
  source text not null default 'pdv' check (source = 'pdv'),
  status text not null default 'completed' check (status = 'completed'),
  operator_id uuid references auth.users (id) on delete set null,
  operator_name text check (operator_name is null or char_length(operator_name) <= 200),
  item_count integer not null check (item_count > 0),
  subtotal numeric(12, 2) not null check (subtotal > 0),
  total numeric(12, 2) not null check (total > 0),
  idempotency_key uuid not null,
  request_hash text not null,
  created_at timestamptz not null default now(),
  constraint pos_sales_total_matches_subtotal check (total = subtotal),
  constraint pos_sales_tenant_idempotency_unique unique (tenant_id, idempotency_key)
);

comment on table public.pos_sales is
  'PDV — venda de balcão concluída. source=pdv, vinculada à loja, ao operador (auth.uid() no momento da venda, com o nome copiado) e ao caixa. idempotency_key é única por loja: a mesma chave sempre devolve esta venda.';

create index pos_sales_tenant_created_idx on public.pos_sales (tenant_id, created_at desc);
create index pos_sales_cash_session_idx on public.pos_sales (cash_session_id);

alter table public.pos_sales enable row level security;

create policy "tenant staff with pos.operate can select pos sales"
  on public.pos_sales for select
  to authenticated
  using (private.has_permission(tenant_id, 'pos.operate'));

revoke all on public.pos_sales from anon, authenticated;
grant select on public.pos_sales to authenticated;

create table public.pos_sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.pos_sales (id) on delete cascade,
  tenant_id uuid not null references public.tenants (id),
  position integer not null check (position >= 0),
  -- set null (nunca cascade): a venda é histórico e sobrevive à exclusão
  -- do produto/variante, como order_items.
  product_id uuid references public.products (id) on delete set null,
  variant_id uuid references public.product_variants (id) on delete set null,
  product_name text not null check (char_length(product_name) > 0),
  variant_label text,
  sku text,
  quantity integer not null check (quantity > 0),
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  subtotal numeric(12, 2) not null check (subtotal >= 0),
  stock_tracked boolean not null,
  created_at timestamptz not null default now(),
  constraint pos_sale_items_subtotal check (subtotal = unit_price * quantity),
  constraint pos_sale_items_position_unique unique (sale_id, position)
);

create index pos_sale_items_tenant_idx on public.pos_sale_items (tenant_id);

alter table public.pos_sale_items enable row level security;

create policy "tenant staff with pos.operate can select pos sale items"
  on public.pos_sale_items for select
  to authenticated
  using (private.has_permission(tenant_id, 'pos.operate'));

revoke all on public.pos_sale_items from anon, authenticated;
grant select on public.pos_sale_items to authenticated;

create table public.pos_sale_payments (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null unique references public.pos_sales (id) on delete cascade,
  tenant_id uuid not null references public.tenants (id),
  method text not null check (method in ('cash', 'pix', 'card')),
  amount numeric(12, 2) not null check (amount > 0),
  received_amount numeric(12, 2) not null,
  change_amount numeric(12, 2) not null check (change_amount >= 0),
  -- 'manual' = o operador declarou o recebimento (Pix/cartão sem
  -- integração com adquirente ou PSP). NULL para dinheiro.
  confirmation text check (confirmation is null or confirmation = 'manual'),
  confirmed_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint pos_sale_payments_received_covers check (received_amount = amount + change_amount),
  constraint pos_sale_payments_change_only_cash check (method = 'cash' or change_amount = 0),
  constraint pos_sale_payments_manual_confirmation check (
    (method = 'cash' and confirmation is null)
    or (method in ('pix', 'card') and confirmation is not null and confirmation = 'manual')
  )
);

comment on table public.pos_sale_payments is
  'PDV — recebimento da venda (um por venda nesta versão). Dinheiro guarda o valor recebido e o troco; Pix e cartão são marcados confirmation=manual porque o operador registra o recebimento sem integração.';

create index pos_sale_payments_tenant_idx on public.pos_sale_payments (tenant_id);

alter table public.pos_sale_payments enable row level security;

create policy "tenant staff with pos.operate can select pos sale payments"
  on public.pos_sale_payments for select
  to authenticated
  using (private.has_permission(tenant_id, 'pos.operate'));

revoke all on public.pos_sale_payments from anon, authenticated;
grant select on public.pos_sale_payments to authenticated;

-- ---------------------------------------------------------------------
-- Movimentos de caixa (valor com sinal; esperado = soma)
-- ---------------------------------------------------------------------
create table public.pos_cash_movements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  cash_session_id uuid not null references public.pos_cash_sessions (id),
  kind text not null check (kind in ('opening', 'sale')),
  amount numeric(12, 2) not null,
  sale_id uuid unique references public.pos_sales (id),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint pos_cash_movements_kind_shape check (
    (kind = 'opening' and sale_id is null and amount >= 0)
    or (kind = 'sale' and sale_id is not null and amount > 0)
  )
);

comment on table public.pos_cash_movements is
  'PDV — entrada e saída de dinheiro da gaveta. opening = fundo de troco; sale = valor líquido de uma venda em dinheiro (recebido menos troco). Pix e cartão não movimentam a gaveta.';

create unique index pos_cash_movements_one_opening
  on public.pos_cash_movements (cash_session_id)
  where kind = 'opening';
create index pos_cash_movements_session_idx on public.pos_cash_movements (cash_session_id);
create index pos_cash_movements_tenant_idx on public.pos_cash_movements (tenant_id);

alter table public.pos_cash_movements enable row level security;

create policy "tenant staff with pos.operate can select cash movements"
  on public.pos_cash_movements for select
  to authenticated
  using (private.has_permission(tenant_id, 'pos.operate'));

revoke all on public.pos_cash_movements from anon, authenticated;
grant select on public.pos_cash_movements to authenticated;

-- ---------------------------------------------------------------------
-- Helpers privados
-- ---------------------------------------------------------------------
create function private.pos_require_operator(p_tenant_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.has_permission(p_tenant_id, 'pos.operate') then
    raise exception 'insufficient permission to operate the point of sale' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.tenants t
    where t.id = p_tenant_id and t.status not in ('suspended', 'deleted')
  ) then
    raise exception 'store is not available' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function private.pos_require_operator(uuid) from public;

create function private.pos_current_user_name()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select left(coalesce(nullif(trim(p.full_name), ''), p.email), 200)
  from public.profiles p
  where p.id = auth.uid();
$$;

revoke all on function private.pos_current_user_name() from public;

create function private.pos_session_totals(p_cash_session_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'openingAmount', coalesce((select sum(m.amount) from public.pos_cash_movements m where m.cash_session_id = p_cash_session_id and m.kind = 'opening'), 0),
    'cashSalesTotal', coalesce((select sum(m.amount) from public.pos_cash_movements m where m.cash_session_id = p_cash_session_id and m.kind = 'sale'), 0),
    'expectedCash', coalesce((select sum(m.amount) from public.pos_cash_movements m where m.cash_session_id = p_cash_session_id), 0),
    'pixTotal', coalesce((select sum(pp.amount) from public.pos_sale_payments pp join public.pos_sales s on s.id = pp.sale_id where s.cash_session_id = p_cash_session_id and pp.method = 'pix'), 0),
    'cardTotal', coalesce((select sum(pp.amount) from public.pos_sale_payments pp join public.pos_sales s on s.id = pp.sale_id where s.cash_session_id = p_cash_session_id and pp.method = 'card'), 0),
    'salesTotal', coalesce((select sum(s.total) from public.pos_sales s where s.cash_session_id = p_cash_session_id), 0),
    'saleCount', (select count(*) from public.pos_sales s where s.cash_session_id = p_cash_session_id)
  );
$$;

revoke all on function private.pos_session_totals(uuid) from public;

-- ---------------------------------------------------------------------
-- Abrir caixa
-- ---------------------------------------------------------------------
create function public.pos_open_cash_session(p_tenant_id uuid, p_opening_amount numeric)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session_id uuid;
begin
  perform private.pos_require_operator(p_tenant_id);

  if p_opening_amount is null or p_opening_amount < 0 or p_opening_amount > 1000000
     or p_opening_amount <> round(p_opening_amount, 2) then
    raise exception 'invalid opening amount' using errcode = '22023';
  end if;

  begin
    insert into public.pos_cash_sessions (tenant_id, opening_amount, opened_by, opened_by_name)
    values (p_tenant_id, p_opening_amount, auth.uid(), private.pos_current_user_name())
    returning id into v_session_id;
  exception when unique_violation then
    raise exception 'a cash session is already open for this store' using errcode = 'P0001';
  end;

  insert into public.pos_cash_movements (tenant_id, cash_session_id, kind, amount, created_by)
  values (p_tenant_id, v_session_id, 'opening', p_opening_amount, auth.uid());

  perform private.log_audit(
    p_tenant_id, 'POS_CASH_SESSION_OPENED', 'pos_cash_sessions', v_session_id::text,
    null, jsonb_build_object('opening_amount', p_opening_amount)
  );

  return v_session_id;
end;
$$;

comment on function public.pos_open_cash_session(uuid, numeric) is
  'PDV — abre o caixa da loja com o valor inicial (fundo de troco). Exige pos.operate; o operador é auth.uid(). Um caixa aberto por loja.';

revoke execute on function public.pos_open_cash_session(uuid, numeric) from public, anon;
grant execute on function public.pos_open_cash_session(uuid, numeric) to authenticated;

-- ---------------------------------------------------------------------
-- Resumo do caixa (fonte única do esperado — tela e fechamento)
-- ---------------------------------------------------------------------
create function public.pos_cash_session_summary(p_tenant_id uuid, p_cash_session_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_session public.pos_cash_sessions;
begin
  perform private.pos_require_operator(p_tenant_id);

  select * into v_session from public.pos_cash_sessions
  where id = p_cash_session_id and tenant_id = p_tenant_id;
  if v_session.id is null then
    raise exception 'cash session not found for this store' using errcode = 'P0002';
  end if;

  return private.pos_session_totals(v_session.id) || jsonb_build_object(
    'id', v_session.id,
    'status', v_session.status,
    'openedAt', v_session.opened_at,
    'openedByName', v_session.opened_by_name,
    'closedAt', v_session.closed_at,
    'closedByName', v_session.closed_by_name,
    'countedCash', v_session.counted_cash,
    'cashDifference', v_session.cash_difference,
    'closingNote', v_session.closing_note
  ) || case
    -- Caixa fechado: o retrato gravado no fechamento é a autoridade.
    when v_session.status = 'closed' then jsonb_build_object(
      'expectedCash', v_session.expected_cash,
      'cashSalesTotal', v_session.cash_sales_total,
      'pixTotal', v_session.pix_total,
      'cardTotal', v_session.card_total,
      'saleCount', v_session.sale_count
    )
    else '{}'::jsonb
  end;
end;
$$;

revoke execute on function public.pos_cash_session_summary(uuid, uuid) from public, anon;
grant execute on function public.pos_cash_session_summary(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Busca no catálogo (nome, SKU ou código de barras)
-- ---------------------------------------------------------------------
create function public.pos_search_catalog(p_tenant_id uuid, p_query text)
returns table (
  product_id uuid,
  variant_id uuid,
  product_name text,
  variant_label text,
  sku text,
  barcode text,
  unit_price numeric,
  stock_quantity integer,
  exact_match boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_query text := trim(coalesce(p_query, ''));
  v_pattern text;
begin
  perform private.pos_require_operator(p_tenant_id);

  if char_length(v_query) < 2 or char_length(v_query) > 100 then
    return;
  end if;

  v_pattern := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  return query
  with sellable as (
    -- Produto simples: ativo e sem nenhuma variante cadastrada (mesma regra
    -- de create_order_from_cart, que exige variante quando ela existe).
    select
      p.id as product_id, null::uuid as variant_id, p.name as product_name, null::text as variant_label,
      p.sku, p.barcode, coalesce(p.promotional_price, p.price) as unit_price,
      inv.stock_quantity
    from public.products p
    left join public.product_inventory inv
      on inv.product_id = p.id and inv.tenant_id = p.tenant_id and inv.variant_id is null
    where p.tenant_id = p_tenant_id
      and p.status = 'active'
      and not exists (select 1 from public.product_variants pv where pv.product_id = p.id and pv.tenant_id = p_tenant_id)
    union all
    select
      p.id, v.id, p.name,
      (select string_agg(pov.value, ' / ' order by po.position)
         from public.product_variant_options pvo
         join public.product_option_values pov on pov.id = pvo.product_option_value_id
         join public.product_options po on po.id = pov.product_option_id
        where pvo.variant_id = v.id),
      v.sku, v.barcode, coalesce(v.promotional_price, v.price),
      inv.stock_quantity
    from public.product_variants v
    join public.products p on p.id = v.product_id and p.tenant_id = v.tenant_id
    left join public.product_inventory inv
      on inv.variant_id = v.id and inv.tenant_id = v.tenant_id
    where v.tenant_id = p_tenant_id
      and v.is_active
      and p.status = 'active'
  )
  select s.product_id, s.variant_id, s.product_name, s.variant_label, s.sku, s.barcode,
         s.unit_price, s.stock_quantity,
         (s.sku = v_query or s.barcode = v_query) as exact_match
  from sellable s
  where s.sku = v_query
     or s.barcode = v_query
     or s.product_name ilike v_pattern
     or s.sku ilike v_pattern
  order by (s.sku = v_query or s.barcode = v_query) desc nulls last, s.product_name, s.variant_label nulls first
  limit 40;
end;
$$;

comment on function public.pos_search_catalog(uuid, text) is
  'PDV — produtos vendáveis da loja por nome (contém), SKU (exato ou contém) ou código de barras (exato). Uma linha por variante ativa; produto simples só quando não tem variantes. stock_quantity NULL = estoque não controlado.';

revoke execute on function public.pos_search_catalog(uuid, text) from public, anon;
grant execute on function public.pos_search_catalog(uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- Finalizar venda (atômica e idempotente)
-- ---------------------------------------------------------------------
create function public.pos_finalize_sale(
  p_tenant_id uuid,
  p_cash_session_id uuid,
  p_idempotency_key uuid,
  p_items jsonb,
  p_payment_method text,
  p_received_amount numeric,
  p_expected_total numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing public.pos_sales;
  v_session public.pos_cash_sessions;
  v_normalized jsonb;
  v_request_hash text;
  v_sale_id uuid;
  v_sale_number text;
  v_item record;
  v_position integer := 0;
  v_total numeric(12, 2) := 0;
  v_unit_price numeric(12, 2);
  v_variant_label text;
  v_stock_tracked boolean;
  v_received numeric(12, 2);
  v_change numeric(12, 2);
  v_payment record;
begin
  perform private.pos_require_operator(p_tenant_id);

  if p_idempotency_key is null then
    raise exception 'idempotency key is required' using errcode = '22023';
  end if;
  if p_cash_session_id is null then
    raise exception 'cash session is required' using errcode = '22023';
  end if;
  if p_payment_method is null or p_payment_method not in ('cash', 'pix', 'card') then
    raise exception 'invalid payment method' using errcode = '22023';
  end if;
  if p_expected_total is null or p_expected_total <= 0 or p_expected_total <> round(p_expected_total, 2) then
    raise exception 'invalid expected total' using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array'
     or jsonb_array_length(p_items) = 0
     or jsonb_array_length(p_items) > 100 then
    raise exception 'sale must have between 1 and 100 items' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) e
    where jsonb_typeof(e) <> 'object'
       or jsonb_typeof(e->'product_id') <> 'string'
       or (e ? 'variant_id' and jsonb_typeof(e->'variant_id') not in ('string', 'null'))
       or jsonb_typeof(e->'quantity') <> 'number'
       or (e->>'quantity')::numeric <> trunc((e->>'quantity')::numeric)
       or (e->>'quantity')::numeric < 1
       or (e->>'quantity')::numeric > 999
  ) then
    raise exception 'invalid sale item' using errcode = '22023';
  end if;

  -- Itens repetidos da mesma variante viram uma linha; a ordem canônica é
  -- a mesma de create_order_from_cart (evita deadlock entre vendas e
  -- pedidos online que disputam as mesmas linhas de estoque).
  select coalesce(jsonb_agg(jsonb_build_object('product_id', n.product_id, 'variant_id', n.variant_id, 'quantity', n.quantity)
                            order by coalesce(n.variant_id, n.product_id), n.product_id), '[]'::jsonb)
  into v_normalized
  from (
    select (e->>'product_id')::uuid as product_id,
           nullif(e->>'variant_id', '')::uuid as variant_id,
           sum((e->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(p_items) e
    group by 1, 2
  ) n;

  if exists (select 1 from jsonb_array_elements(v_normalized) e where (e->>'quantity')::integer > 999) then
    raise exception 'invalid sale item' using errcode = '22023';
  end if;

  v_request_hash := md5(jsonb_build_object(
    'session', p_cash_session_id,
    'items', v_normalized,
    'method', p_payment_method,
    'received', case when p_payment_method = 'cash' then round(p_received_amount, 2) else null end,
    'expected', p_expected_total
  )::text);

  -- Serializa repetições da mesma venda (clique duplo, retry após timeout).
  perform pg_advisory_xact_lock(hashtextextended('pos_sale:' || p_tenant_id::text || ':' || p_idempotency_key::text, 0));

  select * into v_existing from public.pos_sales
  where tenant_id = p_tenant_id and idempotency_key = p_idempotency_key;
  if v_existing.id is not null then
    if v_existing.request_hash <> v_request_hash then
      raise exception 'idempotency key was already used for a different sale' using errcode = 'P0001';
    end if;
    select * into v_payment from public.pos_sale_payments where sale_id = v_existing.id;
    return jsonb_build_object(
      'saleId', v_existing.id,
      'saleNumber', v_existing.sale_number,
      'total', v_existing.total,
      'paymentMethod', v_payment.method,
      'receivedAmount', v_payment.received_amount,
      'changeAmount', v_payment.change_amount,
      'replayed', true
    );
  end if;

  -- Trava o caixa: nenhuma venda entra depois do fechamento e o
  -- fechamento nunca calcula o esperado no meio de uma venda.
  select * into v_session from public.pos_cash_sessions
  where id = p_cash_session_id and tenant_id = p_tenant_id
  for update;
  if v_session.id is null then
    raise exception 'cash session not found for this store' using errcode = 'P0002';
  end if;
  if v_session.status <> 'open' then
    raise exception 'cash session is closed' using errcode = 'P0001';
  end if;

  v_sale_number := 'PDV' || lpad(nextval('public.pos_sales_sale_number_seq')::text, 6, '0');

  insert into public.pos_sales (
    tenant_id, cash_session_id, sale_number, operator_id, operator_name,
    item_count, subtotal, total, idempotency_key, request_hash
  ) values (
    p_tenant_id, v_session.id, v_sale_number, auth.uid(), private.pos_current_user_name(),
    1, 0.01, 0.01, p_idempotency_key, v_request_hash
  )
  returning id into v_sale_id;

  for v_item in
    select
      (e->>'product_id')::uuid as product_id,
      nullif(e->>'variant_id', '')::uuid as variant_id,
      (e->>'quantity')::integer as quantity,
      p.id as product_row_id, p.name, p.price as product_price, p.promotional_price as product_promotional_price,
      p.status as product_status, p.sku as product_sku,
      v.id as variant_row_id, v.product_id as variant_product_id, v.is_active as variant_is_active,
      v.price as variant_price, v.promotional_price as variant_promotional_price, v.sku as variant_sku
    from jsonb_array_elements(v_normalized) e
    left join public.products p on p.id = (e->>'product_id')::uuid and p.tenant_id = p_tenant_id
    left join public.product_variants v on v.id = nullif(e->>'variant_id', '')::uuid and v.tenant_id = p_tenant_id
    order by coalesce(nullif(e->>'variant_id', '')::uuid, (e->>'product_id')::uuid), (e->>'product_id')::uuid
  loop
    if v_item.product_row_id is null or v_item.product_status <> 'active' then
      raise exception 'product is not available for this store' using errcode = 'P0001';
    end if;

    v_variant_label := null;
    if v_item.variant_id is not null then
      if v_item.variant_row_id is null
         or v_item.variant_product_id <> v_item.product_id
         or not v_item.variant_is_active then
        raise exception 'the selected option for product % is no longer available', v_item.name using errcode = 'P0001';
      end if;
      v_unit_price := coalesce(v_item.variant_promotional_price, v_item.variant_price);
      select string_agg(pov.value, ' / ' order by po.position)
      into v_variant_label
      from public.product_variant_options pvo
      join public.product_option_values pov on pov.id = pvo.product_option_value_id
      join public.product_options po on po.id = pov.product_option_id
      where pvo.variant_id = v_item.variant_id;
    else
      if exists (
        select 1 from public.product_variants pv
        where pv.product_id = v_item.product_id and pv.tenant_id = p_tenant_id
      ) then
        raise exception 'this product requires selecting a variant' using errcode = 'P0001';
      end if;
      v_unit_price := coalesce(v_item.product_promotional_price, v_item.product_price);
    end if;

    v_stock_tracked := false;
    if exists (
      select 1 from public.product_inventory
      where product_id = v_item.product_id
        and tenant_id = p_tenant_id
        and variant_id is not distinct from v_item.variant_id
    ) then
      update public.product_inventory
      set stock_quantity = stock_quantity - v_item.quantity,
          updated_at = now()
      where product_id = v_item.product_id
        and tenant_id = p_tenant_id
        and variant_id is not distinct from v_item.variant_id
        and stock_quantity >= v_item.quantity;
      if not found then
        raise exception 'insufficient stock for product %', v_item.name using errcode = 'P0001';
      end if;
      v_stock_tracked := true;
    end if;

    insert into public.pos_sale_items (
      sale_id, tenant_id, position, product_id, variant_id, product_name, variant_label, sku,
      quantity, unit_price, subtotal, stock_tracked
    ) values (
      v_sale_id, p_tenant_id, v_position, v_item.product_id, v_item.variant_id, v_item.name, v_variant_label,
      coalesce(v_item.variant_sku, case when v_item.variant_id is null then v_item.product_sku end),
      v_item.quantity, v_unit_price, v_unit_price * v_item.quantity, v_stock_tracked
    );

    v_total := v_total + v_unit_price * v_item.quantity;
    v_position := v_position + 1;
  end loop;

  if v_total <= 0 then
    raise exception 'sale total must be greater than zero' using errcode = 'P0001';
  end if;
  -- O operador cobrou o total que a tela mostrou; se o preço mudou no
  -- catálogo nesse intervalo, a venda inteira é desfeita.
  if v_total <> p_expected_total then
    raise exception 'sale total changed, review the sale before charging' using errcode = 'P0001';
  end if;

  if p_payment_method = 'cash' then
    if p_received_amount is null or p_received_amount <> round(p_received_amount, 2) or p_received_amount > 1000000 then
      raise exception 'invalid received amount' using errcode = '22023';
    end if;
    if p_received_amount < v_total then
      raise exception 'received amount is less than the sale total' using errcode = 'P0001';
    end if;
    v_received := p_received_amount;
    v_change := p_received_amount - v_total;
  else
    v_received := v_total;
    v_change := 0;
  end if;

  update public.pos_sales
  set item_count = v_position, subtotal = v_total, total = v_total
  where id = v_sale_id;

  insert into public.pos_sale_payments (
    sale_id, tenant_id, method, amount, received_amount, change_amount, confirmation, confirmed_by
  ) values (
    v_sale_id, p_tenant_id, p_payment_method, v_total, v_received, v_change,
    case when p_payment_method in ('pix', 'card') then 'manual' end,
    auth.uid()
  );

  if p_payment_method = 'cash' then
    insert into public.pos_cash_movements (tenant_id, cash_session_id, kind, amount, sale_id, created_by)
    values (p_tenant_id, v_session.id, 'sale', v_total, v_sale_id, auth.uid());
  end if;

  perform private.log_audit(
    p_tenant_id, 'POS_SALE_COMPLETED', 'pos_sales', v_sale_id::text,
    null,
    jsonb_build_object('sale_number', v_sale_number, 'total', v_total, 'payment_method', p_payment_method,
                       'item_count', v_position, 'cash_session_id', v_session.id)
  );

  return jsonb_build_object(
    'saleId', v_sale_id,
    'saleNumber', v_sale_number,
    'total', v_total,
    'paymentMethod', p_payment_method,
    'receivedAmount', v_received,
    'changeAmount', v_change,
    'replayed', false
  );
end;
$$;

comment on function public.pos_finalize_sale(uuid, uuid, uuid, jsonb, text, numeric, numeric) is
  'PDV — grava numa única transação a venda (source=pdv), os itens, o pagamento, o movimento de caixa (dinheiro) e a baixa de estoque. Idempotente por (loja, chave): a mesma chave devolve a mesma venda com replayed=true, sem nova baixa. Preço e total sempre recalculados no servidor; p_expected_total precisa bater com o total recalculado.';

revoke execute on function public.pos_finalize_sale(uuid, uuid, uuid, jsonb, text, numeric, numeric) from public, anon;
grant execute on function public.pos_finalize_sale(uuid, uuid, uuid, jsonb, text, numeric, numeric) to authenticated;

-- ---------------------------------------------------------------------
-- Fechar caixa
-- ---------------------------------------------------------------------
create function public.pos_close_cash_session(
  p_tenant_id uuid,
  p_cash_session_id uuid,
  p_counted_cash numeric,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session public.pos_cash_sessions;
  v_totals jsonb;
  v_expected numeric(12, 2);
begin
  perform private.pos_require_operator(p_tenant_id);

  if p_counted_cash is null or p_counted_cash < 0 or p_counted_cash > 10000000
     or p_counted_cash <> round(p_counted_cash, 2) then
    raise exception 'invalid counted cash amount' using errcode = '22023';
  end if;
  if p_note is not null and char_length(p_note) > 500 then
    raise exception 'closing note is too long' using errcode = '22023';
  end if;

  select * into v_session from public.pos_cash_sessions
  where id = p_cash_session_id and tenant_id = p_tenant_id
  for update;
  if v_session.id is null then
    raise exception 'cash session not found for this store' using errcode = 'P0002';
  end if;
  if v_session.status <> 'open' then
    raise exception 'cash session is closed' using errcode = 'P0001';
  end if;

  v_totals := private.pos_session_totals(v_session.id);
  v_expected := (v_totals->>'expectedCash')::numeric;

  update public.pos_cash_sessions
  set status = 'closed',
      closed_by = auth.uid(),
      closed_by_name = private.pos_current_user_name(),
      closed_at = now(),
      expected_cash = v_expected,
      counted_cash = p_counted_cash,
      cash_difference = p_counted_cash - v_expected,
      cash_sales_total = (v_totals->>'cashSalesTotal')::numeric,
      pix_total = (v_totals->>'pixTotal')::numeric,
      card_total = (v_totals->>'cardTotal')::numeric,
      sale_count = (v_totals->>'saleCount')::integer,
      closing_note = nullif(trim(p_note), '')
  where id = v_session.id;

  perform private.log_audit(
    p_tenant_id, 'POS_CASH_SESSION_CLOSED', 'pos_cash_sessions', v_session.id::text,
    null,
    jsonb_build_object('expected_cash', v_expected, 'counted_cash', p_counted_cash,
                       'cash_difference', p_counted_cash - v_expected,
                       'pix_total', v_totals->'pixTotal', 'card_total', v_totals->'cardTotal',
                       'sale_count', v_totals->'saleCount')
  );

  return public.pos_cash_session_summary(p_tenant_id, v_session.id);
end;
$$;

comment on function public.pos_close_cash_session(uuid, uuid, numeric, text) is
  'PDV — fecha o caixa: grava o dinheiro esperado (soma dos movimentos: abertura + vendas em dinheiro), o contado, a diferença e os totais de Pix e cartão. Trava a linha do caixa, então não corre contra uma venda em andamento.';

revoke execute on function public.pos_close_cash_session(uuid, uuid, numeric, text) from public, anon;
grant execute on function public.pos_close_cash_session(uuid, uuid, numeric, text) to authenticated;
