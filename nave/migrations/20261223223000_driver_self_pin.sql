BEGIN;
-- Permissão de envio de documentos após duas provas independentes.
-- Nenhuma aprovação de motorista, veículo, documento ou corrida nesta migração.
CREATE FUNCTION public.nave_onboarding_issue_verified_invite(p_browser text,p_invite text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE r public.nave_driver_onboarding%ROWTYPE; v_inv public.nave_device_invites%ROWTYPE;
BEGIN
  IF p_invite IS NULL OR p_invite !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
  SELECT * INTO r FROM public.nave_driver_onboarding WHERE browser_hash=p_browser FOR UPDATE;
  IF NOT FOUND OR r.expires_at<=clock_timestamp() OR r.status NOT IN ('awaiting_admin','invite_issued') OR r.reviewed_by IS NOT NULL
    OR r.driver_id IS NULL OR r.auth_user_id IS DISTINCT FROM r.driver_id OR r.whatsapp_verified_at IS NULL OR r.email_verified_at IS NULL OR r.phone_e164 IS NULL THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT 1 FROM auth.users u WHERE u.id=r.driver_id AND NOT u.is_anonymous AND u.email_confirmed_at IS NOT NULL AND lower(u.email)=lower(r.email)) THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.user_profiles u WHERE u.user_id=r.driver_id AND public.nave_signup_phone_identity(u.phone_e164)=public.nave_signup_phone_identity(r.phone_e164)) THEN RETURN false; END IF;
  PERFORM 1 FROM public.driver_profiles WHERE user_id=r.driver_id AND status='pending' AND NOT ear_verified AND NOT background_check_verified FOR UPDATE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM public.nave_pin_devices WHERE driver_id=r.driver_id AND revoked_at IS NULL) THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.vehicles WHERE driver_id=r.driver_id AND plate=r.vehicle_plate AND powertrain='electric' AND status='pending') THEN RETURN false; END IF;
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

REVOKE ALL ON FUNCTION public.nave_onboarding_issue_verified_invite(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nave_onboarding_issue_verified_invite(text,text) TO service_role;
CREATE OR REPLACE FUNCTION public.nave_enroll_pin_device(p_invite text,p_device text,p_salt text,p_pin text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare d uuid;
begin
  select driver_id into d from public.nave_device_invites where secret_hash=p_invite
    and used_at is null and expires_at>clock_timestamp() for update;
  if not found then return false; end if;
  perform 1 from public.driver_profiles where user_id=d and status in ('pending','under_review','rejected','approved') for update;
  if not found then return false; end if;
  if not exists(select 1 from public.nave_device_invites where secret_hash=p_invite and expires_at>clock_timestamp()) then return false; end if;
  -- Inscrição com prova de contato não é recuperação de dispositivo.
  -- Somente convites administrativos separados podem substituir outro PIN.
  if exists(select 1 from public.nave_driver_onboarding where invite_hash=p_invite and status='invite_issued' and reviewed_by is null)
     and exists(select 1 from public.nave_pin_devices where driver_id=d and revoked_at is null) then return false; end if;
  update public.nave_pin_devices set revoked_at=clock_timestamp() where driver_id=d and revoked_at is null;
  insert into public.nave_pin_devices(device_hash,driver_id,salt,pin_hash,expires_at)
    values(p_device,d,p_salt,p_pin,clock_timestamp()+interval '90 days');
  update public.nave_device_invites set used_at=clock_timestamp() where secret_hash=p_invite;
  return true;
end; $$;

COMMIT;
