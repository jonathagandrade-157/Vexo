-- Fiscal e exportações contábeis (JON-190).
--
-- Núcleo neutro de emissor: documento fiscal ligado à venda de origem
-- (balcão → NFC-e, site → NF-e, devolução → NF-e de devolução ligada ao
-- documento original), número reservado uma vez, tentativas de envio,
-- resposta perdida tratada por RECONSULTA (nunca reenvio com outro número),
-- rejeição → correção → reenvio, cancelamento com justificativa.
--
-- Só existe o emissor SIMULADO (provider = 'simulated'). Ele é um
-- simulador local que imita autorização, rejeição (documento do
-- destinatário inválido), duplicidade e perda de resposta — não fala com
-- nenhuma SEFAZ e não tem valor fiscal. Homologação de emissor real fica
-- bloqueada por constraint até: decisão fiscal confirmada (UF, operação,
-- emissor), adaptador do emissor escolhido (nova migration ampliando
-- `provider`) e referência da credencial do lojista no cofre.
--
-- Credenciais: `fiscal_settings.credential_ref` guarda só o NOME da
-- credencial no cofre (por lojista), nunca certificado, senha ou CSC.
--
-- Contador: concessão restrita e com prazo (fiscal_accountant_grants), que
-- libera SÓ a exportação por competência daquela loja — o contador não vira
-- membro da equipe e não vê o restante do painel.

insert into public.permissions (key, group_name, description) values
  ('fiscal.view', 'fiscal', 'Ver documentos fiscais e exportar por competência'),
  ('fiscal.manage', 'fiscal', 'Configurar, emitir, reconsultar, corrigir e cancelar documentos fiscais; conceder acesso ao contador');

with role_permission_pairs (role_key, permission_key) as (
  values
    ('OWNER', 'fiscal.view'), ('OWNER', 'fiscal.manage'),
    ('ADMIN', 'fiscal.view'), ('ADMIN', 'fiscal.manage'),
    ('MANAGER', 'fiscal.view')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from role_permission_pairs rp
join public.roles r on r.key = rp.role_key
join public.permissions p on p.key = rp.permission_key;

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------

create table public.fiscal_settings (
  tenant_id uuid primary key references public.tenants (id),
  environment text not null default 'simulated' check (environment in ('simulated', 'homologation')),
  provider text not null default 'simulated' check (provider in ('simulated')),
  uf text check (uf is null or uf ~ '^[A-Z]{2}$'),
  operation text check (operation is null or char_length(operation) between 3 and 120),
  provider_candidate text check (provider_candidate is null or char_length(provider_candidate) <= 120),
  credential_ref text check (credential_ref is null or credential_ref ~ '^[a-z0-9][a-z0-9:/_.-]{2,119}$'),
  decision_status text not null default 'pending' check (decision_status in ('pending', 'confirmed')),
  decision_note text check (decision_note is null or char_length(decision_note) <= 1000),
  nfce_series integer not null default 1 check (nfce_series between 1 and 999),
  nfe_series integer not null default 1 check (nfe_series between 1 and 999),
  simulate_lost_response boolean not null default false,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  -- Homologação real só com decisão confirmada, emissor real e credencial.
  constraint fiscal_settings_homologation_gate check (
    environment = 'simulated' or (provider <> 'simulated' and credential_ref is not null and decision_status = 'confirmed'))
);

create table public.fiscal_number_counters (
  tenant_id uuid not null references public.tenants (id),
  model text not null check (model in ('55', '65')),
  series integer not null,
  environment text not null,
  last_number integer not null default 0,
  primary key (tenant_id, model, series, environment)
);

create table public.fiscal_documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  kind text not null check (kind in ('nfce', 'nfe', 'nfe_return')),
  model text not null check (model in ('55', '65')),
  environment text not null check (environment in ('simulated', 'homologation')),
  provider text not null,
  source_type text not null check (source_type in ('pos_sale', 'site_order', 'after_sales')),
  source_id uuid not null,
  source_ref text not null,
  related_document_id uuid references public.fiscal_documents (id),
  series integer not null,
  number integer not null check (number >= 1),
  access_key text not null check (access_key ~ '^[0-9]{44}$'),
  status text not null default 'draft' check (status in ('draft', 'sending', 'authorized', 'rejected', 'cancelled')),
  attempts integer not null default 0,
  recipient_document text check (recipient_document is null or recipient_document ~ '^([0-9]{11}|[0-9]{14})$'),
  recipient_name text check (recipient_name is null or char_length(recipient_name) <= 200),
  total_cents bigint not null check (total_cents > 0),
  items jsonb not null,
  issued_on date not null,
  protocol text,
  authorized_at timestamptz,
  rejection_code text,
  rejection_message text,
  cancel_reason text,
  cancel_protocol text,
  cancelled_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fiscal_documents_key unique (tenant_id, access_key),
  constraint fiscal_documents_number unique (tenant_id, environment, model, series, number)
);
-- Uma venda/devolução tem no máximo um documento vivo por tipo.
create unique index fiscal_documents_source_live on public.fiscal_documents (tenant_id, kind, source_type, source_id) where status <> 'cancelled';
create index fiscal_documents_tenant_issued on public.fiscal_documents (tenant_id, issued_on);

