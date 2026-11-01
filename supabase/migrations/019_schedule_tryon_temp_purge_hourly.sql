-- Appliquée en prod le 01/11/2026 (version 20261101104634).
-- Toutes les heures à :17, la fonction tryon-temp-purge supprime les photos
-- transitoires de plus de 15 min (filet de sécurité RGPD si le runtime coupe
-- tryon-generate avant son nettoyage).
create extension if not exists pg_cron;

-- La clé anon (publique, embarquée dans l'app) est rangée dans Vault sous le
-- nom `tryon_purge_anon_key`. En prod elle a été créée avec :
--   select vault.create_secret('<SUPABASE_ANON_KEY>', 'tryon_purge_anon_key',
--          'JWT anon utilisé par le job pg_cron tryon-temp-purge');

select cron.schedule(
  'tryon-temp-purge',
  '17 * * * *',
  $job$
  select net.http_post(
    url     := 'https://vffafgzlsmfecqejoytw.supabase.co/functions/v1/tryon-temp-purge',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'tryon_purge_anon_key')
    ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 20000
  );
  $job$
);
