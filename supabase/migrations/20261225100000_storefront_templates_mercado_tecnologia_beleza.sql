-- JON-222 visual 4 — três modelos novos de vitrine: mercado (compra rápida e
-- recorrente), tecnologia (comparação) e beleza (descoberta por coleção).
--
-- Aditiva: só amplia a lista aceita por tenants.storefront_template. Nenhum
-- valor existente muda e o default continua 'commerce'. A nova regra entra
-- NOT VALID e é validada em seguida (todas as linhas já usam um dos 5 modelos
-- antigos), para não segurar a tabela durante a checagem.
alter table public.tenants
  drop constraint tenants_storefront_template_check;

alter table public.tenants
  add constraint tenants_storefront_template_check
    check (storefront_template in ('commerce', 'premium', 'minimal', 'editorial', 'fashion', 'mercado', 'tecnologia', 'beleza'))
    not valid;

alter table public.tenants
  validate constraint tenants_storefront_template_check;
