-- RASCUNHO PARA A JANELA (promovido para supabase/migrations na janela 2, 02/01/2027; ainda NÃO aplicado em produção: exige o GO do dono).
-- JON-266 J-2 (paleta por loja): a paleta de destaque do painel passa a poder ser definida POR LOJA, valendo em todos os
-- aparelhos e para todas as pessoas da loja que não escolheram a própria. Complementa `platform-settings.sql` (paleta
-- padrão da plataforma, definida pelo MASTER, que já existe como rascunho e é exercitada no e2e).
--
-- Precedência que o código aplica depois da janela (da mais forte para a mais fraca):
--   1. escolha da pessoa neste aparelho (cookie `os_accent_p_<id>`, J-1);
--   2. paleta da loja (`tenants.panel_accent`, este arquivo);
--   3. paleta padrão da plataforma (`platform_settings.default_accent_painel`);
--   4. vermelho Only Seller.
-- Sem este arquivo o código funciona igual: o passo 2 simplesmente não existe e a tela não oferece "Usar como padrão da loja".
-- Nada aqui roda em produção. Exige o GO do dono para a janela. Desenho e plano de volta em `panel-accent.md`.
--
-- Regras:
-- - Coluna nullable sem default: NULL = "a loja não definiu" (cai para a plataforma). Nenhuma loja existente muda e o ADD COLUMN
--   não reescreve a tabela.
-- - O banco só confere o FORMATO (texto curto em minúsculas, o mesmo de `platform_settings.value`); a lista de paletas válidas é do
--   código (allowlist em features/theme/accent.ts), para acrescentar uma paleta sem migration. Valor desconhecido que chegue do
--   banco cai no passo seguinte da precedência. Aceita também `store` ("usar as cores da minha loja", derivada de primary_color).
-- - Quem grava: a policy de UPDATE que já existe ("tenant staff with settings.update can update their tenant") cobre a coluna
--   nova; RLS protege linha, não coluna. Nenhum GRANT novo. A escolha PESSOAL continua no cookie e não passa pelo banco.
-- - Quem lê: membros da loja e administradores da plataforma (policy de SELECT existente). `anon` NÃO ganha a coluna (o GRANT de
--   colunas de `anon` é uma lista fechada e a vitrine nunca mostra a paleta do painel).
-- - Auditoria: trigger próprio (TENANT_PANEL_ACCENT_UPDATED, antes e depois); a função audit_tenant_changes é uma cadeia `elsif`
--   de um evento por UPDATE e não é reescrita.

alter table public.tenants
  add column if not exists panel_accent text;

alter table public.tenants
  drop constraint if exists tenants_panel_accent_format;

alter table public.tenants
  add constraint tenants_panel_accent_format
    check (panel_accent is null or panel_accent ~ '^[a-z]{3,16}$');

comment on column public.tenants.panel_accent is
  'Paleta de destaque do painel definida pela loja (JON-266 J-2): id da paleta (lista no código) ou store. NULL = não definida (vale a padrão da plataforma). A escolha pessoal (cookie) vence.';

create or replace function private.audit_tenant_panel_accent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.panel_accent is distinct from new.panel_accent then
    perform private.log_audit(
      new.id, 'TENANT_PANEL_ACCENT_UPDATED', 'tenant', new.id::text,
      jsonb_build_object('panel_accent', old.panel_accent),
      jsonb_build_object('panel_accent', new.panel_accent)
    );
  end if;
  return new;
end;
$$;

drop trigger if exists audit_tenant_panel_accent on public.tenants;
create trigger audit_tenant_panel_accent
  after update of panel_accent on public.tenants
  for each row
  execute function private.audit_tenant_panel_accent();
