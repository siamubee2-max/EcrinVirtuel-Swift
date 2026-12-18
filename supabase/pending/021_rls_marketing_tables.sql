-- ⚠️ NON APPLIQUÉE — à lancer seulement après l'étape 1 ci-dessous.
--
-- Constat (01/11/2026) : 6 tables du schéma public n'ont pas de RLS et le rôle
-- `anon` y a SELECT/INSERT/UPDATE/DELETE. La clé anon est embarquée dans l'IPA :
-- n'importe qui peut donc lire, modifier ou VIDER ces tables via l'API REST.
--
-- Elles ne servent pas à l'app iOS, mais les workflows n8n de Christophe les
-- utilisent AVEC LA CLÉ ANON (user-agent « n8n » dans edge_logs : ~600 GET/jour
-- sur social_schedule, plus content_backlog, brands, v_creative_todo et des
-- POST sur creatives). Activer la RLS sans préparation casserait ces workflows.
--
-- ÉTAPE 1 (n8n, à faire d'abord) : dans chaque credential Supabase/HTTP utilisé
-- par ces workflows, remplacer la clé anon par la clé service_role
-- (Dashboard → Project Settings → API keys). La service_role ignore la RLS.
-- Vérifier qu'un workflow tourne encore.
--
-- ÉTAPE 2 : appliquer ce fichier (SQL editor ou `supabase db push`).

alter table public.creatives                      enable row level security;
alter table public.studio_notes                   enable row level security;
alter table public.brands                         enable row level security;
alter table public.content_backlog                enable row level security;
alter table public.social_schedule                enable row level security;
alter table public.jewelry_names_backup_20260826  enable row level security;

-- Ceinture + bretelles : plus aucun droit pour anon / authenticated.
revoke all on public.creatives, public.studio_notes, public.brands,
              public.content_backlog, public.social_schedule,
              public.jewelry_names_backup_20260826
  from anon, authenticated;

-- Les deux vues SECURITY DEFINER signalées par l'advisor contournent la RLS
-- des tables sous-jacentes : les passer en security_invoker.
alter view public.v_creative_todo set (security_invoker = true);
alter view public.v_publish_media set (security_invoker = true);
revoke all on public.v_creative_todo, public.v_publish_media from anon, authenticated;

-- Retour arrière si un workflow casse :
--   alter table public.<table> disable row level security;
--   grant select, insert, update, delete on public.<table> to anon;
