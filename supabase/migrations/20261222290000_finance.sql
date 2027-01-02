-- Financeiro do lojista: contas a pagar e receber, liquidação parcial,
-- estorno, previsão x realizado e conciliação de extrato/repasse (JON-189).
--
-- Um título (finance_titles) por parcela, nascido automaticamente das
-- fontes que já existem — nunca digitado em duplicidade:
--   compra recebida (accounts_payable_events, JON-186)  → a pagar
--   devolução ao fornecedor (crédito)                   → a receber do fornecedor
--   venda do PDV: dinheiro/Pix liquidados no ato;
--                 cartão a receber em D+30 da adquirente → a receber
--   pós-venda: cobrança da diferença / reembolso        → a receber / a pagar
--   pedido do site (aprovado liquida; estornado estorna) → a receber
--   pedido de marketplace pago (repasse a conciliar)    → a receber
-- A assinatura SaaS do lojista (billing_*) NÃO entra aqui: é a relação do
-- lojista com o VEXO, não com os clientes e fornecedores dele.
--
-- Conciliação: importar um extrato bancário ou um relatório de repasse
-- identificado (hash do arquivo: o mesmo arquivo duas vezes não duplica);
-- cada linha casa com um título pela referência; diferença (ex.: esperado
-- R$ 80, chegou R$ 77) fica registrada na linha e no título até alguém
-- classificá-la (taxa, frete, ajuste) ou reabrir; reprocessar tenta de novo
-- só as linhas sem par.

insert into public.permissions (key, group_name, description) values
  ('finance.view', 'finance', 'Ver contas a pagar e receber, fluxo de caixa e conciliação'),
  ('finance.manage', 'finance', 'Liquidar, estornar, importar extratos e revisar diferenças');

with role_permission_pairs (role_key, permission_key) as (
  values
    ('OWNER', 'finance.view'), ('OWNER', 'finance.manage'),
    ('ADMIN', 'finance.view'), ('ADMIN', 'finance.manage'),
    ('MANAGER', 'finance.view')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from role_permission_pairs rp
join public.roles r on r.key = rp.role_key
join public.permissions p on p.key = rp.permission_key;

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------

create table public.finance_counters (
  tenant_id uuid primary key references public.tenants (id),
  last_title integer not null default 0
);

create table public.finance_titles (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  code text not null,
  direction text not null check (direction in ('payable', 'receivable')),
  source_type text not null check (source_type in (
    'purchase_payable', 'purchase_credit', 'pos_sale', 'after_sales', 'site_order', 'channel_order', 'manual')),
  source_id uuid,
  source_ref text,
  counterparty text,
  description text not null,
  installment integer not null default 1 check (installment >= 1),
  installments integer not null default 1 check (installments >= installment),
  due_date date not null,
  amount_cents bigint not null check (amount_cents > 0),
  paid_cents bigint not null default 0,
  adjusted_cents bigint not null default 0,
  status text not null default 'open' check (status in ('open', 'partial', 'paid', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint finance_titles_code unique (tenant_id, code),
  constraint finance_titles_balance check (paid_cents >= 0 and adjusted_cents >= 0 and paid_cents + adjusted_cents <= amount_cents)
);
create unique index finance_titles_source on public.finance_titles (source_type, source_id, installment) where source_id is not null;
create index finance_titles_tenant_due on public.finance_titles (tenant_id, due_date) where status in ('open', 'partial');
create index finance_titles_source_ref on public.finance_titles (tenant_id, source_ref);

create table public.finance_settlements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  title_id uuid not null references public.finance_titles (id),
  amount_cents bigint not null check (amount_cents <> 0),
  settled_on date not null,
  method text not null check (method in ('cash', 'pix', 'card', 'bank_transfer', 'boleto', 'marketplace_payout', 'other')),
  reversal_of uuid unique references public.finance_settlements (id),
  statement_line_id uuid,
  idempotency_key text,
  note text check (note is null or char_length(note) <= 500),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint finance_settlements_reversal_negative check ((reversal_of is null and amount_cents > 0) or (reversal_of is not null and amount_cents < 0))
);
create unique index finance_settlements_key on public.finance_settlements (tenant_id, idempotency_key) where idempotency_key is not null;
create index finance_settlements_title on public.finance_settlements (title_id);
create index finance_settlements_tenant_date on public.finance_settlements (tenant_id, settled_on);

create table public.finance_statement_imports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  kind text not null check (kind in ('bank', 'payout')),
  file_name text not null check (char_length(file_name) between 1 and 200),
  file_hash text not null check (file_hash ~ '^[0-9a-f]{64}$'),
  line_count integer not null default 0,
  imported_by uuid references auth.users (id) on delete set null,
  imported_at timestamptz not null default now(),
  constraint finance_statement_imports_hash unique (tenant_id, file_hash)
);

create table public.finance_statement_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  import_id uuid not null references public.finance_statement_imports (id) on delete cascade,
  line_no integer not null check (line_no >= 1),
  occurred_on date not null,
  description text,
  reference text,
  batch text,
  -- Banco: amount_cents com sinal (+ entrada, − saída).
  -- Repasse: bruto, taxa, frete, ajuste e líquido (líquido = o que caiu).
  amount_cents bigint not null,
  gross_cents bigint,
  fee_cents bigint,
  shipping_cents bigint,
  adjustment_cents bigint,
  status text not null default 'unmatched' check (status in ('unmatched', 'matched', 'difference', 'resolved', 'ignored')),
  title_id uuid references public.finance_titles (id),
  expected_cents bigint,
  difference_cents bigint,
  resolution text check (resolution is null or resolution in ('fee', 'shipping', 'adjustment', 'reopened', 'ignored')),
  resolved_by uuid references auth.users (id) on delete set null,
  resolved_at timestamptz,
  constraint finance_statement_lines_no unique (import_id, line_no)
);
create index finance_statement_lines_tenant_status on public.finance_statement_lines (tenant_id, status);
alter table public.finance_settlements add constraint finance_settlements_line foreign key (statement_line_id) references public.finance_statement_lines (id);

