-- Inscrição pública, contato pelo WhatsApp oficial e convite de dispositivo.
-- Nenhuma inscrição, envio ou aprovação é executado por esta migração.
BEGIN;
CREATE TABLE public.nave_driver_onboarding (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  browser_hash text NOT NULL UNIQUE CHECK (browser_hash ~ '^[a-f0-9]{64}$'),
  challenge_hash text UNIQUE CHECK (challenge_hash ~ '^[a-f0-9]{64}$'),
  full_name text NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 120),
  email text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  vehicle_make text NOT NULL CHECK (char_length(vehicle_make) BETWEEN 1 AND 80),
  vehicle_model text NOT NULL CHECK (char_length(vehicle_model) BETWEEN 1 AND 80),
  vehicle_plate text NOT NULL CHECK (vehicle_plate ~ '^[A-Z0-9]{7}$'),
  vehicle_year integer NOT NULL CHECK (vehicle_year BETWEEN 2000 AND 2100),
  phone_e164 text CHECK (phone_e164 ~ '^\+55[1-9][0-9]{9,10}$'),
  status text NOT NULL DEFAULT 'awaiting_whatsapp' CHECK(status IN ('awaiting_whatsapp','awaiting_email','awaiting_admin','authorized','invite_issued','rejected')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  challenge_expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '30 minutes'),
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '7 days'),
  whatsapp_verified_at timestamptz, email_verified_at timestamptz,
  otp_requested_at timestamptz, otp_requests integer NOT NULL DEFAULT 0 CHECK(otp_requests BETWEEN 0 AND 5),
  otp_attempts integer NOT NULL DEFAULT 0 CHECK(otp_attempts BETWEEN 0 AND 6),
  auth_user_id uuid REFERENCES auth.users(id),
  driver_id uuid REFERENCES public.driver_profiles(user_id),
  reviewed_by uuid REFERENCES public.app_administrators(user_id),
  reviewed_at timestamptz,
  invite_hash text CHECK(invite_hash ~ '^[a-f0-9]{64}$')
);
ALTER TABLE public.nave_driver_onboarding ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nave_driver_onboarding FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.nave_driver_onboarding TO service_role;
CREATE INDEX nave_driver_onboarding_queue ON public.nave_driver_onboarding(status,created_at DESC);

-- Só o backend que validou assinatura HMAC da Meta e identificou o remetente
-- chama esta RPC. O candidato inicia a conversa; não há disparo externo.
CREATE FUNCTION public.nave_onboarding_confirm_whatsapp(p_hash text,p_phone text)
RETURNS boolean LANGUAGE plpgsql SET search_path=''
AS $$
DECLARE r public.nave_driver_onboarding%ROWTYPE;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR p_phone IS NULL OR p_phone !~ '^\+55[1-9][0-9]{9,10}$' THEN RETURN false; END IF;
  SELECT * INTO r FROM public.nave_driver_onboarding WHERE challenge_hash=p_hash FOR UPDATE;
  IF NOT FOUND OR r.expires_at<=clock_timestamp() THEN RETURN false; END IF;
  IF r.status='awaiting_email' AND r.phone_e164=p_phone THEN RETURN true; END IF;
  IF r.status<>'awaiting_whatsapp' OR r.challenge_expires_at<=clock_timestamp() THEN RETURN false; END IF;
  UPDATE public.nave_driver_onboarding SET status='awaiting_email',phone_e164=p_phone,whatsapp_verified_at=clock_timestamp(),challenge_hash=NULL WHERE id=r.id;
  RETURN true;
END;
$$;

