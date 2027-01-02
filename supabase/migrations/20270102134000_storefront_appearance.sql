-- RASCUNHO PARA A JANELA (promovido para supabase/migrations na janela 2, 02/01/2027; ainda NÃO aplicado em produção: exige o GO do dono).
-- Parte E (JON-266): personalização ampliada da vitrine.
--
-- O que destrava:
--   1. O modelo `casa` (e os outros 5 ids da C-2) no CHECK de tenants.storefront_template.
--   2. tenants.appearance_settings (jsonb validado pelo banco): par de fontes, formato do cartão, cantos, densidade e
--      estilo do cabeçalho da vitrine.
-- Sem este arquivo o código funciona igual: a vitrine usa os padrões de cada modelo e o seletor não mostra `casa` nem as
-- opções de personalização (fail-closed: o valor que o banco não aceita nunca é oferecido). Nada aqui roda em produção.
-- Exige o GO do dono para a janela. Desenho, ordem de subida e plano de volta em `storefront-appearance.md`.
--
-- Regras:
-- - Aditiva e idempotente. Nenhuma loja existente muda: `appearance_settings` nasce `{}` (= tudo no padrão do modelo) e o
--   default de `storefront_template` continua 'commerce'. A nova lista do CHECK entra NOT VALID e é validada em seguida
--   (mesmo padrão da migration 20261225100000), para não segurar a tabela durante a checagem.
-- - A lista de ids do CHECK é do banco; a lista de ids que a tela oferece é do código (features/settings/appearance-schema.ts).
--   O banco pode aceitar mais do que a tela oferece (foi de propósito: os 5 ids extras são da C-2 e evitam uma segunda janela);
--   nunca o contrário (teste de deriva em tests/unit/storefront-appearance-draft.test.ts).
-- - `appearance_settings` é validado no CHECK da própria coluna, sem função em `private` (o CHECK roda com os privilégios de
--   quem grava, e `authenticated` não tem USAGE em `private`). Só chaves conhecidas, só texto, só valores da lista, no máximo
--   512 bytes, nunca `null` explícito nem array. Chave ausente = padrão do modelo.
-- - Leitura pública: a vitrine lê a coluna como `anon`, então ela entra no GRANT de colunas de `anon` (o mesmo que já libera
--   logo_url, cores e storefront_template). Nada sensível mora aqui: são preferências visuais públicas.
-- - Escrita: a policy de UPDATE já existente ("tenant staff with settings.update can update their tenant") cobre a coluna nova;
--   RLS protege linha, não coluna. Nenhum GRANT novo de escrita.
-- - Auditoria: trigger próprio (TENANT_APPEARANCE_SETTINGS_UPDATED, antes e depois). A função audit_tenant_changes é uma cadeia
--   `elsif` (um evento por UPDATE) e não é reescrita aqui.

-- 1) Modelos novos -------------------------------------------------------------------------------------------------------
alter table public.tenants
  drop constraint if exists tenants_storefront_template_check;

alter table public.tenants
  add constraint tenants_storefront_template_check
    check (storefront_template in (
      'commerce', 'premium', 'minimal', 'editorial', 'fashion', 'mercado', 'tecnologia', 'beleza',
      'casa', 'infantil', 'pets', 'joias', 'produto_unico', 'atacado'
    ))
    not valid;

alter table public.tenants
  validate constraint tenants_storefront_template_check;

-- 2) Personalização ------------------------------------------------------------------------------------------------------
alter table public.tenants
  add column if not exists appearance_settings jsonb not null default '{}'::jsonb;

alter table public.tenants
  drop constraint if exists tenants_appearance_settings_valid;

alter table public.tenants
  add constraint tenants_appearance_settings_valid
    check (
      jsonb_typeof(appearance_settings) = 'object'
      and octet_length(appearance_settings::text) <= 512
      -- só as cinco chaves conhecidas
      and (appearance_settings - array['font_pair', 'card_format', 'corners', 'density', 'header_style']) = '{}'::jsonb
      -- par de fontes: padrao (Geist + Geist), classica (serifada nos títulos), moderna (geométrica nos títulos), elegante (serifada de alto contraste)
      and (not (appearance_settings ? 'font_pair')
           or (jsonb_typeof(appearance_settings -> 'font_pair') = 'string'
               and appearance_settings ->> 'font_pair' in ('padrao', 'classica', 'moderna', 'elegante')))
      -- formato da foto no cartão de produto: quadrado, retrato 3:4 ou retrato 4:5
      and (not (appearance_settings ? 'card_format')
           or (jsonb_typeof(appearance_settings -> 'card_format') = 'string'
               and appearance_settings ->> 'card_format' in ('1:1', '3:4', '4:5')))
      -- cantos: reto, suave ou redondo
      and (not (appearance_settings ? 'corners')
           or (jsonb_typeof(appearance_settings -> 'corners') = 'string'
               and appearance_settings ->> 'corners' in ('reto', 'suave', 'redondo')))
      -- densidade dos espaçamentos
      and (not (appearance_settings ? 'density')
           or (jsonb_typeof(appearance_settings -> 'density') = 'string'
               and appearance_settings ->> 'density' in ('compacta', 'confortavel', 'espacosa')))
      -- estilo do cabeçalho: classico (logo à esquerda), centralizado (logo ao centro), minimo (só logo e ícones)
      and (not (appearance_settings ? 'header_style')
           or (jsonb_typeof(appearance_settings -> 'header_style') = 'string'
               and appearance_settings ->> 'header_style' in ('classico', 'centralizado', 'minimo')))
    )
    not valid;

alter table public.tenants
  validate constraint tenants_appearance_settings_valid;

comment on column public.tenants.appearance_settings is
  'Preferências visuais da vitrine (JON-266 parte E): font_pair, card_format, corners, density, header_style. Objeto jsonb com no máximo 5 chaves conhecidas, valores de texto da lista (CHECK); chave ausente = padrão do modelo. Público (leitura por anon).';

-- 3) Leitura pública (a vitrine lê como anon) ---------------------------------------------------------------------------
grant select (appearance_settings) on table public.tenants to anon;

-- 4) Auditoria ---------------------------------------------------------------------------------------------------------
create or replace function private.audit_tenant_appearance_settings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.appearance_settings is distinct from new.appearance_settings then
    perform private.log_audit(
      new.id, 'TENANT_APPEARANCE_SETTINGS_UPDATED', 'tenant', new.id::text,
      jsonb_build_object('appearance_settings', old.appearance_settings),
      jsonb_build_object('appearance_settings', new.appearance_settings)
    );
  end if;
  return new;
end;
$$;

drop trigger if exists audit_tenant_appearance_settings on public.tenants;
create trigger audit_tenant_appearance_settings
  after update of appearance_settings on public.tenants
  for each row
  execute function private.audit_tenant_appearance_settings();
