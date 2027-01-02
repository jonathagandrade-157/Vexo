-- JON-222 Vendas 1, parte 2 — leitores do desconto do cupom. Só reescreve
-- o trecho de pedido do site de duas funções existentes; PDV e pós-venda
-- ficam iguais.
--
-- fiscal_prepare_document: o NF-e do pedido do site somava o preço cheio
-- dos itens. Com cupom, o desconto é rateado por item (discount_cents) e o
-- total do documento é produtos − desconto. O frete nunca entrou no
-- documento e continua fora (frete grátis não muda nada aqui).
--
-- erp_sale_document: o total já era o do pedido (líquido, com frete), mas
-- os itens vão a preço cheio. O documento passa a levar discount_cents,
-- shipping_cents e coupon_code, para o ERP fechar a conta:
-- soma dos itens − desconto + frete = total.
--
-- Pós-venda e reembolso: after_sales_cases só aponta para vendas do PDV
-- (pos_sale_id), e o reembolso do pedido do site é o estorno integral do
-- que foi cobrado (refundPayment sem valor), que já é líquido do desconto
-- e não inclui frete não cobrado. Nada muda ali (teste em coupons.test.ts).

CREATE OR REPLACE FUNCTION public.fiscal_prepare_document(p_tenant_id uuid, p_source_type text, p_reference text, p_recipient_document text, p_recipient_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_settings record;
  v_kind text;
  v_model text;
  v_series integer;
  v_source uuid;
  v_ref text := trim(coalesce(p_reference, ''));
  v_items jsonb;
  v_total bigint;
  v_discount bigint := 0;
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
    select o.id, o.order_number, round(o.discount_total * 100)::bigint into v_source, v_ref, v_discount from public.orders o
     where o.tenant_id = p_tenant_id and o.order_number = v_ref and o.payment_status = 'APPROVED';
    -- Cupom (JON-222 Vendas 1): o desconto do pedido é rateado entre os
    -- itens na proporção do valor de cada um, por arredondamento acumulado
    -- (desconto até o item = floor(desconto × valor acumulado / total)).
    -- A soma dos rateios é exatamente o desconto, nenhum item passa do
    -- próprio valor e o resultado não depende de quem chama. Sem cupom, o
    -- rateio é 0 e o documento fica como antes.
    with lines as (
      select i.product_name, i.quantity, i.created_at, i.id,
             round(i.unit_price * 100)::bigint as unit_cents,
             round(i.unit_price * 100)::bigint * i.quantity as gross
        from public.order_items i where i.order_id = v_source
    ), running as (
      select l.*,
             sum(l.gross) over (order by l.created_at, l.id) as cum,
             sum(l.gross) over () as all_gross
        from lines l
    ), shares as (
      select r.*,
             -- sum(bigint) devolve numeric: sem floor() a divisão daria fração.
             case when r.all_gross > 0 then floor((coalesce(v_discount, 0) * r.cum) / r.all_gross)::bigint else 0 end
           - case when r.all_gross > 0 then floor((coalesce(v_discount, 0) * (r.cum - r.gross)) / r.all_gross)::bigint else 0 end as discount_cents
        from running r
    )
    select jsonb_agg(jsonb_build_object('description', s.product_name, 'quantity', s.quantity, 'unit_cents', s.unit_cents,
                                        'discount_cents', s.discount_cents) order by s.created_at, s.id),
           sum(s.gross) - coalesce(v_discount, 0)
      into v_items, v_total from shares s;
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
$function$;

CREATE OR REPLACE FUNCTION private.erp_sale_document(p_record public.erp_sync_records)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v jsonb;
begin
  if p_record.source_type = 'site_order' then
    select jsonb_build_object(
      'key', p_record.idem_key, 'origin', 'site', 'number', o.order_number, 'date', o.created_at,
      'customer_name', o.customer_name, 'total_cents', round(o.total * 100)::bigint, 'moves_stock', false,
      'discount_cents', round(o.discount_total * 100)::bigint, 'shipping_cents', round(o.shipping_total * 100)::bigint,
      'coupon_code', o.coupon_code,
      'items', coalesce((select jsonb_agg(jsonb_build_object(
          'external_id', private.erp_stock_unit_external(p_record.connection_id, i.product_id, i.variant_id),
          'sku', coalesce(i.variant_sku, (select p.sku from public.products p where p.id = i.product_id)),
          'name', i.product_name || coalesce(' · ' || i.variant_label, ''),
          'quantity', i.quantity, 'unit_price_cents', round(i.unit_price * 100)::bigint) order by i.created_at)
        from public.order_items i where i.order_id = o.id), '[]'::jsonb))
      into v from public.orders o where o.id = p_record.source_id;
  elsif p_record.source_type = 'pos_sale' then
    select jsonb_build_object(
      'key', p_record.idem_key, 'origin', 'pos', 'number', s.sale_number, 'date', s.created_at,
      'customer_name', null, 'total_cents', round(s.total * 100)::bigint, 'moves_stock', false,
      'items', coalesce((select jsonb_agg(jsonb_build_object(
          'external_id', private.erp_stock_unit_external(p_record.connection_id, i.product_id, i.variant_id),
          'sku', i.sku, 'name', i.product_name || coalesce(' · ' || i.variant_label, ''),
          'quantity', i.quantity, 'unit_price_cents', round(i.unit_price * 100)::bigint) order by i.position)
        from public.pos_sale_items i where i.sale_id = s.id), '[]'::jsonb))
      into v from public.pos_sales s where s.id = p_record.source_id;
  end if;
  return v;
end;
$function$;
