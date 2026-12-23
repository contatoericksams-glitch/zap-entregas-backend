BEGIN;
CREATE TABLE public.nave_central_temporary_invites (
 owner_id uuid PRIMARY KEY REFERENCES public.app_administrators(user_id) ON DELETE CASCADE,
 onboarding_id uuid NOT NULL REFERENCES public.nave_driver_onboarding(id),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 CHECK(expires_at>created_at AND expires_at<=created_at+interval '2 hours')
);
ALTER TABLE public.nave_central_temporary_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nave_central_temporary_invites FROM PUBLIC,anon,authenticated,service_role;
-- Grant creation requires the independently authorized database operator.
CREATE FUNCTION public.nave_temporary_invite_scope() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT g.onboarding_id FROM public.nave_central_temporary_invites g
 WHERE g.owner_id=auth.uid() AND g.created_at<=now() AND g.expires_at>now()
 AND coalesce(auth.jwt()->>'aal'='aal1',false)
 AND coalesce(auth.jwt()->'amr' @> '[{"method":"password"}]'::jsonb,false)
 AND EXISTS(SELECT 1 FROM auth.users WHERE id=auth.uid() AND email_confirmed_at IS NOT NULL AND NOT is_anonymous)
 AND EXISTS(SELECT 1 FROM auth.sessions WHERE id::text=auth.jwt()->>'session_id' AND user_id=auth.uid() AND (not_after IS NULL OR not_after>now()))
 AND NOT EXISTS(SELECT 1 FROM auth.mfa_factors WHERE user_id=auth.uid() AND status='verified')
$$;
CREATE FUNCTION public.nave_temporary_authorize_invite(p_id uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.nave_driver_onboarding%ROWTYPE; g public.nave_central_temporary_invites%ROWTYPE;
BEGIN
 IF p_id IS NULL OR public.nave_temporary_invite_scope() IS DISTINCT FROM p_id THEN RETURN false; END IF;
 SELECT * INTO g FROM public.nave_central_temporary_invites WHERE owner_id=auth.uid() FOR UPDATE;
 IF NOT FOUND OR g.onboarding_id<>p_id OR g.consumed_at IS NOT NULL OR g.expires_at<=clock_timestamp() THEN RETURN false; END IF;
 SELECT * INTO r FROM public.nave_driver_onboarding WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR r.expires_at<=clock_timestamp() OR r.status<>'awaiting_admin' OR r.driver_id IS NULL OR r.driver_id=auth.uid() OR r.auth_user_id IS DISTINCT FROM r.driver_id OR r.whatsapp_verified_at IS NULL OR r.email_verified_at IS NULL THEN RETURN false; END IF;
 PERFORM 1 FROM public.driver_profiles WHERE user_id=r.driver_id AND status='pending' AND NOT ear_verified AND NOT background_check_verified FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public.nave_pin_devices WHERE driver_id=r.driver_id AND revoked_at IS NULL)
 OR EXISTS(SELECT 1 FROM public.nave_device_invites WHERE driver_id=r.driver_id AND used_at IS NULL AND expires_at>clock_timestamp()) THEN RETURN false; END IF;
 UPDATE public.nave_driver_onboarding SET status='authorized',reviewed_at=clock_timestamp(),reviewed_by=auth.uid() WHERE id=r.id;
 UPDATE public.nave_central_temporary_invites SET consumed_at=clock_timestamp() WHERE owner_id=auth.uid();
 RETURN true;
END; $$;
REVOKE ALL ON FUNCTION public.nave_temporary_invite_scope(),public.nave_temporary_authorize_invite(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.nave_temporary_invite_scope(),public.nave_temporary_authorize_invite(uuid) TO authenticated;
COMMIT;
