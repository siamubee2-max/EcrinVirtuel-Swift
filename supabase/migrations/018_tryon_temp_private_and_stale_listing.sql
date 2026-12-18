-- Appliquée en prod le 01/11/2026 (version 20261101104542).
-- tryon-temp ne contient que des photos transitoires (visage + produit) que
-- tryon-generate lit via des URL SIGNÉES. Il était resté public : quiconque
-- connaissait un chemin pouvait lire une photo de visage.
update storage.buckets
set public = false,
    file_size_limit = 10485760,
    allowed_mime_types = array['image/jpeg','image/png','image/heic','image/webp']
where id = 'tryon-temp';

-- Liste des objets périmés, réservée au service_role (fonction tryon-temp-purge).
create or replace function public.tryon_temp_stale_objects(p_min_age interval default interval '15 minutes')
returns table(name text)
language sql
security definer
set search_path = ''
as $$
  select o.name
  from storage.objects o
  where o.bucket_id = 'tryon-temp'
    and o.created_at < now() - p_min_age
  order by o.created_at
  limit 1000;
$$;

revoke all on function public.tryon_temp_stale_objects(interval) from public, anon, authenticated;
grant execute on function public.tryon_temp_stale_objects(interval) to service_role;
