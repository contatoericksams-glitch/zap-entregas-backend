-- Central NAVE: login por código de e-mail, sem matrícula TOTP.
-- A sessão administrativa passa a valer só depois do código confirmado pela Central.
-- PIN, magic link e código do passageiro não entram nesta tabela e não autorizam a Central.
BEGIN;

CREATE TABLE IF NOT EXISTS public.nave_central_sessions (
  session_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.app_administrators(user_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > created_at)
);
ALTER TABLE public.nave_central_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nave_central_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.nave_central_sessions TO service_role;

CREATE TABLE IF NOT EXISTS public.nave_central_login_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email_hash text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('code_sent','code_rejected','login_ok','login_denied','rate_limited')),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.nave_central_login_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nave_central_login_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.nave_central_login_audit TO service_role;

CREATE OR REPLACE FUNCTION public.nave_is_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS(SELECT 1 FROM public.app_administrators WHERE user_id=(SELECT auth.uid()))
    AND EXISTS(SELECT 1 FROM auth.users
      WHERE id=(SELECT auth.uid()) AND email_confirmed_at IS NOT NULL AND NOT coalesce(is_anonymous,false))
    AND EXISTS(SELECT 1 FROM auth.sessions
      WHERE id::text=(SELECT auth.jwt()->>'session_id') AND user_id=(SELECT auth.uid())
        AND (not_after IS NULL OR not_after>now()))
    AND EXISTS(SELECT 1 FROM public.nave_central_sessions
      WHERE session_id::text=(SELECT auth.jwt()->>'session_id')
        AND user_id=(SELECT auth.uid())
        AND expires_at>now());
$$;
REVOKE ALL ON FUNCTION public.nave_is_admin() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.nave_is_admin() TO authenticated,service_role;

CREATE OR REPLACE FUNCTION public.nave_temporary_invite_scope() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT g.onboarding_id FROM public.nave_central_temporary_invites g
 WHERE g.owner_id=auth.uid() AND g.created_at<=now() AND g.expires_at>now()
 AND EXISTS(SELECT 1 FROM auth.users WHERE id=auth.uid() AND email_confirmed_at IS NOT NULL AND NOT is_anonymous)
 AND EXISTS(SELECT 1 FROM auth.sessions WHERE id::text=auth.jwt()->>'session_id' AND user_id=auth.uid() AND (not_after IS NULL OR not_after>now()))
 AND EXISTS(SELECT 1 FROM public.nave_central_sessions WHERE session_id::text=auth.jwt()->>'session_id' AND user_id=auth.uid() AND expires_at>now())
$$;

COMMIT;