create table public.finance_adjustments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  title_id uuid not null references public.finance_titles (id),
  statement_line_id uuid references public.finance_statement_lines (id),
  kind text not null check (kind in ('fee', 'shipping', 'adjustment')),
  amount_cents bigint not null check (amount_cents > 0),
  note text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

do $$
declare
  t text;
begin
  create trigger set_updated_at before update on public.finance_titles for each row execute function private.set_updated_at();
  foreach t in array array['finance_titles', 'finance_settlements', 'finance_statement_imports', 'finance_statement_lines', 'finance_adjustments'] loop
    execute format('create trigger prevent_tenant_id_change before update on public.%I for each row execute function private.prevent_tenant_id_change()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy "tenant staff with finance.view can select" on public.%I for select to authenticated
      using (private.has_permission(tenant_id, 'finance.view') or private.is_platform_admin())$p$, t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
  alter table public.finance_counters enable row level security;
  revoke all on public.finance_counters from anon, authenticated;
end;
$$;

-- ---------------------------------------------------------------------
-- Núcleo
-- ---------------------------------------------------------------------

create function private.finance_title_code(p_tenant_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  insert into public.finance_counters (tenant_id, last_title) values (p_tenant_id, 1)
  on conflict (tenant_id) do update set last_title = public.finance_counters.last_title + 1
  returning last_title into v_n;
  return 'FIN-' || lpad(v_n::text, 6, '0');
end;
$$;
revoke all on function private.finance_title_code(uuid) from public;

-- Cria o título uma única vez por (fonte, parcela). Devolve o id.
create function private.finance_upsert_title(
  p_tenant_id uuid, p_direction text, p_source_type text, p_source_id uuid, p_source_ref text, p_counterparty text,
  p_description text, p_installment integer, p_installments integer, p_due date, p_amount bigint
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select id into v_id from public.finance_titles
   where source_type = p_source_type and source_id = p_source_id and installment = p_installment;
  if v_id is not null or p_amount <= 0 then
    return v_id;
  end if;
  insert into public.finance_titles (tenant_id, code, direction, source_type, source_id, source_ref, counterparty, description,
                                     installment, installments, due_date, amount_cents)
  values (p_tenant_id, private.finance_title_code(p_tenant_id), p_direction, p_source_type, p_source_id, p_source_ref,
          left(p_counterparty, 200), left(p_description, 300), p_installment, p_installments, p_due, p_amount)
  on conflict do nothing
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function private.finance_upsert_title(uuid, text, text, uuid, text, text, text, integer, integer, date, bigint) from public;

-- Recalcula pago e situação; espelha a parcela de compra (contrato JON-186).
create function private.finance_refresh_title(p_title_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_t record;
  v_paid bigint;
begin
  select * into v_t from public.finance_titles where id = p_title_id for update;
  v_paid := coalesce((select sum(amount_cents) from public.finance_settlements where title_id = p_title_id), 0);
  update public.finance_titles
     set paid_cents = v_paid,
         status = case
           when status = 'cancelled' then 'cancelled'
           when v_paid + adjusted_cents >= amount_cents then 'paid'
           when v_paid + adjusted_cents > 0 then 'partial'
           else 'open' end
   where id = p_title_id;
  if v_t.source_type in ('purchase_payable', 'purchase_credit') then
    update public.accounts_payable_events e
       set status = case when (select status from public.finance_titles where id = p_title_id) = 'paid' then 'settled' else 'open' end
     where e.id = v_t.source_id;
  end if;
end;
$$;
revoke all on function private.finance_refresh_title(uuid) from public;

create function private.finance_add_settlement(
  p_title_id uuid, p_amount bigint, p_on date, p_method text, p_key text, p_note text, p_line uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_t record;
  v_id uuid;
begin
  select * into v_t from public.finance_titles where id = p_title_id for update;
  if v_t.status = 'cancelled' then
    raise exception 'title is cancelled' using errcode = 'P0001';
  end if;
  if p_amount <= 0 or p_amount > v_t.amount_cents - v_t.paid_cents - v_t.adjusted_cents then
    raise exception 'amount above the open balance' using errcode = 'P0001';
  end if;
  insert into public.finance_settlements (tenant_id, title_id, amount_cents, settled_on, method, statement_line_id, idempotency_key, note, created_by)
  values (v_t.tenant_id, p_title_id, p_amount, p_on, p_method, p_line, p_key, p_note, auth.uid())
  returning id into v_id;
  perform private.finance_refresh_title(p_title_id);
  return v_id;
end;
$$;
revoke all on function private.finance_add_settlement(uuid, bigint, date, text, text, text, uuid) from public;

create function private.finance_today()
returns date
language sql
stable
as $$ select (now() at time zone 'America/Sao_Paulo')::date $$;

-- ---------------------------------------------------------------------
-- Fontes → títulos (gatilhos; nunca bloqueiam a operação de origem por
-- regra financeira: só criam/atualizam títulos)
-- ---------------------------------------------------------------------

create function private.finance_from_purchase()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_supplier text;
  v_number integer;
begin
  select s.name, o.number into v_supplier, v_number
    from public.purchase_orders o join public.suppliers s on s.id = o.supplier_id where o.id = new.purchase_order_id;
  if new.amount_cents > 0 then
    perform private.finance_upsert_title(new.tenant_id, 'payable', 'purchase_payable', new.id, 'PC-' || v_number, v_supplier,
      'Compra #' || v_number || ' · parcela ' || new.installment || '/' || new.installments, 1, 1, new.due_date, new.amount_cents);
  else
    perform private.finance_upsert_title(new.tenant_id, 'receivable', 'purchase_credit', new.id, 'PC-' || v_number, v_supplier,
      'Crédito de devolução · compra #' || v_number, 1, 1, new.due_date, -new.amount_cents);
  end if;
  return null;
end;
$$;
revoke all on function private.finance_from_purchase() from public;
create trigger finance_from_purchase after insert on public.accounts_payable_events
  for each row execute function private.finance_from_purchase();

create function private.finance_from_pos_payment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sale record;
  v_day date;
  v_title uuid;
begin
  select * into v_sale from public.pos_sales where id = new.sale_id;
  v_day := (v_sale.created_at at time zone 'America/Sao_Paulo')::date;
  v_title := private.finance_upsert_title(new.tenant_id, 'receivable', 'pos_sale', new.sale_id, v_sale.sale_number, null,
    'Venda de balcão ' || v_sale.sale_number || ' · ' || case new.method when 'cash' then 'dinheiro' when 'pix' then 'Pix' else 'cartão' end,
    1, 1, case when new.method = 'card' then v_day + 30 else v_day end, round(new.amount * 100)::bigint);
  -- Dinheiro e Pix já caíram; cartão fica a receber da adquirente.
  if v_title is not null and new.method in ('cash', 'pix') then
    perform private.finance_add_settlement(v_title, round(new.amount * 100)::bigint, v_day, new.method, null, null, null);
  end if;
  return null;
end;
$$;
revoke all on function private.finance_from_pos_payment() from public;
create trigger finance_from_pos_payment after insert on public.pos_sale_payments
  for each row execute function private.finance_from_pos_payment();

create function private.finance_from_after_sales()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_case record;
  v_day date := private.finance_today();
  v_title uuid;
  v_amount bigint := round(new.amount * 100)::bigint;
begin
  -- Vale não é dinheiro: fica em store_credits até ser usado.
  if new.kind = 'store_credit' then
    return null;
  end if;
  select * into v_case from public.after_sales_cases where id = new.case_id;
  v_title := private.finance_upsert_title(new.tenant_id, case when new.kind = 'charge' then 'receivable' else 'payable' end,
    'after_sales', new.case_id, v_case.protocol, v_case.customer_name,
    case when new.kind = 'charge' then 'Diferença de troca ' else 'Reembolso ' end || v_case.protocol,
    1, 1, case when new.method = 'card' and new.kind = 'charge' then v_day + 30 else v_day end, v_amount);
  if v_title is not null and not (new.method = 'card' and new.kind = 'charge') then
    perform private.finance_add_settlement(v_title, v_amount, v_day, new.method, null, null, null);
  end if;
  return null;
end;
$$;
revoke all on function private.finance_from_after_sales() from public;
create trigger finance_from_after_sales after insert on public.after_sales_settlements
  for each row execute function private.finance_from_after_sales();

-- Pedido do site: nasce a receber; pagamento aprovado liquida; estornado
-- estorna; cancelado/recusado sem pagamento cancela o título.
create function private.finance_from_site_order()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_title uuid;
  v_t record;
  v_s record;
begin
  if tg_op = 'INSERT' then
    perform private.finance_upsert_title(new.tenant_id, 'receivable', 'site_order', new.id, new.order_number, new.customer_name,
      'Pedido do site ' || new.order_number, 1, 1, (new.created_at at time zone 'America/Sao_Paulo')::date, round(new.total * 100)::bigint);
  end if;
  if tg_op = 'UPDATE' and new.payment_status is not distinct from old.payment_status then
    return null;
  end if;
  select * into v_t from public.finance_titles where source_type = 'site_order' and source_id = new.id and installment = 1;
  if v_t.id is null then
    return null;
  end if;
  if new.payment_status = 'APPROVED' and v_t.status in ('open', 'partial') then
    perform private.finance_add_settlement(v_t.id, v_t.amount_cents - v_t.paid_cents - v_t.adjusted_cents, private.finance_today(), 'other', null, 'Pagamento aprovado', null);
  elsif new.payment_status = 'REFUNDED' then
    for v_s in select * from public.finance_settlements s where s.title_id = v_t.id and s.reversal_of is null
                 and not exists (select 1 from public.finance_settlements r where r.reversal_of = s.id) loop
      insert into public.finance_settlements (tenant_id, title_id, amount_cents, settled_on, method, reversal_of, note)
      values (v_s.tenant_id, v_t.id, -v_s.amount_cents, private.finance_today(), v_s.method, v_s.id, 'Pagamento estornado');
    end loop;
    perform private.finance_refresh_title(v_t.id);
    update public.finance_titles set status = 'cancelled' where id = v_t.id and paid_cents = 0;
  elsif new.payment_status in ('CANCELLED', 'REJECTED') and v_t.paid_cents = 0 then
    update public.finance_titles set status = 'cancelled' where id = v_t.id;
  end if;
  return null;
end;
$$;
revoke all on function private.finance_from_site_order() from public;
create trigger finance_from_site_order after insert or update of payment_status on public.orders
  for each row execute function private.finance_from_site_order();

-- Pedido de marketplace pago: repasse esperado (conciliado pelo relatório
-- de repasse); cancelado sem repasse cancela o título.
create function private.finance_from_channel_order()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_amount bigint := round(coalesce(new.paid_amount, new.total_amount, 0) * 100)::bigint;
  v_t record;
begin
  if new.vexo_status in ('PAID', 'PREPARING', 'SHIPPED', 'DELIVERED') and v_amount > 0 then
    perform private.finance_upsert_title(new.tenant_id, 'receivable', 'channel_order', new.id, new.external_order_id,
      case new.channel when 'mercadolivre' then 'Mercado Livre' when 'shopee' then 'Shopee' else 'TikTok Shop' end,
      'Repasse do pedido ' || new.external_order_id, 1, 1, (new.ordered_at at time zone 'America/Sao_Paulo')::date + 30, v_amount);
  elsif new.vexo_status = 'CANCELLED' then
    select * into v_t from public.finance_titles where source_type = 'channel_order' and source_id = new.id and installment = 1;
    if v_t.id is not null and v_t.paid_cents = 0 then
      update public.finance_titles set status = 'cancelled' where id = v_t.id;
    end if;
  end if;
  return null;
end;
$$;
revoke all on function private.finance_from_channel_order() from public;
create trigger finance_from_channel_order after insert or update of vexo_status, paid_amount on public.sales_channel_orders
  for each row execute function private.finance_from_channel_order();

-- ---------------------------------------------------------------------
-- API do painel
-- ---------------------------------------------------------------------

create function private.finance_require(p_tenant_id uuid, p_permission text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.has_permission(p_tenant_id, p_permission) then
    raise exception 'insufficient permission for finance' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status = 'active') then
    raise exception 'store is not active' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.finance_require(uuid, text) from public;

-- Título avulso (aluguel, energia...), com parcelas mensais.
create function public.finance_create_title(
  p_tenant_id uuid, p_key text, p_direction text, p_counterparty text, p_description text, p_first_due date, p_amount_cents bigint, p_installments integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source uuid;
  v_shares bigint[];
  v_ids uuid[] := '{}';
  i integer;
begin
  perform private.finance_require(p_tenant_id, 'finance.manage');
  if p_direction not in ('payable', 'receivable') or p_amount_cents is null or p_amount_cents <= 0 or p_installments not between 1 and 48
     or nullif(trim(coalesce(p_description, '')), '') is null or p_first_due is null or p_key is null or char_length(p_key) not between 8 and 120 then
    raise exception 'invalid title' using errcode = '22023';
  end if;
  v_source := (substr(md5(p_tenant_id::text || ':' || p_key), 1, 8) || '-' || substr(md5(p_key), 1, 4) || '-4' || substr(md5(p_key), 6, 3) || '-8'
               || substr(md5(p_key), 10, 3) || '-' || substr(md5(p_key), 14, 12))::uuid;
  if exists (select 1 from public.finance_titles where source_type = 'manual' and source_id = v_source) then
    return jsonb_build_object('status', 'duplicate', 'title_ids',
      (select jsonb_agg(id order by installment) from public.finance_titles where source_type = 'manual' and source_id = v_source));
  end if;
  v_shares := private.allocate_cents(p_amount_cents, array_fill(1::bigint, array[p_installments]));
  for i in 1..p_installments loop
    v_ids := v_ids || private.finance_upsert_title(p_tenant_id, p_direction, 'manual', v_source, null, nullif(trim(p_counterparty), ''),
      trim(p_description), i, p_installments, (p_first_due + make_interval(months => i - 1))::date, v_shares[i]);
  end loop;
  perform private.log_audit(p_tenant_id, 'FINANCE_TITLE_CREATED', 'finance_titles', v_source::text, null,
    jsonb_build_object('direction', p_direction, 'amount_cents', p_amount_cents, 'installments', p_installments));
  return jsonb_build_object('status', 'applied', 'title_ids', to_jsonb(v_ids));
end;
$$;
revoke execute on function public.finance_create_title(uuid, text, text, text, text, date, bigint, integer) from public, anon;
grant execute on function public.finance_create_title(uuid, text, text, text, text, date, bigint, integer) to authenticated;

-- Liquidação parcial ou total.
create function public.finance_settle(p_tenant_id uuid, p_key text, p_title_id uuid, p_amount_cents bigint, p_settled_on date, p_method text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prev record;
  v_id uuid;
begin
  perform private.finance_require(p_tenant_id, 'finance.manage');
  if p_key is null or char_length(p_key) not between 8 and 120 or p_settled_on is null
     or p_method not in ('cash', 'pix', 'card', 'bank_transfer', 'boleto', 'marketplace_payout', 'other') then
    raise exception 'invalid settlement' using errcode = '22023';
  end if;
  perform 1 from public.finance_titles where id = p_title_id and tenant_id = p_tenant_id for update;
  if not found then
    raise exception 'title not found for this store' using errcode = 'P0002';
  end if;
  select * into v_prev from public.finance_settlements where tenant_id = p_tenant_id and idempotency_key = p_key;
  if v_prev.id is not null then
    return jsonb_build_object('status', 'duplicate', 'settlement_id', v_prev.id);
  end if;
  v_id := private.finance_add_settlement(p_title_id, p_amount_cents, p_settled_on, p_method, p_key, nullif(trim(coalesce(p_note, '')), ''), null);
  perform private.log_audit(p_tenant_id, 'FINANCE_SETTLED', 'finance_titles', p_title_id::text, null,
    jsonb_build_object('amount_cents', p_amount_cents, 'settled_on', p_settled_on, 'method', p_method));
  return jsonb_build_object('status', 'applied', 'settlement_id', v_id,
    'title', (select jsonb_build_object('status', status, 'paid_cents', paid_cents, 'amount_cents', amount_cents) from public.finance_titles where id = p_title_id));
end;
$$;
revoke execute on function public.finance_settle(uuid, text, uuid, bigint, date, text, text) from public, anon;
grant execute on function public.finance_settle(uuid, text, uuid, bigint, date, text, text) to authenticated;

-- Estorno de uma liquidação (uma única vez por liquidação).
create function public.finance_reverse_settlement(p_tenant_id uuid, p_settlement_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s record;
  v_id uuid;
begin
  perform private.finance_require(p_tenant_id, 'finance.manage');
  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'describe the reversal' using errcode = '22023';
  end if;
  select * into v_s from public.finance_settlements where id = p_settlement_id and tenant_id = p_tenant_id;
  if v_s.id is null then
    raise exception 'settlement not found for this store' using errcode = 'P0002';
  end if;
  perform 1 from public.finance_titles where id = v_s.title_id for update;
  select id into v_id from public.finance_settlements where reversal_of = p_settlement_id;
  if v_id is not null then
    return jsonb_build_object('status', 'duplicate', 'settlement_id', v_id);
  end if;
  if v_s.reversal_of is not null then
    raise exception 'a reversal cannot be reversed' using errcode = 'P0001';
  end if;
  insert into public.finance_settlements (tenant_id, title_id, amount_cents, settled_on, method, reversal_of, note, created_by)
  values (p_tenant_id, v_s.title_id, -v_s.amount_cents, private.finance_today(), v_s.method, v_s.id, trim(p_reason), auth.uid())
  returning id into v_id;
  -- Linha de extrato que tinha casado volta a ficar sem par.
  if v_s.statement_line_id is not null then
    update public.finance_statement_lines set status = 'unmatched', title_id = null, expected_cents = null, difference_cents = null
     where id = v_s.statement_line_id;
  end if;
  perform private.finance_refresh_title(v_s.title_id);
  perform private.log_audit(p_tenant_id, 'FINANCE_SETTLEMENT_REVERSED', 'finance_titles', v_s.title_id::text, null,
    jsonb_build_object('settlement_id', p_settlement_id, 'amount_cents', v_s.amount_cents, 'reason', trim(p_reason)));
  return jsonb_build_object('status', 'applied', 'settlement_id', v_id);
end;
$$;
revoke execute on function public.finance_reverse_settlement(uuid, uuid, text) from public, anon;
grant execute on function public.finance_reverse_settlement(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- Conciliação
-- ---------------------------------------------------------------------

-- Casa uma linha com um título pela referência (código FIN-, número da
-- venda/pedido ou id externo do marketplace) e liquida o que chegou.
create function private.finance_match_line(p_line_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_line record;
  v_import record;
  v_title record;
  v_open bigint;
  v_received bigint;
  v_settle bigint;
begin
  select * into v_line from public.finance_statement_lines where id = p_line_id for update;
  if v_line.status <> 'unmatched' or nullif(trim(coalesce(v_line.reference, '')), '') is null then
    return v_line.status;
  end if;
  select * into v_import from public.finance_statement_imports where id = v_line.import_id;
  v_received := abs(v_line.amount_cents);
  if v_received = 0 then
    return v_line.status;
  end if;

  select t.* into v_title from public.finance_titles t
   where t.tenant_id = v_line.tenant_id
     and t.status in ('open', 'partial')
     and t.direction = case when v_import.kind = 'payout' or v_line.amount_cents > 0 then 'receivable' else 'payable' end
     and (t.code = trim(v_line.reference) or t.source_ref = trim(v_line.reference))
     and (v_import.kind <> 'payout' or t.source_type = 'channel_order')
   order by t.due_date, t.installment
   limit 1
   for update;
  if v_title.id is null then
    return 'unmatched';
  end if;

  v_open := v_title.amount_cents - v_title.paid_cents - v_title.adjusted_cents;
  v_settle := least(v_received, v_open);
  perform private.finance_add_settlement(v_title.id, v_settle, v_line.occurred_on,
    case when v_import.kind = 'payout' then 'marketplace_payout' else 'bank_transfer' end,
    null, 'Conciliado: ' || v_import.file_name || ' linha ' || v_line.line_no, v_line.id);
  update public.finance_statement_lines
     set title_id = v_title.id, expected_cents = v_open, difference_cents = v_open - v_received,
         status = case when v_open = v_received then 'matched' else 'difference' end
   where id = v_line.id;
  return case when v_open = v_received then 'matched' else 'difference' end;
end;
$$;
revoke all on function private.finance_match_line(uuid) from public;

-- p_lines (banco):   [{line_no, date, description, reference, amount_cents}]
-- p_lines (repasse): [{line_no, date, reference, batch, gross_cents, fee_cents,
--                      shipping_cents, adjustment_cents, net_cents}]
create function public.finance_import_statement(p_tenant_id uuid, p_kind text, p_file_name text, p_file_hash text, p_lines jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_import uuid;
  v_line record;
  v_id uuid;
  v_result text;
  v_counts jsonb := '{}'::jsonb;
begin
  perform private.finance_require(p_tenant_id, 'finance.manage');
  if p_kind not in ('bank', 'payout') or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 5000 then
    raise exception 'invalid statement' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('finance_import:' || p_tenant_id::text || ':' || coalesce(p_file_hash, ''), 0));
  select id into v_import from public.finance_statement_imports where tenant_id = p_tenant_id and file_hash = p_file_hash;
  if v_import is not null then
    return jsonb_build_object('status', 'duplicate', 'import_id', v_import);
  end if;
  insert into public.finance_statement_imports (tenant_id, kind, file_name, file_hash, line_count, imported_by)
  values (p_tenant_id, p_kind, left(trim(p_file_name), 200), p_file_hash, jsonb_array_length(p_lines), auth.uid())
  returning id into v_import;

  for v_line in select * from jsonb_array_elements(p_lines) e(value) loop
    insert into public.finance_statement_lines (tenant_id, import_id, line_no, occurred_on, description, reference, batch,
                                                amount_cents, gross_cents, fee_cents, shipping_cents, adjustment_cents)
    values (p_tenant_id, v_import, (v_line.value->>'line_no')::integer, (v_line.value->>'date')::date,
            left(v_line.value->>'description', 300), left(nullif(trim(v_line.value->>'reference'), ''), 120), left(v_line.value->>'batch', 120),
            case when p_kind = 'payout' then (v_line.value->>'net_cents')::bigint else (v_line.value->>'amount_cents')::bigint end,
            (v_line.value->>'gross_cents')::bigint, (v_line.value->>'fee_cents')::bigint,
            (v_line.value->>'shipping_cents')::bigint, (v_line.value->>'adjustment_cents')::bigint)
    returning id into v_id;
    v_result := private.finance_match_line(v_id);
    v_counts := jsonb_set(v_counts, array[v_result], to_jsonb(coalesce((v_counts->>v_result)::integer, 0) + 1));
  end loop;
  perform private.log_audit(p_tenant_id, 'FINANCE_STATEMENT_IMPORTED', 'finance_statement_imports', v_import::text, null,
    jsonb_build_object('kind', p_kind, 'lines', jsonb_array_length(p_lines), 'result', v_counts));
  return jsonb_build_object('status', 'applied', 'import_id', v_import, 'result', v_counts);
end;
$$;
revoke execute on function public.finance_import_statement(uuid, text, text, text, jsonb) from public, anon;
grant execute on function public.finance_import_statement(uuid, text, text, text, jsonb) to authenticated;

-- Reprocessa só as linhas ainda sem par (ex.: o pedido chegou depois).
create function public.finance_reprocess_import(p_tenant_id uuid, p_import_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_line record;
  v_result text;
  v_counts jsonb := '{}'::jsonb;
begin
  perform private.finance_require(p_tenant_id, 'finance.manage');
  if not exists (select 1 from public.finance_statement_imports where id = p_import_id and tenant_id = p_tenant_id) then
    raise exception 'import not found for this store' using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('finance_reprocess:' || p_import_id::text, 0));
  for v_line in select id from public.finance_statement_lines where import_id = p_import_id and status = 'unmatched' order by line_no loop
    v_result := private.finance_match_line(v_line.id);
    v_counts := jsonb_set(v_counts, array[v_result], to_jsonb(coalesce((v_counts->>v_result)::integer, 0) + 1));
  end loop;
  return jsonb_build_object('status', 'applied', 'result', v_counts);
end;
$$;
revoke execute on function public.finance_reprocess_import(uuid, uuid) from public, anon;
grant execute on function public.finance_reprocess_import(uuid, uuid) to authenticated;

-- Revisão da diferença: classificar (taxa, frete, ajuste) fecha o título com
-- o ajuste rastreado; reabrir deixa o saldo em aberto para cobrança.
create function public.finance_resolve_difference(p_tenant_id uuid, p_line_id uuid, p_resolution text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_line record;
begin
  perform private.finance_require(p_tenant_id, 'finance.manage');
  if p_resolution not in ('fee', 'shipping', 'adjustment', 'reopened') then
    raise exception 'invalid resolution' using errcode = '22023';
  end if;
  select * into v_line from public.finance_statement_lines where id = p_line_id and tenant_id = p_tenant_id for update;
  if v_line.id is null then
    raise exception 'statement line not found for this store' using errcode = 'P0002';
  end if;
  if v_line.status = 'resolved' then
    return jsonb_build_object('status', 'duplicate', 'resolution', v_line.resolution);
  end if;
  if v_line.status <> 'difference' or v_line.difference_cents <= 0 then
    raise exception 'line has no difference to review' using errcode = 'P0001';
  end if;
  perform 1 from public.finance_titles where id = v_line.title_id for update;
  if p_resolution <> 'reopened' then
    insert into public.finance_adjustments (tenant_id, title_id, statement_line_id, kind, amount_cents, note, created_by)
    values (p_tenant_id, v_line.title_id, v_line.id, p_resolution, v_line.difference_cents, nullif(trim(coalesce(p_note, '')), ''), auth.uid());
    update public.finance_titles set adjusted_cents = adjusted_cents + v_line.difference_cents where id = v_line.title_id;
    perform private.finance_refresh_title(v_line.title_id);
  end if;
  update public.finance_statement_lines set status = 'resolved', resolution = p_resolution, resolved_by = auth.uid(), resolved_at = now()
   where id = v_line.id;
  perform private.log_audit(p_tenant_id, 'FINANCE_DIFFERENCE_RESOLVED', 'finance_statement_lines', v_line.id::text, null,
    jsonb_build_object('resolution', p_resolution, 'difference_cents', v_line.difference_cents, 'title_id', v_line.title_id));
  return jsonb_build_object('status', 'applied', 'resolution', p_resolution);
end;
$$;
revoke execute on function public.finance_resolve_difference(uuid, uuid, text, text) from public, anon;
grant execute on function public.finance_resolve_difference(uuid, uuid, text, text) to authenticated;

-- Fluxo de caixa: previsto (saldo em aberto por vencimento) x realizado
-- (liquidações e estornos por data), por dia.
create function public.finance_cash_flow(p_tenant_id uuid, p_from date, p_to date)
returns table (day date, forecast_in bigint, forecast_out bigint, realized_in bigint, realized_out bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.finance_require(p_tenant_id, 'finance.view');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'invalid period' using errcode = '22023';
  end if;
  return query
  with days as (select generate_series(p_from, p_to, interval '1 day')::date as d),
  forecast as (
    select t.due_date as d,
           sum(case when t.direction = 'receivable' then t.amount_cents - t.paid_cents - t.adjusted_cents else 0 end)::bigint as fin,
           sum(case when t.direction = 'payable' then t.amount_cents - t.paid_cents - t.adjusted_cents else 0 end)::bigint as fout
    from public.finance_titles t
    where t.tenant_id = p_tenant_id and t.status in ('open', 'partial') and t.due_date between p_from and p_to
    group by t.due_date),
  realized as (
    select s.settled_on as d,
           sum(case when t.direction = 'receivable' then s.amount_cents else 0 end)::bigint as rin,
           sum(case when t.direction = 'payable' then s.amount_cents else 0 end)::bigint as rout
    from public.finance_settlements s join public.finance_titles t on t.id = s.title_id
    where s.tenant_id = p_tenant_id and s.settled_on between p_from and p_to
    group by s.settled_on)
  select days.d, coalesce(f.fin, 0), coalesce(f.fout, 0), coalesce(r.rin, 0), coalesce(r.rout, 0)
  from days left join forecast f on f.d = days.d left join realized r on r.d = days.d
  order by days.d;
end;
$$;
revoke execute on function public.finance_cash_flow(uuid, date, date) from public, anon;
grant execute on function public.finance_cash_flow(uuid, date, date) to authenticated;
