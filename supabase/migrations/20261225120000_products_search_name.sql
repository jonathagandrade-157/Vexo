-- JON-222 visual 4 — busca da vitrine sem diferença de acento nem de caixa.
--
-- "ceramica" e "CERÂMICA" acham "Cerâmica"; "tenis" acha "Tênis". O nome
-- normalizado (minúsculas, sem acento) vira uma coluna gerada, e a vitrine
-- busca nela com o termo normalizado do mesmo jeito
-- (searchNormalize em features/storefront/listing-page.ts usa as mesmas
-- duas listas de letras abaixo).
--
-- Sem extensão: unaccent() não é IMMUTABLE e não pode gerar coluna; translate
-- e lower são. translate troca primeiro as letras acentuadas (maiúsculas e
-- minúsculas) e lower cuida do resto, sem depender da localidade do banco.
--
-- Aditiva: função nova e coluna nova calculada pelo próprio banco (ninguém
-- escreve nela); nenhum valor existente muda. A coluna STORED reescreve a
-- tabela products uma vez, com bloqueio, ao ser criada (o catálogo do piloto
-- é pequeno). Ordem de aplicação: depois de 20261225110000 e ANTES do código
-- que busca em search_name.
create function public.search_normalize(value text)
  returns text
  language sql
  immutable
  parallel safe
  set search_path = ''
as $$
  select pg_catalog.lower(pg_catalog.translate(value, 'áàâãäåāéèêëēíìîïīóòôõöøōúùûüūçñýÿÁÀÂÃÄÅĀÉÈÊËĒÍÌÎÏĪÓÒÔÕÖØŌÚÙÛÜŪÇÑÝŸ', 'aaaaaaaeeeeeiiiiiooooooouuuuucnyyaaaaaaaeeeeeiiiiiooooooouuuuucnyy'))
$$;

comment on function public.search_normalize(text) is
  'Minúsculas e sem acento (lista fixa de letras latinas), para a busca da vitrine. Mesma regra de searchNormalize no código.';

alter table public.products
  add column search_name text
    generated always as (public.search_normalize(name)) stored;

comment on column public.products.search_name is
  'Nome do produto em minúsculas e sem acento, gerado pelo banco; a busca da vitrine compara com o termo normalizado do mesmo jeito.';
