-- Teste de segurança de 14/12/2026: a policy de SELECT "anyone can view"
-- em storage.objects deixava qualquer visitante (anon) ou usuário logado
-- LISTAR, pela API de Storage, os nomes de todos os arquivos de todas as
-- lojas nos buckets product-media e tenant-media.
--
-- A leitura das imagens pela vitrine não depende dessa policy: os dois
-- buckets continuam públicos (storage.buckets.public = true), e o endpoint
-- /storage/v1/object/public/... e o otimizador do next/image servem os
-- arquivos sem passar por RLS. O SELECT em storage.objects só é necessário
-- para a equipe da loja: remove() e upload com upsert exigem SELECT além
-- de DELETE/UPDATE. Por isso a leitura passa a seguir exatamente as mesmas
-- permissões das policies de escrita já existentes, na pasta da própria
-- loja ({tenant_id}/...). Todos os objetos em produção seguem esse
-- formato (verificado em 14/12/2026: 0 objetos fora dele).

drop policy if exists "anyone can view product-media objects" on storage.objects;
drop policy if exists "anyone can view tenant-media objects" on storage.objects;

create policy "tenant staff can view product-media objects"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'product-media'
    and (
      private.has_permission((storage.foldername(name))[1]::uuid, 'products.create')
      or private.has_permission((storage.foldername(name))[1]::uuid, 'products.update')
      or private.has_permission((storage.foldername(name))[1]::uuid, 'products.delete')
    )
  );

create policy "tenant staff with settings.update can view tenant-media objects"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'tenant-media' and private.has_permission((storage.foldername(name))[1]::uuid, 'settings.update'));