-- Limites persistentes para não abusar da API de e-mail nem da verificação.
CREATE FUNCTION public.nave_onboarding_take_email(p_browser text,p_action text)
RETURNS boolean LANGUAGE plpgsql SET search_path=''
AS $$
DECLARE r public.nave_driver_onboarding%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.nave_driver_onboarding WHERE browser_hash=p_browser FOR UPDATE;
  IF NOT FOUND OR r.status<>'awaiting_email' OR r.whatsapp_verified_at IS NULL OR r.expires_at<=clock_timestamp() THEN RETURN false; END IF;
  IF p_action='send' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(lower(r.email),0));
    IF coalesce((SELECT sum(otp_requests) FROM public.nave_driver_onboarding
      WHERE lower(email)=lower(r.email) AND otp_requested_at>clock_timestamp()-interval '1 hour'),0)>=5
      OR r.otp_requests>=5 OR (r.otp_requested_at IS NOT NULL AND r.otp_requested_at>clock_timestamp()-interval '90 seconds') THEN RETURN false; END IF;
    UPDATE public.nave_driver_onboarding SET otp_requests=otp_requests+1,otp_requested_at=clock_timestamp() WHERE id=r.id;
  ELSIF p_action='verify' THEN
    IF r.otp_attempts>=6 OR r.otp_requested_at IS NULL OR r.otp_requested_at<clock_timestamp()-interval '1 hour' THEN RETURN false; END IF;
    UPDATE public.nave_driver_onboarding SET otp_attempts=otp_attempts+1 WHERE id=r.id;
  ELSE RETURN false;
  END IF;
  RETURN true;
END;
$$;

-- Somente após um OTP validado pelo serviço Auth, com e-mail confirmado e o
-- navegador/challenge WhatsApp vinculados. Não cria usuário Auth por SQL, não
-- confirma e-mail em nome de terceiros, não assume cadastro de outro motorista.
CREATE FUNCTION public.nave_onboarding_finalize(p_browser text,p_user uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE r public.nave_driver_onboarding%ROWTYPE; v_user record; v_profile record;
BEGIN
  SELECT * INTO r FROM public.nave_driver_onboarding WHERE browser_hash=p_browser FOR UPDATE;
  IF NOT FOUND OR r.expires_at<=clock_timestamp() THEN RETURN false; END IF;
  IF r.auth_user_id=p_user AND r.driver_id=p_user AND r.status IN ('awaiting_admin','authorized','invite_issued') THEN RETURN true; END IF;
  IF r.status<>'awaiting_email' OR r.whatsapp_verified_at IS NULL OR r.phone_e164 IS NULL OR p_user IS NULL THEN RETURN false; END IF;
  SELECT id,email,email_confirmed_at,phone,is_anonymous INTO v_user FROM auth.users WHERE id=p_user;
  IF NOT FOUND OR v_user.is_anonymous IS NOT false OR v_user.email_confirmed_at IS NULL OR lower(v_user.email) IS DISTINCT FROM lower(r.email)
    OR (nullif(v_user.phone,'') IS NOT NULL AND regexp_replace(v_user.phone,'[^0-9]','','g')<>regexp_replace(r.phone_e164,'[^0-9]','','g')) THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(r.phone_e164,0));
  IF EXISTS(SELECT 1 FROM public.driver_profiles WHERE user_id=p_user)
     OR EXISTS(SELECT 1 FROM public.user_profiles WHERE user_id<>p_user AND regexp_replace(phone_e164,'[^0-9]','','g')=regexp_replace(r.phone_e164,'[^0-9]','','g'))
     OR EXISTS(SELECT 1 FROM public.vehicles WHERE plate=r.vehicle_plate)
     OR EXISTS(SELECT 1 FROM public.nave_driver_onboarding WHERE id<>r.id AND driver_id IS NOT NULL AND (phone_e164=r.phone_e164 OR lower(email)=lower(r.email)))
  THEN RETURN false; END IF;
  SELECT * INTO v_profile FROM public.user_profiles WHERE user_id=p_user FOR UPDATE;
  IF FOUND AND nullif(v_profile.phone_e164,'') IS NOT NULL AND regexp_replace(v_profile.phone_e164,'[^0-9]','','g')<>regexp_replace(r.phone_e164,'[^0-9]','','g') THEN RETURN false; END IF;
  INSERT INTO public.user_profiles(user_id,display_name,phone_e164) VALUES(p_user,r.full_name,r.phone_e164)
    ON CONFLICT(user_id) DO UPDATE SET phone_e164=excluded.phone_e164,
      display_name=CASE WHEN public.user_profiles.display_name='' THEN excluded.display_name ELSE public.user_profiles.display_name END,
      updated_at=clock_timestamp();
  INSERT INTO public.driver_profiles(user_id,status,ear_verified,background_check_verified)
    VALUES(p_user,'pending',false,false);
  INSERT INTO public.vehicles(driver_id,plate,make,model,model_year,powertrain,status)
    VALUES(p_user,r.vehicle_plate,r.vehicle_make,r.vehicle_model,r.vehicle_year,'electric','pending');
  UPDATE public.nave_driver_onboarding SET status='awaiting_admin',email_verified_at=clock_timestamp(),
      auth_user_id=p_user,driver_id=p_user WHERE id=r.id;
  RETURN true;
