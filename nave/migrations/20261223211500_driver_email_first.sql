BEGIN;
ALTER TABLE public.nave_driver_onboarding
 ADD COLUMN email_first boolean NOT NULL DEFAULT false,
 ADD COLUMN declared_phone_e164 text CHECK(declared_phone_e164 ~ '^\+55[1-9][0-9]9[0-9]{8}$'),
 ADD COLUMN phone_challenge_nonce text CHECK(phone_challenge_nonce ~ '^[a-f0-9]{32}$');
CREATE FUNCTION public.nave_signup_phone_identity(p_phone text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT CASE WHEN n ~ '^55[1-9][0-9][6-9][0-9]{7}$' THEN substr(n,1,4)||'9'||substr(n,5) ELSE n END FROM (SELECT regexp_replace(p_phone,'[^0-9]','','g') n) q
$$;
CREATE FUNCTION public.nave_onboarding_start_email(p_browser text,p_challenge text,p_name text,p_email text,p_make text,p_model text,p_plate text,p_year integer,p_phone text)
RETURNS boolean LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF p_phone IS NULL OR p_phone !~ '^\+55[1-9][0-9]9[0-9]{8}$' THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('nave_onboarding_start',0));
 IF (SELECT count(*) FROM public.nave_driver_onboarding WHERE declared_phone_e164=p_phone AND created_at>clock_timestamp()-interval '10 minutes')>=3 THEN RETURN false; END IF;
 IF NOT public.nave_onboarding_start(p_browser,p_challenge,p_name,p_email,p_make,p_model,p_plate,p_year) THEN RETURN false; END IF;
 UPDATE public.nave_driver_onboarding SET email_first=true,declared_phone_e164=p_phone,challenge_hash=NULL,challenge_expires_at=expires_at WHERE browser_hash=p_browser;
 RETURN true;
END; $$;
-- Called only after successful Auth OTP and getUser() for the declared email.
CREATE FUNCTION public.nave_onboarding_record_email(p_browser text,p_user uuid,p_nonce text,p_challenge text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.nave_driver_onboarding%ROWTYPE; u record;
BEGIN
 IF p_nonce IS NULL OR p_nonce !~ '^[a-f0-9]{32}$' OR p_challenge IS NULL OR p_challenge !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
 SELECT * INTO r FROM public.nave_driver_onboarding WHERE browser_hash=p_browser FOR UPDATE;
 IF NOT FOUND OR NOT r.email_first OR r.status<>'awaiting_whatsapp' OR r.email_verified_at IS NOT NULL OR r.expires_at<=clock_timestamp() THEN RETURN false; END IF;
 SELECT id,email,email_confirmed_at,phone,is_anonymous INTO u FROM auth.users WHERE id=p_user;
 IF NOT FOUND OR u.is_anonymous IS NOT false OR u.email_confirmed_at IS NULL OR lower(u.email) IS DISTINCT FROM lower(r.email)
 OR (nullif(u.phone,'') IS NOT NULL AND public.nave_signup_phone_identity(u.phone) IS DISTINCT FROM public.nave_signup_phone_identity(r.declared_phone_e164)) THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(public.nave_signup_phone_identity(r.declared_phone_e164),0));
 IF EXISTS(SELECT 1 FROM public.driver_profiles WHERE user_id=p_user)
 OR EXISTS(SELECT 1 FROM public.user_profiles WHERE user_id<>p_user AND public.nave_signup_phone_identity(phone_e164)=public.nave_signup_phone_identity(r.declared_phone_e164))
 OR EXISTS(SELECT 1 FROM public.vehicles WHERE plate=r.vehicle_plate)
 OR EXISTS(SELECT 1 FROM public.nave_driver_onboarding WHERE id<>r.id AND expires_at>clock_timestamp() AND email_verified_at IS NOT NULL AND (auth_user_id=p_user OR (whatsapp_verified_at IS NOT NULL AND public.nave_signup_phone_identity(phone_e164)=public.nave_signup_phone_identity(r.declared_phone_e164)))) THEN RETURN false; END IF;
 UPDATE public.nave_driver_onboarding SET auth_user_id=p_user,email_verified_at=clock_timestamp(),phone_challenge_nonce=p_nonce,challenge_hash=p_challenge,challenge_expires_at=least(clock_timestamp()+interval '30 minutes',expires_at) WHERE id=r.id;
 RETURN true;
END; $$;
CREATE FUNCTION public.nave_onboarding_renew_phone(p_browser text,p_nonce text,p_challenge text)
RETURNS boolean LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF p_nonce IS NULL OR p_nonce !~ '^[a-f0-9]{32}$' OR p_challenge IS NULL OR p_challenge !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
 UPDATE public.nave_driver_onboarding SET phone_challenge_nonce=p_nonce,challenge_hash=p_challenge,challenge_expires_at=least(clock_timestamp()+interval '30 minutes',expires_at)
 WHERE browser_hash=p_browser AND email_first AND email_verified_at IS NOT NULL AND status='awaiting_whatsapp' AND challenge_expires_at<=clock_timestamp() AND expires_at>clock_timestamp();
 RETURN FOUND;
