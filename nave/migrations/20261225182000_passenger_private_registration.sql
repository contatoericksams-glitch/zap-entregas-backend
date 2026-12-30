BEGIN;
CREATE TABLE public.nave_passenger_private_profiles(
 auth_user_id uuid PRIMARY KEY REFERENCES public.nave_passenger_web_accounts(auth_user_id) ON DELETE RESTRICT,
 encrypted_fields text NOT NULL CHECK(length(encrypted_fields) BETWEEN 80 AND 4096),
 selfie_path text NOT NULL UNIQUE CHECK(selfie_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.enc$'),
 notice_version text NOT NULL CHECK(notice_version='passenger-safety-v1'),
 acknowledged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 last_used_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '12 months'),
 purge_started_at timestamptz, retention_hold_until timestamptz
);
ALTER TABLE public.nave_passenger_private_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nave_passenger_private_profiles FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.nave_passenger_private_profiles TO service_role;
CREATE INDEX nave_passenger_profile_expiry ON public.nave_passenger_private_profiles(expires_at);
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 VALUES('nave-passenger-private','nave-passenger-private',false,262144,ARRAY['application/octet-stream']);
-- Restrictive policy also protects this bucket if some unrelated policy is broad.
CREATE POLICY nave_passenger_private_only_backend ON storage.objects AS RESTRICTIVE FOR ALL TO anon,authenticated
 USING(bucket_id<>'nave-passenger-private') WITH CHECK(bucket_id<>'nave-passenger-private');
CREATE TABLE public.nave_passenger_profile_release(singleton boolean PRIMARY KEY CHECK(singleton),enabled boolean NOT NULL DEFAULT false);
ALTER TABLE public.nave_passenger_profile_release ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nave_passenger_profile_release FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO public.nave_passenger_profile_release VALUES(true,false);
create or replace function public.nave_request_web_ride(p_user uuid,p_quote uuid,p_method text)
returns table(st text,ride_id uuid) language plpgsql security definer set search_path='' as $$
declare q public.nave_passenger_web_quotes%rowtype; rid uuid; deadline timestamptz; count_offers integer; released boolean;
begin
 select enabled into released from public.nave_web_dispatch_release where singleton is true;
 if released is distinct from true then return query select 'not_released'::text,null::uuid; return; end if;
 if p_method is null or p_method not in ('PIX','CARD') then return query select 'invalid'::text,null::uuid; return; end if;
 perform 1 from public.nave_passenger_web_accounts where auth_user_id=p_user for update;
 if not found then return query select 'invalid'::text,null::uuid; return; end if;
 select * into q from public.nave_passenger_web_quotes where id=p_quote and auth_user_id=p_user for update;
 if not found then return query select 'invalid'::text,null::uuid; return; end if;
 if q.ride_id is not null then return query select 'already'::text,q.ride_id; return; end if;
 if exists(select 1 from public.nave_passenger_profile_release where singleton and enabled) then
   perform 1 from public.nave_passenger_private_profiles where auth_user_id=p_user and expires_at>clock_timestamp() and purge_started_at is null for update;
   if not found then return query select 'profile_required'::text,null::uuid; return; end if;
 end if;
 if q.expires_at<=clock_timestamp() then return query select 'expired'::text,null::uuid; return; end if;
 if exists(select 1 from public.nave_wa_ride_requests r where r.web_passenger_id=p_user and r.quote_is_test_only=false and r.status in ('dispatching','accepted','arriving','in_progress')) then return query select 'active'::text,null::uuid; return; end if;
 deadline:=least(q.expires_at,clock_timestamp()+interval '2 minutes');
 insert into public.nave_wa_ride_requests(web_passenger_id,pickup_google_place_id,destination_google_place_id,pickup_google_confirmed_id,destination_google_confirmed_id,pickup_confirmed_at,destination_confirmed_at,google_quote_until,fare_quote_cents,requested_payment_method,status,quote_is_test_only,commercial_offer_until)
 values(p_user,q.pickup_place_id,q.destination_place_id,q.pickup_place_id,q.destination_place_id,q.created_at,q.created_at,q.expires_at,q.fare_cents,p_method,'draft',true,deadline)
 returning id into rid;
 insert into public.nave_wa_driver_offers(ride_request_id,driver_id,status,expires_at)
 select distinct rid,d.user_id,'pending',deadline
 from public.nave_driver_presence a
 join public.driver_profiles d on d.user_id=a.driver_id
 join public.vehicles v on a.vehicle_id=v.id and v.driver_id=d.user_id
 where a.available_until>clock_timestamp() and d.status='approved' and d.ear_verified and d.background_check_verified and v.status='approved'
 and exists(select 1 from public.nave_web_driver_photo_consent c where c.driver_id=d.user_id)
 and exists(select 1 from public.driver_documents photo where photo.driver_id=d.user_id and photo.document_type='driver_photo' and photo.review_status='approved'
 and photo.id=(select latest.id from public.driver_documents latest where latest.driver_id=d.user_id and latest.document_type='driver_photo' order by latest.uploaded_at desc,latest.id desc limit 1))
 and not exists(select 1 from public.nave_wa_ride_requests busy where busy.accepted_driver_id=d.user_id and busy.quote_is_test_only=false and busy.status in ('accepted','arriving','in_progress'));
 get diagnostics count_offers=row_count;
 if count_offers=0 then
   delete from public.nave_wa_ride_requests where id=rid and status='draft' and quote_is_test_only=true;
   return query select 'no_driver'::text,null::uuid; return;
 end if;
 update public.nave_passenger_web_quotes set ride_id=rid where id=q.id and auth_user_id=p_user;
 update public.nave_wa_ride_requests set status='dispatching',quote_is_test_only=false,updated_at=clock_timestamp() where id=rid;
 update public.nave_passenger_private_profiles set expires_at=clock_timestamp()+interval '12 months',last_used_at=clock_timestamp() where auth_user_id=p_user and expires_at>clock_timestamp() and purge_started_at is null;
 return query select 'sent'::text,rid;
end $$;
revoke all on function public.nave_request_web_ride(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.nave_request_web_ride(uuid,uuid,text) to service_role;


CREATE FUNCTION public.nave_take_expired_passenger_profiles() RETURNS TABLE(owner_id uuid,object_path text)
 LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $function$
 BEGIN
 RETURN QUERY UPDATE public.nave_passenger_private_profiles p SET purge_started_at=coalesce(p.purge_started_at,clock_timestamp())
 WHERE p.auth_user_id IN (SELECT x.auth_user_id FROM public.nave_passenger_private_profiles x
 WHERE x.expires_at<=clock_timestamp() AND (x.retention_hold_until IS NULL OR x.retention_hold_until<=clock_timestamp())
 AND NOT EXISTS(SELECT 1 FROM public.nave_wa_ride_requests r WHERE r.web_passenger_id=x.auth_user_id AND r.status IN ('dispatching','accepted','arriving','in_progress'))
 ORDER BY x.expires_at LIMIT 20 FOR UPDATE SKIP LOCKED)
 RETURNING p.auth_user_id,p.selfie_path;
 END; $function$;
REVOKE ALL ON FUNCTION public.nave_take_expired_passenger_profiles() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nave_take_expired_passenger_profiles() TO service_role;
COMMIT;
