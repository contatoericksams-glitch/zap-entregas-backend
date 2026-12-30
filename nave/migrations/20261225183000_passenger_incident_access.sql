BEGIN;
CREATE TABLE public.nave_passenger_incident_audit(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL,
 ride_id uuid NOT NULL,
 case_reference text NOT NULL CHECK(case_reference ~ '^[A-Za-z0-9_-]{4,48}$'),
 reason_category text NOT NULL CHECK(reason_category IN ('driver_safety','incident_support','legal_request')),
 data_scope text NOT NULL CHECK(data_scope IN ('identity','residence','photo')),
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.nave_passenger_incident_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nave_passenger_incident_audit FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX nave_incident_audit_actor_time ON public.nave_passenger_incident_audit(actor_id,occurred_at DESC);
CREATE FUNCTION public.nave_record_passenger_incident_access(p_ride uuid,p_case text,p_reason text,p_scope text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $incident$
BEGIN
 IF NOT public.nave_is_admin() OR p_ride IS NULL OR p_case IS NULL OR p_case !~ '^[A-Za-z0-9_-]{4,48}$'
 OR p_reason IS NULL OR p_reason NOT IN ('driver_safety','incident_support','legal_request')
 OR p_scope IS NULL OR p_scope NOT IN ('identity','residence','photo') THEN RETURN false; END IF;
 -- Only a real ride already accepted by a different driver, never a lookup by CPF.
 IF NOT EXISTS(SELECT 1 FROM public.nave_wa_ride_requests r
 JOIN public.nave_passenger_private_profiles p ON p.auth_user_id=r.web_passenger_id
 WHERE r.id=p_ride AND r.quote_is_test_only=false AND r.web_passenger_id IS NOT NULL
 AND r.accepted_driver_id IS NOT NULL AND r.accepted_driver_id<>auth.uid() AND r.web_passenger_id<>auth.uid()
 AND r.status IN ('accepted','arriving','in_progress','completed','cancelled')
 AND p.purge_started_at IS NULL AND (p.expires_at>clock_timestamp() OR p.retention_hold_until>clock_timestamp())) THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('nave-passenger-incident-audit',0));
 IF (SELECT count(*) FROM public.nave_passenger_incident_audit WHERE actor_id=auth.uid() AND occurred_at>clock_timestamp()-interval '24 hours')>=5
 OR (SELECT count(*) FROM public.nave_passenger_incident_audit WHERE occurred_at>clock_timestamp()-interval '24 hours')>=30 THEN RETURN false; END IF;
 INSERT INTO public.nave_passenger_incident_audit(actor_id,ride_id,case_reference,reason_category,data_scope) VALUES(auth.uid(),p_ride,p_case,p_reason,p_scope);
 RETURN true;
END; $incident$;
REVOKE ALL ON FUNCTION public.nave_record_passenger_incident_access(uuid,text,text,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.nave_record_passenger_incident_access(uuid,text,text,text) TO authenticated;
COMMIT;
