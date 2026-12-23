BEGIN;
ALTER TABLE public.nave_driver_onboarding ADD COLUMN phone_otp_mode boolean NOT NULL DEFAULT false;
CREATE FUNCTION public.nave_phone_identity(p_phone text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT CASE WHEN n ~ '^55[1-9][0-9][6-9][0-9]{7}$' THEN substr(n,1,4)||'9'||substr(n,5) ELSE n END
 FROM (SELECT regexp_replace(p_phone,'[^0-9]','','g') n) q
$$;
CREATE TABLE public.nave_phone_otp_reservations (
 id uuid PRIMARY KEY, application_id uuid NOT NULL REFERENCES public.nave_driver_onboarding(id),
 phone text NOT NULL CHECK(phone ~ '^\+55[1-9][0-9]9[0-9]{8}$'),
 code_hash text CHECK(code_hash ~ '^[a-f0-9]{64}$'),
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 cost_cents integer NOT NULL CHECK(cost_cents>0),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5)
);
ALTER TABLE public.nave_phone_otp_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nave_phone_otp_reservations FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.nave_phone_otp_reservations TO service_role;
CREATE INDEX nave_phone_otp_phone ON public.nave_phone_otp_reservations(phone,requested_at DESC);
CREATE INDEX nave_phone_otp_application ON public.nave_phone_otp_reservations(application_id,requested_at DESC);
CREATE INDEX nave_phone_otp_time ON public.nave_phone_otp_reservations(requested_at);
CREATE FUNCTION public.nave_onboarding_start_phone(p_browser text,p_challenge text,p_name text,p_email text,p_make text,p_model text,p_plate text,p_year integer)
RETURNS boolean LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NOT public.nave_onboarding_start(p_browser,p_challenge,p_name,p_email,p_make,p_model,p_plate,p_year) THEN RETURN false; END IF;
 UPDATE public.nave_driver_onboarding SET phone_otp_mode=true, challenge_hash=NULL,challenge_expires_at=expires_at WHERE browser_hash=p_browser;
 RETURN true;