EXCEPTION WHEN unique_violation THEN RETURN false;
END;
$$;

-- Autorização de convite, não liberação comercial. Revisor MFA independente.
CREATE FUNCTION public.nave_admin_decide_onboarding(p_id uuid,p_decision text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE r public.nave_driver_onboarding%ROWTYPE;
BEGIN
  IF NOT public.nave_is_admin() OR p_decision IS NULL OR p_decision NOT IN ('authorized','rejected') THEN RETURN false; END IF;
  SELECT * INTO r FROM public.nave_driver_onboarding WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR r.expires_at<=clock_timestamp() OR r.status<>'awaiting_admin'
    OR r.driver_id IS NULL OR r.driver_id=auth.uid() OR r.whatsapp_verified_at IS NULL OR r.email_verified_at IS NULL THEN RETURN false; END IF;
  PERFORM 1 FROM public.driver_profiles WHERE user_id=r.driver_id AND status='pending' AND NOT ear_verified AND NOT background_check_verified FOR UPDATE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM public.nave_pin_devices WHERE driver_id=r.driver_id AND revoked_at IS NULL)
    OR EXISTS(SELECT 1 FROM public.nave_device_invites WHERE driver_id=r.driver_id AND used_at IS NULL AND expires_at>clock_timestamp())
    THEN RETURN false; END IF;
  UPDATE public.nave_driver_onboarding SET status=p_decision,reviewed_at=clock_timestamp(),reviewed_by=auth.uid() WHERE id=r.id;
  RETURN true;
END;
$$;