create table public.fiscal_document_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  document_id uuid not null references public.fiscal_documents (id),
  attempt integer,
  kind text not null check (kind in ('prepared', 'sent', 'authorized', 'rejected', 'no_response', 'queried', 'corrected', 'cancelled', 'duplicate_detected')),
  code text,
  message text,
  actor_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index fiscal_document_events_doc on public.fiscal_document_events (document_id, created_at);

create table public.fiscal_accountant_grants (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  user_id uuid not null references auth.users (id) on delete cascade,
  email text not null,
  granted_by uuid references auth.users (id) on delete set null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index fiscal_accountant_grants_live on public.fiscal_accountant_grants (tenant_id, user_id) where revoked_at is null;

-- Registro do emissor SIMULADO (o que "a SEFAZ" recebeu). Só o simulador
-- escreve aqui; serve para provar que reconsultar não emite em dobro.
create table public.fiscal_simulator_registry (
  access_key text primary key,
  tenant_id uuid not null references public.tenants (id),
  status text not null check (status in ('authorized', 'cancelled')),
  protocol text not null,
  received_count integer not null default 1,
  authorized_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancel_protocol text
);

do $$
declare
  t text;
begin
  create trigger set_updated_at before update on public.fiscal_documents for each row execute function private.set_updated_at();
  foreach t in array array['fiscal_settings', 'fiscal_documents', 'fiscal_document_events', 'fiscal_accountant_grants'] loop
    execute format('create trigger prevent_tenant_id_change before update on public.%I for each row execute function private.prevent_tenant_id_change()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy "tenant staff with fiscal.view can select" on public.%I for select to authenticated
      using (private.has_permission(tenant_id, 'fiscal.view') or private.is_platform_admin())$p$, t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
  foreach t in array array['fiscal_number_counters', 'fiscal_simulator_registry'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------
-- Auxiliares
-- ---------------------------------------------------------------------

create function private.fiscal_require(p_tenant_id uuid, p_permission text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.has_permission(p_tenant_id, p_permission) then
    raise exception 'insufficient permission for fiscal' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status = 'active') then
    raise exception 'store is not active' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.fiscal_require(uuid, text) from public;

-- CPF (11) ou CNPJ (14) com dígitos verificadores corretos.
create function private.fiscal_valid_document(p_doc text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  d int[];
  s int;
  r int;
  i int;
  w int[];
begin
  if p_doc is null or p_doc !~ '^([0-9]{11}|[0-9]{14})$' or p_doc ~ '^(.)\1+$' then
    return false;
  end if;
  d := array(select substr(p_doc, g, 1)::int from generate_series(1, char_length(p_doc)) g);
  if char_length(p_doc) = 11 then
    for i in 0..1 loop
      s := 0;
      for r in 1..(9 + i) loop
        s := s + d[r] * (10 + i + 1 - r);
      end loop;
      r := (s * 10) % 11;
      if r = 10 then r := 0; end if;
      if r <> d[10 + i] then return false; end if;
    end loop;
    return true;
  end if;
  for i in 0..1 loop
    w := case when i = 0 then array[5,4,3,2,9,8,7,6,5,4,3,2] else array[6,5,4,3,2,9,8,7,6,5,4,3,2] end;
    s := 0;
    for r in 1..(12 + i) loop
      s := s + d[r] * w[r];
    end loop;
    r := s % 11;
    r := case when r < 2 then 0 else 11 - r end;
    if r <> d[13 + i] then return false; end if;
  end loop;
  return true;
end;
$$;

create function private.fiscal_uf_code(p_uf text)
returns text
language sql
immutable
as $$
  select coalesce((jsonb_build_object(
    'RO','11','AC','12','AM','13','RR','14','PA','15','AP','16','TO','17','MA','21','PI','22','CE','23','RN','24','PB','25',
    'PE','26','AL','27','SE','28','BA','29','MG','31','ES','32','RJ','33','SP','35','PR','41','SC','42','RS','43','MS','50',
    'MT','51','GO','52','DF','53') ->> p_uf), null)
$$;

-- Chave de 44 dígitos no leiaute oficial (cUF, AAMM, CNPJ, modelo, série,
-- número, tpEmis, cNF, DV módulo 11). No simulado o CNPJ é zerado.
create function private.fiscal_access_key(p_uf text, p_on date, p_model text, p_series integer, p_number integer, p_seed text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_base text;
  v_sum int := 0;
  v_w int := 2;
  v_dv int;
  i int;
begin
  v_base := coalesce(private.fiscal_uf_code(p_uf), '35') || to_char(p_on, 'YYMM') || repeat('0', 14) || p_model
            || lpad(p_series::text, 3, '0') || lpad(p_number::text, 9, '0') || '1'
            || lpad((abs(hashtext(p_seed)) % 100000000)::text, 8, '0');
  for i in reverse 43..1 loop
    v_sum := v_sum + substr(v_base, i, 1)::int * v_w;
    v_w := case when v_w = 9 then 2 else v_w + 1 end;
  end loop;
  v_dv := 11 - (v_sum % 11);
  if v_dv >= 10 then v_dv := 0; end if;
  return v_base || v_dv::text;
end;
$$;

create function private.fiscal_event(p_doc uuid, p_attempt integer, p_kind text, p_code text, p_message text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.fiscal_document_events (tenant_id, document_id, attempt, kind, code, message, actor_id)
  select d.tenant_id, d.id, p_attempt, p_kind, p_code, left(p_message, 500), auth.uid() from public.fiscal_documents d where d.id = p_doc;
$$;
revoke all on function private.fiscal_event(uuid, integer, text, text, text) from public;

create function private.fiscal_document_json(p_doc uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', d.id, 'kind', d.kind, 'model', d.model, 'environment', d.environment, 'provider', d.provider,
    'status', d.status, 'attempts', d.attempts, 'series', d.series, 'number', d.number, 'access_key', d.access_key,
    'recipient_document', d.recipient_document, 'recipient_name', d.recipient_name, 'total_cents', d.total_cents,
    'items', d.items, 'issued_on', d.issued_on, 'protocol', d.protocol, 'source_ref', d.source_ref,
    'rejection_code', d.rejection_code, 'rejection_message', d.rejection_message)
  from public.fiscal_documents d where d.id = p_doc
$$;
revoke all on function private.fiscal_document_json(uuid) from public;

-- ---------------------------------------------------------------------
-- Configuração
-- ---------------------------------------------------------------------

create function public.fiscal_save_settings(
  p_tenant_id uuid, p_uf text, p_operation text, p_provider_candidate text, p_credential_ref text,
  p_decision_status text, p_decision_note text, p_simulate_lost_response boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb;
begin
  perform private.fiscal_require(p_tenant_id, 'fiscal.manage');
  if nullif(trim(p_uf), '') is not null and private.fiscal_uf_code(upper(trim(p_uf))) is null then
    raise exception 'invalid uf' using errcode = '22023';
  end if;
  select to_jsonb(s) - 'updated_at' - 'updated_by' into v_old from public.fiscal_settings s where tenant_id = p_tenant_id;
  insert into public.fiscal_settings as s (tenant_id, uf, operation, provider_candidate, credential_ref, decision_status, decision_note, simulate_lost_response, updated_by)
  values (p_tenant_id, upper(nullif(trim(p_uf), '')), nullif(trim(p_operation), ''), nullif(trim(p_provider_candidate), ''),
          nullif(trim(p_credential_ref), ''), coalesce(p_decision_status, 'pending'), nullif(trim(p_decision_note), ''),
          coalesce(p_simulate_lost_response, false), auth.uid())
  on conflict (tenant_id) do update set
    uf = excluded.uf, operation = excluded.operation, provider_candidate = excluded.provider_candidate,
    credential_ref = excluded.credential_ref, decision_status = excluded.decision_status, decision_note = excluded.decision_note,
    simulate_lost_response = excluded.simulate_lost_response, updated_by = excluded.updated_by, updated_at = now();
  perform private.log_audit(p_tenant_id, 'FISCAL_SETTINGS_SAVED', 'fiscal_settings', p_tenant_id::text, v_old,
    (select to_jsonb(s) - 'updated_at' - 'updated_by' from public.fiscal_settings s where tenant_id = p_tenant_id));
end;
$$;
revoke execute on function public.fiscal_save_settings(uuid, text, text, text, text, text, text, boolean) from public, anon;
grant execute on function public.fiscal_save_settings(uuid, text, text, text, text, text, text, boolean) to authenticated;

-- ---------------------------------------------------------------------
-- Documento: preparar (reserva número uma vez), corrigir, tentar, registrar
-- ---------------------------------------------------------------------

-- p_source_type: pos_sale (número da venda) → NFC-e; site_order (número do
-- pedido, pago) → NF-e; after_sales (protocolo AT-) → NF-e de devolução
-- ligada à NFC-e autorizada da venda original.
create function public.fiscal_prepare_document(p_tenant_id uuid, p_source_type text, p_reference text, p_recipient_document text, p_recipient_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings record;
  v_kind text;
  v_model text;
  v_series integer;
  v_source uuid;
  v_ref text := trim(coalesce(p_reference, ''));
  v_items jsonb;
  v_total bigint;
  v_related uuid;
  v_existing uuid;
  v_number integer;
  v_doc uuid;
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  v_recipient text := nullif(regexp_replace(coalesce(p_recipient_document, ''), '\D', '', 'g'), '');
begin
  perform private.fiscal_require(p_tenant_id, 'fiscal.manage');
  if p_source_type not in ('pos_sale', 'site_order', 'after_sales') or v_ref = '' then
    raise exception 'invalid fiscal source' using errcode = '22023';
  end if;
  if v_recipient is not null and v_recipient !~ '^([0-9]{11}|[0-9]{14})$' then
    raise exception 'recipient document must have 11 or 14 digits' using errcode = '22023';
  end if;
  insert into public.fiscal_settings (tenant_id) values (p_tenant_id) on conflict do nothing;
  select * into v_settings from public.fiscal_settings where tenant_id = p_tenant_id;
  perform pg_advisory_xact_lock(hashtextextended('fiscal:' || p_tenant_id::text, 0));

  if p_source_type = 'pos_sale' then
    v_kind := 'nfce';
    select s.id, s.sale_number into v_source, v_ref from public.pos_sales s where s.tenant_id = p_tenant_id and s.sale_number = v_ref;
    select jsonb_agg(jsonb_build_object('description', i.product_name || coalesce(' (' || i.variant_label || ')', ''), 'sku', i.sku,
                                        'quantity', i.quantity, 'unit_cents', round(i.unit_price * 100)::bigint) order by i.position),
           sum(round(i.unit_price * 100)::bigint * i.quantity)
      into v_items, v_total from public.pos_sale_items i where i.sale_id = v_source;
  elsif p_source_type = 'site_order' then
    v_kind := 'nfe';
    select o.id, o.order_number into v_source, v_ref from public.orders o
     where o.tenant_id = p_tenant_id and o.order_number = v_ref and o.payment_status = 'APPROVED';
    select jsonb_agg(jsonb_build_object('description', i.product_name, 'quantity', i.quantity, 'unit_cents', round(i.unit_price * 100)::bigint) order by i.created_at),
           sum(round(i.unit_price * 100)::bigint * i.quantity)
      into v_items, v_total from public.order_items i where i.order_id = v_source;
  else
    v_kind := 'nfe_return';
    select c.id, c.protocol into v_source, v_ref from public.after_sales_cases c where c.tenant_id = p_tenant_id and c.protocol = upper(v_ref);
    select d.id into v_related from public.fiscal_documents d
      join public.after_sales_cases c on c.id = v_source
     where d.tenant_id = p_tenant_id and d.source_type = 'pos_sale' and d.source_id = c.pos_sale_id and d.status = 'authorized';
    if v_source is not null and v_related is null then
      raise exception 'original sale has no authorized fiscal document' using errcode = 'P0001';
    end if;
    select jsonb_agg(jsonb_build_object('description', i.label, 'quantity', i.quantity, 'unit_cents', round(i.unit_price * 100)::bigint) order by i.label),
           sum(round(i.unit_price * 100)::bigint * i.quantity)
      into v_items, v_total from public.after_sales_case_items i where i.case_id = v_source and i.quantity > 0;
  end if;
  if v_source is null then
    raise exception 'fiscal source not found for this store' using errcode = 'P0002';
  end if;
  if coalesce(v_total, 0) <= 0 then
    raise exception 'fiscal source has no items' using errcode = 'P0001';
  end if;

  select id into v_existing from public.fiscal_documents
   where tenant_id = p_tenant_id and kind = v_kind and source_type = p_source_type and source_id = v_source and status <> 'cancelled';
  if v_existing is not null then
    return jsonb_build_object('status', 'duplicate', 'document', private.fiscal_document_json(v_existing));
  end if;

  v_model := case when v_kind = 'nfce' then '65' else '55' end;
  v_series := case when v_model = '65' then v_settings.nfce_series else v_settings.nfe_series end;
  insert into public.fiscal_number_counters as c (tenant_id, model, series, environment, last_number)
  values (p_tenant_id, v_model, v_series, v_settings.environment, 1)
  on conflict (tenant_id, model, series, environment) do update set last_number = c.last_number + 1
  returning last_number into v_number;

  insert into public.fiscal_documents (tenant_id, kind, model, environment, provider, source_type, source_id, source_ref, related_document_id,
                                       series, number, access_key, recipient_document, recipient_name, total_cents, items, issued_on, created_by)
  values (p_tenant_id, v_kind, v_model, v_settings.environment, v_settings.provider, p_source_type, v_source, v_ref, v_related,
          v_series, v_number, private.fiscal_access_key(coalesce(v_settings.uf, 'SP'), v_today, v_model, v_series, v_number, p_tenant_id::text || v_source::text),
          v_recipient, nullif(trim(coalesce(p_recipient_name, '')), ''), v_total, v_items, v_today, auth.uid())
  returning id into v_doc;
  perform private.fiscal_event(v_doc, null, 'prepared', null, v_kind || ' nº ' || v_number || ' série ' || v_series);
  perform private.log_audit(p_tenant_id, 'FISCAL_DOCUMENT_PREPARED', 'fiscal_documents', v_doc::text, null,
    jsonb_build_object('kind', v_kind, 'source', p_source_type, 'reference', v_ref, 'number', v_number, 'environment', v_settings.environment));
  return jsonb_build_object('status', 'applied', 'document', private.fiscal_document_json(v_doc));
end;
$$;
revoke execute on function public.fiscal_prepare_document(uuid, text, text, text, text) from public, anon;
grant execute on function public.fiscal_prepare_document(uuid, text, text, text, text) to authenticated;

-- Correção após rejeição: troca o destinatário e volta a rascunho, com o
-- MESMO número (número rejeitado não é consumido).
create function public.fiscal_correct_document(p_tenant_id uuid, p_document_id uuid, p_recipient_document text, p_recipient_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc record;
  v_recipient text := nullif(regexp_replace(coalesce(p_recipient_document, ''), '\D', '', 'g'), '');
begin
  perform private.fiscal_require(p_tenant_id, 'fiscal.manage');
  select * into v_doc from public.fiscal_documents where id = p_document_id and tenant_id = p_tenant_id for update;
  if v_doc.id is null then
    raise exception 'fiscal document not found for this store' using errcode = 'P0002';
  end if;
  if v_doc.status <> 'rejected' then
    raise exception 'only rejected documents can be corrected' using errcode = 'P0001';
  end if;
  if v_recipient is not null and v_recipient !~ '^([0-9]{11}|[0-9]{14})$' then
    raise exception 'recipient document must have 11 or 14 digits' using errcode = '22023';
  end if;
  update public.fiscal_documents
     set recipient_document = v_recipient, recipient_name = nullif(trim(coalesce(p_recipient_name, '')), ''),
         status = 'draft', rejection_code = null, rejection_message = null
   where id = p_document_id;
  perform private.fiscal_event(p_document_id, null, 'corrected', null, 'Destinatário corrigido');
  return jsonb_build_object('status', 'applied', 'document', private.fiscal_document_json(p_document_id));
end;
$$;
revoke execute on function public.fiscal_correct_document(uuid, uuid, text, text) from public, anon;
grant execute on function public.fiscal_correct_document(uuid, uuid, text, text) to authenticated;

-- Abre uma tentativa de envio. Documento "enviando" sem resposta NÃO pode
-- ser reenviado: é preciso reconsultar antes (evita emissão em dobro).
create function public.fiscal_begin_attempt(p_tenant_id uuid, p_document_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc record;
begin
  perform private.fiscal_require(p_tenant_id, 'fiscal.manage');
  select * into v_doc from public.fiscal_documents where id = p_document_id and tenant_id = p_tenant_id for update;
  if v_doc.id is null then
    raise exception 'fiscal document not found for this store' using errcode = 'P0002';
  end if;
  if v_doc.status in ('authorized', 'cancelled') then
    return jsonb_build_object('status', 'duplicate', 'document', private.fiscal_document_json(p_document_id));
  end if;
  if v_doc.status = 'sending' then
    raise exception 'previous attempt has no answer: query the provider first' using errcode = 'P0001';
  end if;
  if v_doc.status = 'rejected' then
    raise exception 'rejected document must be corrected first' using errcode = 'P0001';
  end if;
  update public.fiscal_documents set status = 'sending', attempts = attempts + 1 where id = p_document_id;
  perform private.fiscal_event(p_document_id, v_doc.attempts + 1, 'sent', null, null);
  return jsonb_build_object('status', 'applied', 'attempt', v_doc.attempts + 1, 'document', private.fiscal_document_json(p_document_id));
end;
$$;
revoke execute on function public.fiscal_begin_attempt(uuid, uuid) from public, anon;
grant execute on function public.fiscal_begin_attempt(uuid, uuid) to authenticated;

-- Registra a resposta do emissor (do envio ou da reconsulta).
-- p_outcome: {status: authorized, protocol} | {status: rejected, code, message}
--          | {status: no_response, message} | {status: not_found} (só reconsulta)
create function public.fiscal_record_outcome(p_tenant_id uuid, p_document_id uuid, p_attempt integer, p_via text, p_outcome jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc record;
  v_status text := p_outcome->>'status';
begin
  perform private.fiscal_require(p_tenant_id, 'fiscal.manage');
  if p_via not in ('send', 'query') or v_status not in ('authorized', 'rejected', 'no_response', 'not_found') then
    raise exception 'invalid fiscal outcome' using errcode = '22023';
  end if;
  select * into v_doc from public.fiscal_documents where id = p_document_id and tenant_id = p_tenant_id for update;
  if v_doc.id is null then
    raise exception 'fiscal document not found for this store' using errcode = 'P0002';
  end if;
  -- Resposta atrasada de tentativa antiga, ou documento já resolvido: ignora.
  if v_doc.status <> 'sending' or v_doc.attempts <> p_attempt then
    return jsonb_build_object('status', 'ignored', 'document', private.fiscal_document_json(p_document_id));
  end if;
  if v_status = 'authorized' then
    if nullif(p_outcome->>'protocol', '') is null then
      raise exception 'authorized outcome needs a protocol' using errcode = '22023';
    end if;
    update public.fiscal_documents set status = 'authorized', protocol = p_outcome->>'protocol', authorized_at = now() where id = p_document_id;
    if coalesce((p_outcome->>'duplicate')::boolean, false) then
      perform private.fiscal_event(p_document_id, p_attempt, 'duplicate_detected', p_outcome->>'code', 'O emissor já tinha este documento: protocolo original reaproveitado');
    end if;
    perform private.fiscal_event(p_document_id, p_attempt, case when p_via = 'query' then 'queried' else 'authorized' end, null, 'Autorizado · protocolo ' || (p_outcome->>'protocol'));
  elsif v_status = 'rejected' then
    update public.fiscal_documents set status = 'rejected', rejection_code = left(p_outcome->>'code', 20), rejection_message = left(p_outcome->>'message', 300)
     where id = p_document_id;
    perform private.fiscal_event(p_document_id, p_attempt, 'rejected', p_outcome->>'code', p_outcome->>'message');
  elsif v_status = 'not_found' then
    -- O emissor não recebeu: volta a rascunho e pode reenviar com o MESMO número.
    if p_via <> 'query' then
      raise exception 'not_found only comes from a query' using errcode = '22023';
    end if;
    update public.fiscal_documents set status = 'draft' where id = p_document_id;
    perform private.fiscal_event(p_document_id, p_attempt, 'queried', null, 'Emissor não recebeu: liberado para reenviar com o mesmo número');
  else
    perform private.fiscal_event(p_document_id, p_attempt, 'no_response', null, coalesce(p_outcome->>'message', 'Sem resposta do emissor'));
  end if;
  perform private.log_audit(p_tenant_id, 'FISCAL_OUTCOME_RECORDED', 'fiscal_documents', p_document_id::text, null,
    jsonb_build_object('via', p_via, 'attempt', p_attempt, 'status', v_status, 'code', p_outcome->>'code'));
  return jsonb_build_object('status', 'applied', 'document', private.fiscal_document_json(p_document_id));
end;
$$;
revoke execute on function public.fiscal_record_outcome(uuid, uuid, integer, text, jsonb) from public, anon;
grant execute on function public.fiscal_record_outcome(uuid, uuid, integer, text, jsonb) to authenticated;

create function public.fiscal_record_cancel(p_tenant_id uuid, p_document_id uuid, p_reason text, p_protocol text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc record;
begin
  perform private.fiscal_require(p_tenant_id, 'fiscal.manage');
  select * into v_doc from public.fiscal_documents where id = p_document_id and tenant_id = p_tenant_id for update;
  if v_doc.id is null then
    raise exception 'fiscal document not found for this store' using errcode = 'P0002';
  end if;
  if v_doc.status = 'cancelled' then
    return jsonb_build_object('status', 'duplicate', 'document', private.fiscal_document_json(p_document_id));
  end if;
  if v_doc.status <> 'authorized' or nullif(p_protocol, '') is null then
    raise exception 'only authorized documents can be cancelled' using errcode = 'P0001';
  end if;
  if char_length(trim(coalesce(p_reason, ''))) not between 15 and 255 then
    raise exception 'cancel reason must have 15 to 255 characters' using errcode = '22023';
  end if;
  update public.fiscal_documents set status = 'cancelled', cancel_reason = trim(p_reason), cancel_protocol = p_protocol, cancelled_at = now()
   where id = p_document_id;
  perform private.fiscal_event(p_document_id, null, 'cancelled', null, trim(p_reason));
  perform private.log_audit(p_tenant_id, 'FISCAL_DOCUMENT_CANCELLED', 'fiscal_documents', p_document_id::text, null,
    jsonb_build_object('reason', trim(p_reason), 'protocol', p_protocol));
  return jsonb_build_object('status', 'applied', 'document', private.fiscal_document_json(p_document_id));
end;
$$;
revoke execute on function public.fiscal_record_cancel(uuid, uuid, text, text) from public, anon;
grant execute on function public.fiscal_record_cancel(uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------
-- Emissor SIMULADO (sem valor fiscal; só ambiente 'simulated')
-- ---------------------------------------------------------------------

-- op: submit | query | cancel. Devolve o que um emissor devolveria.
create function public.fiscal_simulator(p_tenant_id uuid, p_op text, p_access_key text, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings record;
  v_reg record;
  v_doc record;
  v_protocol text;
begin
  perform private.fiscal_require(p_tenant_id, 'fiscal.manage');
  select * into v_settings from public.fiscal_settings where tenant_id = p_tenant_id;
  if coalesce(v_settings.environment, 'simulated') <> 'simulated' then
    raise exception 'simulator only runs in the simulated environment' using errcode = 'P0001';
  end if;
  select * into v_doc from public.fiscal_documents where tenant_id = p_tenant_id and access_key = p_access_key;
  if v_doc.id is null then
    raise exception 'fiscal document not found for this store' using errcode = 'P0002';
  end if;
  select * into v_reg from public.fiscal_simulator_registry where access_key = p_access_key for update;

  if p_op = 'query' then
    if v_reg.access_key is null then
      return jsonb_build_object('status', 'not_found');
    end if;
    return jsonb_build_object('status', 'authorized', 'protocol', v_reg.protocol, 'cancelled', v_reg.status = 'cancelled');
  elsif p_op = 'cancel' then
    if v_reg.access_key is null or v_reg.status <> 'authorized' then
      return jsonb_build_object('status', 'rejected', 'code', 'SIM-218', 'message', 'Documento não autorizado ou já cancelado no emissor');
    end if;
    if v_reg.authorized_at < now() - interval '24 hours' then
      return jsonb_build_object('status', 'rejected', 'code', 'SIM-501', 'message', 'Prazo de cancelamento encerrado (24 h no simulador)');
    end if;
    v_protocol := 'SIMC' || lpad((abs(hashtext(p_access_key || 'c')) % 1000000000)::text, 11, '0');
    update public.fiscal_simulator_registry set status = 'cancelled', cancelled_at = now(), cancel_protocol = v_protocol where access_key = p_access_key;
    return jsonb_build_object('status', 'cancelled', 'protocol', v_protocol);
  elsif p_op <> 'submit' then
    raise exception 'invalid simulator operation' using errcode = '22023';
  end if;

  -- Já recebido: o emissor responde duplicidade com o protocolo original.
  if v_reg.access_key is not null then
    update public.fiscal_simulator_registry set received_count = received_count + 1 where access_key = p_access_key;
    return jsonb_build_object('status', 'authorized', 'protocol', v_reg.protocol, 'duplicate', true, 'code', 'SIM-204');
  end if;
  if v_doc.model = '55' and v_doc.recipient_document is null then
    return jsonb_build_object('status', 'rejected', 'code', 'SIM-225', 'message', 'NF-e exige destinatário identificado (CPF ou CNPJ)');
  end if;
  if v_doc.recipient_document is not null and not private.fiscal_valid_document(v_doc.recipient_document) then
    return jsonb_build_object('status', 'rejected', 'code', 'SIM-207', 'message', 'CPF/CNPJ do destinatário inválido');
  end if;
  v_protocol := 'SIM' || lpad((abs(hashtext(p_access_key)) % 1000000000)::text, 12, '0');
  insert into public.fiscal_simulator_registry (access_key, tenant_id, status, protocol) values (p_access_key, p_tenant_id, 'authorized', v_protocol);
  -- Perda de resposta simulada: o emissor autorizou, mas a resposta "não chega".
  if v_settings.simulate_lost_response then
    update public.fiscal_settings set simulate_lost_response = false where tenant_id = p_tenant_id;
    return jsonb_build_object('status', 'lost');
  end if;
  return jsonb_build_object('status', 'authorized', 'protocol', v_protocol);
end;
$$;
revoke execute on function public.fiscal_simulator(uuid, text, text, jsonb) from public, anon;
grant execute on function public.fiscal_simulator(uuid, text, text, jsonb) to authenticated;

-- ---------------------------------------------------------------------
-- Contador e exportação por competência
-- ---------------------------------------------------------------------

create function public.fiscal_grant_accountant(p_tenant_id uuid, p_email text, p_days integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_id uuid;
  v_email text := lower(trim(coalesce(p_email, '')));
begin
  perform private.fiscal_require(p_tenant_id, 'fiscal.manage');
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or coalesce(p_days, 0) not between 1 and 366 then
    raise exception 'invalid accountant grant' using errcode = '22023';
  end if;
  select id into v_user from auth.users where lower(email) = v_email;
  if v_user is null then
    raise exception 'accountant must create a VEXO account first' using errcode = 'P0002';
  end if;
  update public.fiscal_accountant_grants set revoked_at = now() where tenant_id = p_tenant_id and user_id = v_user and revoked_at is null;
  insert into public.fiscal_accountant_grants (tenant_id, user_id, email, granted_by, expires_at)
  values (p_tenant_id, v_user, v_email, auth.uid(), now() + make_interval(days => p_days))
  returning id into v_id;
  perform private.log_audit(p_tenant_id, 'FISCAL_ACCOUNTANT_GRANTED', 'fiscal_accountant_grants', v_id::text, null,
    jsonb_build_object('email', v_email, 'days', p_days));
  return jsonb_build_object('status', 'applied', 'grant_id', v_id);
end;
$$;
revoke execute on function public.fiscal_grant_accountant(uuid, text, integer) from public, anon;
grant execute on function public.fiscal_grant_accountant(uuid, text, integer) to authenticated;

create function public.fiscal_revoke_accountant(p_tenant_id uuid, p_grant_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.fiscal_require(p_tenant_id, 'fiscal.manage');
  update public.fiscal_accountant_grants set revoked_at = now() where id = p_grant_id and tenant_id = p_tenant_id and revoked_at is null;
  if found then
    perform private.log_audit(p_tenant_id, 'FISCAL_ACCOUNTANT_REVOKED', 'fiscal_accountant_grants', p_grant_id::text, null, null);
  end if;
end;
$$;
revoke execute on function public.fiscal_revoke_accountant(uuid, uuid) from public, anon;
grant execute on function public.fiscal_revoke_accountant(uuid, uuid) to authenticated;

-- Lojas que o usuário atual pode exportar como contador.
create function public.fiscal_accountant_stores()
returns table (tenant_id uuid, store_name text, expires_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select g.tenant_id, t.name, g.expires_at
  from public.fiscal_accountant_grants g join public.tenants t on t.id = g.tenant_id
  where g.user_id = auth.uid() and g.revoked_at is null and g.expires_at > now() and t.status = 'active'
  order by t.name
$$;
revoke execute on function public.fiscal_accountant_stores() from public, anon;
grant execute on function public.fiscal_accountant_stores() to authenticated;

-- Exportação por competência (mês de emissão). Equipe com fiscal.view ou
-- contador com concessão ativa daquela loja.
create function public.fiscal_export(p_tenant_id uuid, p_competence date)
returns table (
  issued_on date, kind text, model text, series integer, number integer, access_key text, status text, environment text,
  protocol text, recipient_document text, total_cents bigint, source_ref text, related_access_key text, cancelled_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_from date := date_trunc('month', p_competence)::date;
  v_staff boolean;
begin
  v_staff := auth.uid() is not null and private.has_permission(p_tenant_id, 'fiscal.view');
  if auth.uid() is null or p_competence is null
     or not (v_staff
             or exists (select 1 from public.fiscal_accountant_grants g
                         where g.tenant_id = p_tenant_id and g.user_id = auth.uid() and g.revoked_at is null and g.expires_at > now())) then
    raise exception 'insufficient permission for fiscal export' using errcode = '42501';
  end if;
  -- O contador não é membro (log_audit recusaria): registra direto, com o papel.
  insert into public.audit_logs (tenant_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (p_tenant_id, auth.uid(), 'user', 'FISCAL_EXPORTED', 'fiscal_documents', to_char(v_from, 'YYYY-MM'),
          jsonb_build_object('as', case when v_staff then 'staff' else 'accountant' end));
  return query
  select d.issued_on, d.kind, d.model, d.series, d.number, d.access_key, d.status, d.environment, d.protocol,
         -- CPF/CNPJ mascarado: o contador confere pela chave no emissor.
         case when d.recipient_document is null then null
              else repeat('*', char_length(d.recipient_document) - 4) || right(d.recipient_document, 4) end,
         d.total_cents, d.source_ref, r.access_key, d.cancelled_at
  from public.fiscal_documents d
  left join public.fiscal_documents r on r.id = d.related_document_id
  where d.tenant_id = p_tenant_id and d.status in ('authorized', 'cancelled')
    and d.issued_on >= v_from and d.issued_on < (v_from + interval '1 month')::date
  order by d.issued_on, d.model, d.series, d.number;
end;
$$;
revoke execute on function public.fiscal_export(uuid, date) from public, anon;
grant execute on function public.fiscal_export(uuid, date) to authenticated;