END; $$;
CREATE FUNCTION public.nave_phone_otp_reserve(p_browser text,p_phone text,p_id uuid,p_hash text,p_cost integer,p_budget integer)
RETURNS boolean LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r public.nave_driver_onboarding%ROWTYPE; t timestamptz:=clock_timestamp();
BEGIN
 IF p_phone IS NULL OR p_phone !~ '^\+55[1-9][0-9]9[0-9]{8}$' OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR p_id IS NULL OR p_cost IS NULL OR p_budget IS NULL OR p_cost<=0 OR p_budget<p_cost OR p_budget>100000 THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('nave_phone_otp_budget',0));
 SELECT * INTO r FROM public.nave_driver_onboarding WHERE browser_hash=p_browser FOR UPDATE;
 IF NOT FOUND OR NOT r.phone_otp_mode OR r.status<>'awaiting_whatsapp' OR r.expires_at<=t THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.nave_phone_otp_reservations WHERE (application_id=r.id OR phone=p_phone) AND requested_at>t-interval '90 seconds')
 OR (SELECT count(*) FROM public.nave_phone_otp_reservations WHERE application_id=r.id)>=3
 OR (SELECT count(*) FROM public.nave_phone_otp_reservations WHERE phone=p_phone AND requested_at>t-interval '24 hours')>=3
 OR (SELECT count(*) FROM public.nave_phone_otp_reservations WHERE requested_at>t-interval '1 minute')>=5
 OR (SELECT count(*) FROM public.nave_phone_otp_reservations WHERE requested_at>=(date_trunc('day',t AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'))>=50
 OR coalesce((SELECT sum(cost_cents) FROM public.nave_phone_otp_reservations WHERE requested_at>=(date_trunc('day',t AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')),0)+p_cost>p_budget THEN RETURN false; END IF;
 UPDATE public.nave_phone_otp_reservations SET code_hash=NULL WHERE application_id=r.id AND code_hash IS NOT NULL;
 INSERT INTO public.nave_phone_otp_reservations(id,application_id,phone,code_hash,cost_cents) VALUES(p_id,r.id,p_phone,p_hash,p_cost);
 RETURN true;
END; $$;
CREATE FUNCTION public.nave_phone_otp_verify(p_browser text,p_id uuid,p_hash text)
RETURNS boolean LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r public.nave_driver_onboarding%ROWTYPE; c public.nave_phone_otp_reservations%ROWTYPE;
BEGIN
 SELECT * INTO r FROM public.nave_driver_onboarding WHERE browser_hash=p_browser FOR UPDATE;
 IF NOT FOUND OR NOT r.phone_otp_mode OR r.status<>'awaiting_whatsapp' OR r.expires_at<=clock_timestamp() THEN RETURN false; END IF;
 SELECT * INTO c FROM public.nave_phone_otp_reservations WHERE id=p_id AND application_id=r.id FOR UPDATE;
 IF NOT FOUND OR c.code_hash IS NULL OR c.attempts>=5 OR c.requested_at<=clock_timestamp()-interval '5 minutes' THEN RETURN false; END IF;
 UPDATE public.nave_phone_otp_reservations SET attempts=attempts+1,code_hash=CASE WHEN c.attempts>=4 OR c.code_hash=p_hash THEN NULL ELSE code_hash END WHERE id=c.id;
 IF c.code_hash IS DISTINCT FROM p_hash THEN RETURN false; END IF;
 UPDATE public.nave_driver_onboarding SET phone_e164=c.phone,whatsapp_verified_at=clock_timestamp(),status='awaiting_email' WHERE id=r.id;
 RETURN true;
END; $$;
CREATE FUNCTION public.nave_phone_otp_cleanup() RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 UPDATE public.nave_phone_otp_reservations SET code_hash=NULL WHERE code_hash IS NOT NULL AND requested_at<=clock_timestamp()-interval '5 minutes';
 DELETE FROM public.nave_phone_otp_reservations WHERE requested_at<clock_timestamp()-interval '8 days';
END; $$;
REVOKE ALL ON FUNCTION public.nave_phone_identity(text), public.nave_onboarding_start_phone(text,text,text,text,text,text,text,integer),public.nave_phone_otp_reserve(text,text,uuid,text,integer,integer), public.nave_phone_otp_verify(text,uuid,text),public.nave_phone_otp_cleanup() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nave_phone_identity(text),public.nave_onboarding_start_phone(text,text,text,text,text,text,text,integer),public.nave_phone_otp_reserve(text,text,uuid,text,integer,integer),public.nave_phone_otp_verify(text,uuid,text),public.nave_phone_otp_cleanup() TO service_role;
CREATE OR REPLACE FUNCTION public.nave_onboarding_finalize(p_browser text,p_user uuid)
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
    OR (nullif(v_user.phone,'') IS NOT NULL AND public.nave_phone_identity(v_user.phone)<>public.nave_phone_identity(r.phone_e164)) THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(public.nave_phone_identity(r.phone_e164),0));
  IF EXISTS(SELECT 1 FROM public.driver_profiles WHERE user_id=p_user)
     OR EXISTS(SELECT 1 FROM public.user_profiles WHERE user_id<>p_user AND public.nave_phone_identity(phone_e164)=public.nave_phone_identity(r.phone_e164))
     OR EXISTS(SELECT 1 FROM public.vehicles WHERE plate=r.vehicle_plate)
     OR EXISTS(SELECT 1 FROM public.nave_driver_onboarding WHERE id<>r.id AND driver_id IS NOT NULL AND (public.nave_phone_identity(phone_e164)=public.nave_phone_identity(r.phone_e164) OR lower(email)=lower(r.email)))
  THEN RETURN false; END IF;
  SELECT * INTO v_profile FROM public.user_profiles WHERE user_id=p_user FOR UPDATE;
  IF FOUND AND nullif(v_profile.phone_e164,'') IS NOT NULL AND public.nave_phone_identity(v_profile.phone_e164)<>public.nave_phone_identity(r.phone_e164) THEN RETURN false; END IF;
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


COMMIT;
