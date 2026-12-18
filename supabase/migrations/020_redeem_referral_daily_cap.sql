-- Appliquée en prod le 01/11/2026 (version 20261101104716).
-- Anti-abus parrainage, SANS changer le contrat vu par l'app publiée :
-- même signature, mêmes exceptions (AUTH_REQUIRED, SELF_REFERRAL, INVALID_CODE,
-- ALREADY_REDEEMED), la filleule reçoit toujours +3.
-- Nouveau : la marraine n'est créditée qu'au plus 3 fois par 24 h (en plus du
-- plafond historique de 10). Des comptes anonymes créés en rafale par script
-- ne peuvent plus lui faire gagner 30 essais en quelques secondes.
create or replace function public.redeem_referral(p_referrer uuid)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
DECLARE
  v_redeemer uuid;
  v_referrer_count integer;
  v_referrer_recent integer;
  v_remaining integer;
BEGIN
  v_redeemer := auth.uid();
  IF v_redeemer IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF v_redeemer = p_referrer THEN RAISE EXCEPTION 'SELF_REFERRAL'; END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_referrer) THEN
    RAISE EXCEPTION 'INVALID_CODE';
  END IF;

  -- Une seule utilisation par filleule, à vie.
  BEGIN
    INSERT INTO public.referral_redemptions (redeemer_id, referrer_id)
    VALUES (v_redeemer, p_referrer);
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'ALREADY_REDEEMED';
  END;

  -- Filleule : +3 essais.
  INSERT INTO public.user_quotas (user_id, generations_remaining, plan_type)
  VALUES (v_redeemer, 3, 'free')
  ON CONFLICT (user_id) DO UPDATE
    SET generations_remaining = public.user_quotas.generations_remaining + 3,
        updated_at = now();

  -- Marraine : +3 essais, plafonnée à 10 parrainages au total
  -- ET à 3 parrainages sur les dernières 24 h.
  SELECT count(*) INTO v_referrer_count
  FROM public.referral_redemptions WHERE referrer_id = p_referrer;
  SELECT count(*) INTO v_referrer_recent
  FROM public.referral_redemptions
  WHERE referrer_id = p_referrer AND created_at > now() - interval '24 hours';
  IF v_referrer_count <= 10 AND v_referrer_recent <= 3 THEN
    INSERT INTO public.user_quotas (user_id, generations_remaining, plan_type)
    VALUES (p_referrer, 3, 'free')
    ON CONFLICT (user_id) DO UPDATE
      SET generations_remaining = public.user_quotas.generations_remaining + 3,
          updated_at = now();
  END IF;

  SELECT generations_remaining INTO v_remaining
  FROM public.user_quotas WHERE user_id = v_redeemer;
  RETURN COALESCE(v_remaining, 3);
END;
$function$;