END; $$;
CREATE OR REPLACE FUNCTION public.nave_onboarding_take_email(p_browser text,p_action text)
RETURNS boolean LANGUAGE plpgsql SET search_path=''
AS $$
DECLARE r public.nave_driver_onboarding%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.nave_driver_onboarding WHERE browser_hash=p_browser FOR UPDATE;
  IF NOT FOUND OR NOT ((r.status='awaiting_email' AND r.whatsapp_verified_at IS NOT NULL AND r.email_verified_at IS NULL) OR (r.email_first AND r.status='awaiting_whatsapp' AND r.email_verified_at IS NULL)) OR r.expires_at<=clock_timestamp() THEN RETURN false; END IF;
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


CREATE OR REPLACE FUNCTION public.nave_onboarding_confirm_whatsapp(p_hash text,p_phone text)
RETURNS boolean LANGUAGE plpgsql SET search_path=''
AS $$
DECLARE r public.nave_driver_onboarding%ROWTYPE;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR p_phone IS NULL OR p_phone !~ '^\+55[1-9][0-9]{9,10}$' THEN RETURN false; END IF;
  SELECT * INTO r FROM public.nave_driver_onboarding WHERE challenge_hash=p_hash FOR UPDATE;
  IF NOT FOUND OR r.expires_at<=clock_timestamp() THEN RETURN false; END IF;
  IF r.status='awaiting_email' AND r.phone_e164=p_phone THEN RETURN true; END IF;
  IF r.status<>'awaiting_whatsapp' OR r.challenge_expires_at<=clock_timestamp() THEN RETURN false; END IF;
  IF r.email_first AND (r.email_verified_at IS NULL OR r.auth_user_id IS NULL OR public.nave_signup_phone_identity(p_phone) IS DISTINCT FROM public.nave_signup_phone_identity(r.declared_phone_e164)) THEN RETURN false; END IF;
  UPDATE public.nave_driver_onboarding SET status='awaiting_email',phone_e164=CASE WHEN r.email_first THEN r.declared_phone_e164 ELSE p_phone END,whatsapp_verified_at=clock_timestamp(),challenge_hash=NULL,phone_challenge_nonce=NULL WHERE id=r.id;
  RETURN true;
END;
$$;


CREATE OR REPLACE FUNCTION public.nave_onboarding_finalize(p_browser text,p_user uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE r public.nave_driver_onboarding%ROWTYPE; v_user record; v_profile record;
BEGIN
  SELECT * INTO r FROM public.nave_driver_onboarding WHERE browser_hash=p_browser FOR UPDATE;
  IF NOT FOUND OR r.expires_at<=clock_timestamp() THEN RETURN false; END IF;
  IF r.auth_user_id=p_user AND r.driver_id=p_user AND r.status IN ('awaiting_admin','authorized','invite_issued') THEN RETURN true; END IF;
  IF r.status<>'awaiting_email' OR r.whatsapp_verified_at IS NULL OR r.phone_e164 IS NULL OR p_user IS NULL OR (r.email_first AND (r.email_verified_at IS NULL OR r.auth_user_id IS DISTINCT FROM p_user)) THEN RETURN false; END IF;
  SELECT id,email,email_confirmed_at,phone,is_anonymous INTO v_user FROM auth.users WHERE id=p_user;
  IF NOT FOUND OR v_user.is_anonymous IS NOT false OR v_user.email_confirmed_at IS NULL OR lower(v_user.email) IS DISTINCT FROM lower(r.email)
    OR (nullif(v_user.phone,'') IS NOT NULL AND public.nave_signup_phone_identity(v_user.phone)<>public.nave_signup_phone_identity(r.phone_e164)) THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(public.nave_signup_phone_identity(r.phone_e164),0));
  IF EXISTS(SELECT 1 FROM public.driver_profiles WHERE user_id=p_user)
     OR EXISTS(SELECT 1 FROM public.user_profiles WHERE user_id<>p_user AND public.nave_signup_phone_identity(phone_e164)=public.nave_signup_phone_identity(r.phone_e164))
     OR EXISTS(SELECT 1 FROM public.vehicles WHERE plate=r.vehicle_plate)
     OR EXISTS(SELECT 1 FROM public.nave_driver_onboarding WHERE id<>r.id AND driver_id IS NOT NULL AND (public.nave_signup_phone_identity(phone_e164)=public.nave_signup_phone_identity(r.phone_e164) OR lower(email)=lower(r.email)))
  THEN RETURN false; END IF;
  SELECT * INTO v_profile FROM public.user_profiles WHERE user_id=p_user FOR UPDATE;
  IF FOUND AND nullif(v_profile.phone_e164,'') IS NOT NULL AND public.nave_signup_phone_identity(v_profile.phone_e164)<>public.nave_signup_phone_identity(r.phone_e164) THEN RETURN false; END IF;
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


REVOKE ALL ON FUNCTION public.nave_signup_phone_identity(text),public.nave_onboarding_start_email(text,text,text,text,text,text,text,integer,text),public.nave_onboarding_record_email(text,uuid,text,text),public.nave_onboarding_renew_phone(text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nave_signup_phone_identity(text),public.nave_onboarding_start_email(text,text,text,text,text,text,text,integer,text),public.nave_onboarding_record_email(text,uuid,text,text),public.nave_onboarding_renew_phone(text,text,text) TO service_role;
COMMIT;
