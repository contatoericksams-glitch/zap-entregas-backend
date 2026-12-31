-- Exceção documental temporária, somente para administrador master.
-- Não aprova documentos. Libera despacho enquanto a exceção estiver vigente.
BEGIN;

ALTER TABLE public.app_administrators
  ADD COLUMN IF NOT EXISTS is_master boolean NOT NULL DEFAULT false;

-- Há um único administrador na base atual; ele fica como master.
UPDATE public.app_administrators SET is_master = true
WHERE is_master = false
  AND (SELECT count(*) FROM public.app_administrators) = 1;

CREATE TABLE IF NOT EXISTS public.nave_driver_document_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id uuid NOT NULL REFERENCES public.driver_profiles(user_id),
  vehicle_id uuid NOT NULL REFERENCES public.vehicles(id),
  granted_by uuid NOT NULL REFERENCES public.app_administrators(user_id),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 8 AND 280),
  missing_documents text[] NOT NULL,
  vehicle_was_pending boolean NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (expires_at > created_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS nave_driver_document_exceptions_active
  ON public.nave_driver_document_exceptions(driver_id)
  WHERE revoked_at IS NULL;
ALTER TABLE public.nave_driver_document_exceptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nave_driver_document_exceptions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.nave_driver_document_exceptions TO service_role;

CREATE TABLE IF NOT EXISTS public.nave_driver_exception_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  exception_id uuid NOT NULL REFERENCES public.nave_driver_document_exceptions(id),
  actor_id uuid NOT NULL,
  driver_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('granted','revoked')),
  reason text NOT NULL,
  missing_documents text[] NOT NULL,
  expires_at timestamptz NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.nave_driver_exception_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nave_driver_exception_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.nave_driver_exception_audit TO service_role;

CREATE OR REPLACE FUNCTION public.nave_driver_exception_active(p_driver uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.nave_driver_document_exceptions e
    JOIN public.vehicles v ON v.id = e.vehicle_id AND v.driver_id = e.driver_id AND v.status = 'approved'
    JOIN public.driver_profiles d ON d.user_id = e.driver_id AND d.status <> 'suspended'
    WHERE e.driver_id = p_driver
      AND e.revoked_at IS NULL
      AND e.expires_at > clock_timestamp()
  );
$$;

CREATE OR REPLACE FUNCTION public.nave_driver_release_ok(p_driver uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.driver_profiles d
    WHERE d.user_id = p_driver
      AND d.status <> 'suspended'
      AND (
        (d.status = 'approved' AND d.ear_verified AND d.background_check_verified)
        OR public.nave_driver_exception_active(p_driver)
      )
  );
$$;