-- O convite é vinculado ao navegador que originou a inscrição. Nunca existe
-- segredo de convite em texto na base. O endpoint retorna somente ao cookie
-- titular, e o PIN usa o protocolo de dispositivo já existente.
CREATE FUNCTION public.nave_onboarding_issue_invite(p_browser text,p_invite text)
RETURNS boolean LANGUAGE plpgsql SET search_path=''
AS $$
DECLARE r public.nave_driver_onboarding%ROWTYPE; v_inv public.nave_device_invites%ROWTYPE;
BEGIN
  IF p_invite IS NULL OR p_invite !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
  SELECT * INTO r FROM public.nave_driver_onboarding WHERE browser_hash=p_browser FOR UPDATE;
  IF NOT FOUND OR r.expires_at<=clock_timestamp() OR r.status NOT IN ('authorized','invite_issued') OR r.reviewed_by IS NULL
    OR r.driver_id IS NULL OR r.whatsapp_verified_at IS NULL OR r.email_verified_at IS NULL THEN RETURN false; END IF;
  PERFORM 1 FROM public.driver_profiles WHERE user_id=r.driver_id AND status='pending' AND NOT ear_verified AND NOT background_check_verified FOR UPDATE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM public.nave_pin_devices WHERE driver_id=r.driver_id AND revoked_at IS NULL) THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM public.nave_device_invites WHERE driver_id=r.driver_id AND secret_hash<>p_invite AND used_at IS NULL AND expires_at>clock_timestamp())
    THEN RETURN false; END IF;
  IF r.status='invite_issued' THEN
    IF r.invite_hash IS DISTINCT FROM p_invite THEN RETURN false; END IF;
    SELECT * INTO v_inv FROM public.nave_device_invites WHERE secret_hash=p_invite AND driver_id=r.driver_id FOR UPDATE;
    IF NOT FOUND OR v_inv.used_at IS NOT NULL THEN RETURN false; END IF;
    IF v_inv.expires_at<=clock_timestamp() THEN
      UPDATE public.nave_device_invites SET expires_at=least(clock_timestamp()+interval '30 minutes',r.expires_at) WHERE secret_hash=p_invite;
    END IF;
  ELSE
    INSERT INTO public.nave_device_invites(secret_hash,driver_id,expires_at)
      VALUES(p_invite,r.driver_id,least(clock_timestamp()+interval '30 minutes',r.expires_at));
    UPDATE public.nave_driver_onboarding SET status='invite_issued',invite_hash=p_invite WHERE id=r.id;
  END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.nave_onboarding_confirm_whatsapp(text,text),
 public.nave_onboarding_take_email(text,text),public.nave_onboarding_finalize(text,uuid),
 public.nave_onboarding_issue_invite(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nave_onboarding_confirm_whatsapp(text,text),
 public.nave_onboarding_take_email(text,text),public.nave_onboarding_finalize(text,uuid),
 public.nave_onboarding_issue_invite(text,text) TO service_role;
REVOKE ALL ON FUNCTION public.nave_admin_decide_onboarding(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.nave_admin_decide_onboarding(uuid,text) TO authenticated;
CREATE FUNCTION public.nave_onboarding_start(
 p_browser text,p_challenge text,p_name text,p_email text,p_make text,p_model text,p_plate text,p_year integer)
RETURNS boolean LANGUAGE plpgsql SET search_path=''
AS $$
BEGIN
  -- Serializa o orçamento inicial e elimina challenges expirados sem apagar o histórico de contatos.
  PERFORM pg_advisory_xact_lock(hashtextextended('nave_onboarding_start',0));
  UPDATE public.nave_driver_onboarding SET challenge_hash=NULL
    WHERE challenge_hash IS NOT NULL AND challenge_expires_at<=clock_timestamp();
  IF p_browser IS NULL OR p_browser !~ '^[a-f0-9]{64}$' OR p_challenge IS NULL OR p_challenge !~ '^[a-f0-9]{64}$'
    OR p_name IS NULL OR char_length(p_name) NOT BETWEEN 2 AND 120 OR p_email IS NULL OR char_length(p_email) NOT BETWEEN 3 AND 254
    OR p_make IS NULL OR char_length(p_make) NOT BETWEEN 1 AND 80 OR p_model IS NULL OR char_length(p_model) NOT BETWEEN 1 AND 80
    OR p_plate IS NULL OR p_plate !~ '^[A-Z0-9]{7}$' OR p_year IS NULL OR p_year NOT BETWEEN 2000 AND 2100 THEN RETURN false; END IF;
  IF (SELECT count(*) FROM public.nave_driver_onboarding WHERE created_at>clock_timestamp()-interval '1 minute')>=30
     OR (SELECT count(*) FROM public.nave_driver_onboarding WHERE lower(email)=lower(p_email) AND created_at>clock_timestamp()-interval '10 minutes')>=3 THEN RETURN false; END IF;
  INSERT INTO public.nave_driver_onboarding(browser_hash,challenge_hash,full_name,email,vehicle_make,vehicle_model,vehicle_plate,vehicle_year)
    VALUES(p_browser,p_challenge,p_name,lower(p_email),p_make,p_model,p_plate,p_year);
  RETURN true;
EXCEPTION WHEN unique_violation THEN RETURN false;
END;
$$;
CREATE FUNCTION public.nave_onboarding_expire_challenges()
RETURNS void LANGUAGE sql SET search_path=''
AS $$
 UPDATE public.nave_driver_onboarding SET challenge_hash=NULL
    WHERE challenge_hash IS NOT NULL AND challenge_expires_at<=clock_timestamp()
$$;
REVOKE ALL ON FUNCTION public.nave_onboarding_start(text,text,text,text,text,text,text,integer),
 public.nave_onboarding_expire_challenges() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nave_onboarding_start(text,text,text,text,text,text,text,integer),
 public.nave_onboarding_expire_challenges() TO service_role;

COMMIT;