REVOKE ALL ON FUNCTION public.nave_driver_exception_active(uuid), public.nave_driver_release_ok(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.nave_driver_exception_active(uuid), public.nave_driver_release_ok(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.nave_dispatch_commercial(p_contact uuid, p_ride uuid)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  r public.nave_wa_ride_requests%rowtype;
  deadline timestamptz;
  offered integer;
  pickup_ready boolean;
  destination_ready boolean;
begin
  perform 1 from public.nave_wa_contacts where id = p_contact for update;
  if not found then return 'invalid'; end if;

  select * into r
    from public.nave_wa_ride_requests
   where id = p_ride and passenger_contact_id = p_contact
   for update;
  if not found then return 'invalid'; end if;
  if r.quote_is_test_only is false then return 'already'; end if;

  pickup_ready := (r.pickup_lat is not null and r.pickup_lng is not null)
    or (r.pickup_google_confirmed_id is not null
        and r.pickup_google_place_id is not null
        and r.pickup_google_confirmed_id = r.pickup_google_place_id);
  destination_ready := (r.destination_lat is not null and r.destination_lng is not null)
    or (r.destination_google_confirmed_id is not null
        and r.destination_google_place_id is not null
        and r.destination_google_confirmed_id = r.destination_google_place_id);

  if r.status <> 'draft'
     or r.commercial_quote_until is null
     or r.commercial_quote_until <= clock_timestamp()
     or r.pickup_confirmed_at is null
     or r.destination_confirmed_at is null
     or r.fare_quote_cents is null
     or r.route_distance_m is null
     or r.route_duration_s is null
     or nullif(btrim(r.pickup_label), '') is null
     or nullif(btrim(r.destination_label), '') is null
     or not pickup_ready
     or not destination_ready then
    return 'invalid';
  end if;

  if exists (
    select 1 from public.nave_wa_ride_requests
     where passenger_contact_id = p_contact
       and quote_is_test_only is false
       and status in ('dispatching', 'accepted', 'arriving', 'in_progress')
  ) then
    return 'active';
  end if;

  deadline := clock_timestamp() + interval '2 minutes';
  insert into public.nave_wa_driver_offers (ride_request_id, driver_id, status, expires_at)
  select p_ride, d.user_id, 'pending', deadline
    from public.nave_driver_presence a
    join public.driver_profiles d on d.user_id = a.driver_id
    join public.vehicles v on a.vehicle_id = v.id and v.driver_id = d.user_id
   where a.available_until > clock_timestamp()
     and public.nave_driver_release_ok(d.user_id)
     and v.status = 'approved'
     and not exists (
       select 1 from public.nave_wa_ride_requests busy
        where busy.accepted_driver_id = d.user_id
          and busy.quote_is_test_only is false
          and busy.status in ('accepted', 'arriving', 'in_progress')
     )
  on conflict (ride_request_id, driver_id) do nothing;

  get diagnostics offered = row_count;
  if offered = 0 then return 'no_driver'; end if;

  update public.nave_wa_ride_requests
     set quote_is_test_only = false,
         status = 'dispatching',
         commercial_offer_until = deadline,
         updated_at = clock_timestamp()
   where id = p_ride;
  return 'sent';
end;
$function$;

CREATE OR REPLACE FUNCTION public.nave_accept_commercial_offer(p_offer_id uuid, p_driver_id uuid, p_vehicle_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_ride_id uuid;
  v_ride public.nave_wa_ride_requests%rowtype;
  v_offer public.nave_wa_driver_offers%rowtype;
  v_now timestamptz;
  v_fee smallint;
begin
  select ride_request_id into v_ride_id from public.nave_wa_driver_offers
    where id = p_offer_id and driver_id = p_driver_id;
  if not found then return null; end if;

  select * into v_ride from public.nave_wa_ride_requests
    where id = v_ride_id and quote_is_test_only is false for update;
  if not found then return null; end if;
  if v_ride.status <> 'dispatching' and not
      (v_ride.status = 'accepted' and v_ride.accepted_driver_id = p_driver_id
        and v_ride.accepted_vehicle_id = p_vehicle_id) then
    return null;
  end if;

  perform 1 from public.driver_profiles where user_id = p_driver_id
    and public.nave_driver_release_ok(p_driver_id) for update;
  if not found then return null; end if;
  perform 1 from public.vehicles where id = p_vehicle_id
    and driver_id = p_driver_id and status = 'approved' for update;
  if not found then return null; end if;

  select * into v_offer from public.nave_wa_driver_offers
    where id = p_offer_id and driver_id = p_driver_id and ride_request_id = v_ride_id for update;
  if not found then return null; end if;
  if v_ride.status = 'accepted' and v_offer.status = 'accepted' then return v_ride_id; end if;
  v_now := clock_timestamp();
  if v_ride.status <> 'dispatching' or v_offer.status <> 'pending'
    or v_offer.expires_at is null or v_offer.expires_at <= v_now
    or v_ride.accepted_driver_id is not null or v_ride.accepted_vehicle_id is not null
    or v_ride.pickup_confirmed_at is null or v_ride.destination_confirmed_at is null
    or v_ride.fare_quote_cents is null then return null; end if;
  if v_ride.web_passenger_id is null then
    if v_ride.route_distance_m is null or v_ride.route_duration_s is null then return null; end if;
  elsif not exists(select 1 from public.nave_web_dispatch_release where singleton is true and enabled is true)
    or not exists(select 1 from public.nave_passenger_web_quotes q where q.ride_id=v_ride.id
      and q.auth_user_id=v_ride.web_passenger_id and q.fare_cents=v_ride.fare_quote_cents and q.expires_at>clock_timestamp()
      and q.pickup_place_id=v_ride.pickup_google_confirmed_id and q.destination_place_id=v_ride.destination_google_confirmed_id)
    or not exists(select 1 from public.nave_driver_presence a where a.driver_id=p_driver_id and a.vehicle_id=p_vehicle_id and a.available_until>clock_timestamp())
    or (
      not public.nave_driver_exception_active(p_driver_id)
      and (
        not exists(select 1 from public.nave_web_driver_photo_consent where driver_id=p_driver_id)
        or not exists(select 1 from public.driver_documents photo where photo.driver_id=p_driver_id and photo.document_type='driver_photo' and photo.review_status='approved'
          and photo.id=(select latest.id from public.driver_documents latest where latest.driver_id=p_driver_id and latest.document_type='driver_photo' order by latest.uploaded_at desc,latest.id desc limit 1))
      )
    ) then return null; end if;

  if exists (select 1 from public.nave_wa_ride_requests
      where accepted_driver_id = p_driver_id and quote_is_test_only is false
      and status in ('accepted','arriving','in_progress')) then return null; end if;

  v_fee := public.nave_driver_fee_percent(p_driver_id, v_now);
  update public.nave_wa_ride_requests set status = 'accepted', accepted_driver_id = p_driver_id,
    accepted_vehicle_id = p_vehicle_id, accepted_at = v_now, updated_at = v_now,
    platform_fee_percent = v_fee,
    platform_fee_cents = round(v_ride.fare_quote_cents * v_fee / 100.0),
    zero_fee_day = public.nave_sp_day(v_now)
    where id = v_ride_id;
  update public.nave_wa_driver_offers
    set status = case when id = p_offer_id then 'accepted' else 'cancelled' end,
        responded_at = v_now
    where ride_request_id = v_ride_id and status = 'pending';
  return v_ride_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.nave_request_web_ride(p_user uuid, p_quote uuid, p_method text)
 RETURNS TABLE(st text, ride_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
 where a.available_until>clock_timestamp() and public.nave_driver_release_ok(d.user_id) and v.status='approved'
 and (
   public.nave_driver_exception_active(d.user_id)
   or (
     exists(select 1 from public.nave_web_driver_photo_consent c where c.driver_id=d.user_id)
     and exists(select 1 from public.driver_documents photo where photo.driver_id=d.user_id and photo.document_type='driver_photo' and photo.review_status='approved'
     and photo.id=(select latest.id from public.driver_documents latest where latest.driver_id=d.user_id and latest.document_type='driver_photo' order by latest.uploaded_at desc,latest.id desc limit 1))
   )
 )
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
end $function$;

REVOKE ALL ON FUNCTION public.nave_dispatch_commercial(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.nave_dispatch_commercial(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.nave_request_web_ride(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.nave_request_web_ride(uuid, uuid, text) TO service_role;

COMMIT;
