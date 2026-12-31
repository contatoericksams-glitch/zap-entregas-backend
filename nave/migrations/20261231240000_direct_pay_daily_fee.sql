-- Pagamento direto ao motorista e diária fixa. Não liga Mercado Pago.
begin;

alter table public.nave_wa_ride_requests drop constraint if exists nave_wa_ride_requests_requested_payment_method_check;
alter table public.nave_wa_ride_requests
  add constraint nave_wa_ride_requests_requested_payment_method_check
  check (requested_payment_method in ('PIX','CARD','PIX_DRIVER','CASH'));

alter table public.driver_profiles add column if not exists pix_key text;
alter table public.driver_profiles drop constraint if exists nave_driver_pix_key_len;
alter table public.driver_profiles
  add constraint nave_driver_pix_key_len check (pix_key is null or char_length(btrim(pix_key)) between 3 and 140);

create table if not exists public.nave_daily_fee_settings (
  singleton boolean primary key default true check (singleton),
  billing_enabled boolean not null default false,
  daily_fee_cents integer not null default 2000 check (daily_fee_cents between 0 and 100000),
  nave_pix_key text not null default '' check (char_length(nave_pix_key) <= 140),
  updated_at timestamptz not null default clock_timestamp(),
  updated_by uuid
);
insert into public.nave_daily_fee_settings(singleton) values (true) on conflict do nothing;

create table if not exists public.nave_daily_fee_payments (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles(user_id),
  day date not null,
  amount_cents integer not null check (amount_cents >= 0),
  status text not null default 'pending' check (status in ('pending','confirmed','rejected')),
  receipt_mime text not null check (receipt_mime in ('image/jpeg','image/png','application/pdf')),
  receipt_base64 text not null check (char_length(receipt_base64) between 32 and 180000),
  submitted_at timestamptz not null default clock_timestamp(),
  reviewed_at timestamptz,
  reviewed_by uuid,
  unique (driver_id, day)
);

create table if not exists public.nave_daily_fee_audit (
  id bigint generated always as identity primary key,
  payment_id uuid references public.nave_daily_fee_payments(id),
  driver_id uuid not null,
  actor_id uuid,
  action text not null check (action in ('submitted','confirmed','rejected','settings')),
  detail text not null,
  occurred_at timestamptz not null default clock_timestamp()
);

create table if not exists public.nave_direct_ride_payments (
  ride_id uuid primary key references public.nave_wa_ride_requests(id),
  method text not null check (method in ('PIX_DRIVER','CASH')),
  amount_cents bigint not null check (amount_cents > 0),
  confirmed_at timestamptz not null default clock_timestamp(),
  confirmed_by uuid not null
);

alter table public.nave_daily_fee_settings enable row level security;
alter table public.nave_daily_fee_payments enable row level security;
alter table public.nave_daily_fee_audit enable row level security;
alter table public.nave_direct_ride_payments enable row level security;
revoke all on public.nave_daily_fee_settings, public.nave_daily_fee_payments, public.nave_daily_fee_audit, public.nave_direct_ride_payments from public, anon, authenticated;
grant select, insert, update on public.nave_daily_fee_settings, public.nave_daily_fee_payments to service_role;
grant select, insert on public.nave_daily_fee_audit, public.nave_direct_ride_payments to service_role;
grant update(pix_key) on public.driver_profiles to service_role;

create or replace function public.nave_driver_daily_fee_ok(p_driver uuid, p_at timestamptz default clock_timestamp())
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_day date := public.nave_sp_day(p_at);
  v_billing boolean;
begin
  select billing_enabled into v_billing from public.nave_daily_fee_settings where singleton;
  if v_billing is distinct from true then
    return true;
  end if;
  perform public.nave_assign_zero_fee_day(v_day);
  if exists (select 1 from public.nave_zero_fee_assignments where day = v_day and driver_id = p_driver) then
    return true;
  end if;
  return exists (
    select 1 from public.nave_daily_fee_payments
    where driver_id = p_driver and day = v_day and status = 'confirmed'
  );
end;
$$;

create or replace function public.nave_direct_payment_confirmed(p_ride uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (select 1 from public.nave_direct_ride_payments where ride_id = p_ride);
$$;

create or replace function public.nave_driver_fee_status(p_driver uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_day date := public.nave_sp_day(v_now);
  v_enabled boolean;
  v_slots integer;
  v_hours numeric;
  v_online integer;
  v_billing boolean;
  v_fee_cents integer;
  v_pix text;
  v_assigned boolean;
  v_paid boolean;
  v_pending boolean;
begin
  perform public.nave_assign_zero_fee_day(v_day);
  select enabled, slot_count, hour_threshold into v_enabled, v_slots, v_hours
    from public.nave_zero_fee_settings where singleton;
  select billing_enabled, daily_fee_cents, nave_pix_key into v_billing, v_fee_cents, v_pix
    from public.nave_daily_fee_settings where singleton;
  v_online := public.nave_driver_online_seconds(p_driver, v_day, v_now);
  v_assigned := exists (select 1 from public.nave_zero_fee_assignments where day = v_day and driver_id = p_driver);
  v_paid := exists (select 1 from public.nave_daily_fee_payments where driver_id = p_driver and day = v_day and status = 'confirmed');
  v_pending := exists (select 1 from public.nave_daily_fee_payments where driver_id = p_driver and day = v_day and status = 'pending');
  return jsonb_build_object(
    'day', v_day,
    'programEnabled', coalesce(v_enabled, true),
    'feePercent', 0,
    'onlineSecondsToday', v_online,
    'hourThreshold', coalesce(v_hours, 6),
    'slotCount', coalesce(v_slots, 20),
    'assignedToday', v_assigned,
    'thresholdReachedToday', v_online >= (coalesce(v_hours, 6) * 3600),
    'billingEnabled', coalesce(v_billing, false),
    'dailyFeeCents', coalesce(v_fee_cents, 2000),
    'navePixKey', coalesce(v_pix, ''),
    'dailyPaidToday', v_paid,
    'dailyPendingToday', v_pending,
    'canReceiveToday', public.nave_driver_daily_fee_ok(p_driver, v_now),
    'pixKey', (select pix_key from public.driver_profiles where user_id = p_driver)
  );
end;
$$;

CREATE OR REPLACE FUNCTION public.nave_advance_commercial(p_ride uuid, p_driver uuid, p_next text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare r public.nave_wa_ride_requests%rowtype;
begin
  select * into r from public.nave_wa_ride_requests where id=p_ride and accepted_driver_id=p_driver
    and quote_is_test_only is false for update;
  if not found then return false; end if;
  perform 1 from public.driver_profiles where user_id=p_driver and public.nave_driver_release_ok(p_driver) for update;
  if not found then return false; end if;
  perform 1 from public.vehicles where id=r.accepted_vehicle_id and driver_id=p_driver and status='approved' for update;
  if not found then return false; end if;
  if r.status=p_next then return p_next in ('arriving','in_progress','completed'); end if;
  if not ((r.status='accepted' and p_next='arriving') or (r.status='arriving' and p_next='in_progress')
      or (r.status='in_progress' and p_next='completed')) then return false; end if;
  update public.nave_wa_ride_requests set status=p_next,updated_at=clock_timestamp() where id=p_ride;
  return true;
end; $function$;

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
 if p_method is null or p_method not in ('PIX_DRIVER','CASH') then return query select 'invalid'::text,null::uuid; return; end if;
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
 where a.available_until>clock_timestamp() and public.nave_driver_release_ok(d.user_id) and public.nave_driver_daily_fee_ok(d.user_id) and v.status='approved'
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
  select * into r from public.nave_wa_ride_requests where id = p_ride and passenger_contact_id = p_contact for update;
  if not found then return 'invalid'; end if;
  if r.quote_is_test_only is false then return 'already'; end if;
  pickup_ready := (r.pickup_lat is not null and r.pickup_lng is not null)
    or (r.pickup_google_confirmed_id is not null and r.pickup_google_place_id is not null and r.pickup_google_confirmed_id = r.pickup_google_place_id);
  destination_ready := (r.destination_lat is not null and r.destination_lng is not null)
    or (r.destination_google_confirmed_id is not null and r.destination_google_place_id is not null and r.destination_google_confirmed_id = r.destination_google_place_id);
  if r.status <> 'draft' or r.commercial_quote_until is null or r.commercial_quote_until <= clock_timestamp()
     or r.pickup_confirmed_at is null or r.destination_confirmed_at is null or r.fare_quote_cents is null
     or r.route_distance_m is null or r.route_duration_s is null
     or nullif(btrim(r.pickup_label), '') is null or nullif(btrim(r.destination_label), '') is null
     or not pickup_ready or not destination_ready then
    return 'invalid';
  end if;
  if exists (
    select 1 from public.nave_wa_ride_requests
     where passenger_contact_id = p_contact and quote_is_test_only is false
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
     and public.nave_driver_daily_fee_ok(d.user_id)
     and v.status = 'approved'
     and not exists (
       select 1 from public.nave_wa_ride_requests busy
        where busy.accepted_driver_id = d.user_id and busy.quote_is_test_only is false
          and busy.status in ('accepted', 'arriving', 'in_progress')
     )
  on conflict (ride_request_id, driver_id) do nothing;
  get diagnostics offered = row_count;
  if offered = 0 then return 'no_driver'; end if;
  update public.nave_wa_ride_requests
     set quote_is_test_only = false, status = 'dispatching', commercial_offer_until = deadline, updated_at = clock_timestamp()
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
    and public.nave_driver_release_ok(p_driver_id) and public.nave_driver_daily_fee_ok(p_driver_id) for update;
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
  update public.nave_wa_ride_requests set status = 'accepted', accepted_driver_id = p_driver_id,
    accepted_vehicle_id = p_vehicle_id, accepted_at = v_now, updated_at = v_now,
    platform_fee_percent = 0, platform_fee_cents = 0, zero_fee_day = public.nave_sp_day(v_now)
    where id = v_ride_id;
  update public.nave_wa_driver_offers
    set status = case when id = p_offer_id then 'accepted' else 'cancelled' end, responded_at = v_now
    where ride_request_id = v_ride_id and status = 'pending';
  return v_ride_id;
end;
$function$;

create or replace function public.nave_confirm_direct_payment(p_ride uuid, p_driver uuid)
returns text language plpgsql security invoker set search_path = '' as $$
declare r public.nave_wa_ride_requests%rowtype;
begin
  select * into r from public.nave_wa_ride_requests where id = p_ride and accepted_driver_id = p_driver and quote_is_test_only is false for update;
  if not found or r.status <> 'completed' or r.fare_quote_cents is null or r.requested_payment_method not in ('PIX_DRIVER','CASH') then
    return 'invalid';
  end if;
  insert into public.nave_direct_ride_payments(ride_id, method, amount_cents, confirmed_by)
    values (r.id, r.requested_payment_method, r.fare_quote_cents, p_driver)
    on conflict (ride_id) do nothing;
  if r.web_passenger_id is null then
    perform public.nave_generate_ride_receipt(r.id);
  else
    perform public.nave_generate_web_ride_receipt(r.id);
  end if;
  return 'confirmed';
end;
$$;

create or replace function public.nave_generate_web_ride_receipt(p_ride uuid)
returns text language plpgsql security definer set search_path='' as $$
declare r public.nave_wa_ride_requests%rowtype; s public.nave_trip_summary%rowtype; pay public.nave_direct_ride_payments%rowtype; q public.nave_passenger_web_quotes%rowtype; i public.nave_web_driver_identification%rowtype;
begin
 select * into r from public.nave_wa_ride_requests where id=p_ride and web_passenger_id is not null and quote_is_test_only=false for update;
 if not found then return 'invalid_ride'; end if;
 if exists(select 1 from public.nave_web_ride_receipts where ride_id=r.id) then return 'issued'; end if;
 if r.status<>'completed' then return 'pending_completion'; end if;
 select * into pay from public.nave_direct_ride_payments where ride_id=r.id;
 if not found then return 'pending_payment'; end if;
 if pay.amount_cents is distinct from r.fare_quote_cents then return 'payment_mismatch'; end if;
 select * into q from public.nave_passenger_web_quotes where ride_id=r.id and auth_user_id=r.web_passenger_id;
 if not found or q.fare_cents is distinct from r.fare_quote_cents or q.pickup_place_id is distinct from r.pickup_google_confirmed_id or q.destination_place_id is distinct from r.destination_google_confirmed_id then return 'pending_details'; end if;
 select * into s from public.nave_trip_summary where ride_id=r.id;
 if not found or s.started_at is null or s.ended_at is null or s.gps_incomplete is distinct from false or s.observed_m is null or s.observed_m<0 or s.samples<2 or s.ended_at<=s.started_at then return 'pending_gps'; end if;
 select * into i from public.nave_web_driver_identification where ride_id=r.id and auth_user_id=r.web_passenger_id and acknowledged_at is not null;
 if not found or i.driver_name is null or i.vehicle_plate is null or i.vehicle_make is null or i.vehicle_model is null then return 'pending_driver'; end if;
 insert into public.nave_web_ride_receipts(ride_id,auth_user_id,payload)
 values(r.id,r.web_passenger_id,jsonb_build_object('service','NAVE Mobilidade','category','Primeira Classe',
 'pickup_place_id',q.pickup_place_id,'destination_place_id',q.destination_place_id,
 'driver',i.driver_name,'vehicle',concat_ws(' ',i.vehicle_make,i.vehicle_model),'plate',i.vehicle_plate,
 'started_at',s.started_at,'ended_at',s.ended_at,'observed_distance_m',s.observed_m,
 'duration_seconds',round(extract(epoch from s.ended_at-s.started_at)),
 'total_cents',pay.amount_cents,'payment_method',pay.method,'paid_at',pay.confirmed_at,
 'payment_status','confirmed','payment_note','pago direto ao motorista'))
 on conflict(ride_id) do nothing;
 return 'issued';
end $$;

create or replace function public.nave_generate_ride_receipt(p_ride uuid)
returns text language plpgsql security invoker set search_path='' as $$
declare
  r public.nave_wa_ride_requests%rowtype;
  s public.nave_trip_summary%rowtype;
  pay public.nave_direct_ride_payments%rowtype;
  v public.vehicles%rowtype;
  driver_name text; points jsonb; base_cents integer:=350;
  quote_numerator bigint; distance_numerator bigint; duration_numerator bigint;
  rid uuid; issued timestamptz; doc jsonb; body text;
begin
  select * into r from public.nave_wa_ride_requests where id=p_ride and quote_is_test_only is false for update;
  if not found then return 'invalid_ride'; end if;
  if exists(select 1 from public.nave_ride_receipts where ride_id=p_ride) then return 'issued'; end if;
  if r.status <> 'completed' then return 'pending_completion'; end if;
  select * into pay from public.nave_direct_ride_payments where ride_id=p_ride;
  if not found then return 'pending_payment'; end if;
  if pay.amount_cents is distinct from r.fare_quote_cents then return 'payment_mismatch'; end if;
  select * into s from public.nave_trip_summary where ride_id=p_ride;
  if not found or s.ended_at is null or s.gps_incomplete is distinct from false or s.observed_m is null or s.samples<2 then
    return 'pending_gps';
  end if;
  if r.pickup_label is null or r.destination_label is null or r.route_distance_m is null or r.route_duration_s is null then
    return 'pending_details';
  end if;
  select * into v from public.vehicles where id=r.accepted_vehicle_id and driver_id=r.accepted_driver_id;
  if not found or nullif(btrim(v.plate),'') is null or nullif(btrim(v.make),'') is null or nullif(btrim(v.model),'') is null then return 'pending_vehicle'; end if;
  select nullif(btrim(display_name),'') into driver_name from public.user_profiles where user_id=r.accepted_driver_id;
  if driver_name is null then return 'pending_driver'; end if;
  distance_numerator:=165::bigint*r.route_distance_m*3;
  duration_numerator:=20::bigint*r.route_duration_s*50;
  quote_numerator:=base_cents*3000+distance_numerator+duration_numerator;
  if (quote_numerator+1500)/3000 <> r.fare_quote_cents then return 'pending_tariff_review'; end if;
  select jsonb_agg(jsonb_build_object('at',sampled_at,'lat',lat,'lng',lng,'accuracy_m',accuracy_m) order by sampled_at)
    into points from public.nave_trip_gps where ride_id=p_ride;
  if points is null or jsonb_array_length(points)<>s.samples then return 'pending_gps'; end if;
  rid:=gen_random_uuid(); issued:=clock_timestamp();
  doc:=jsonb_build_object(
    'receipt_id',rid,'ride_id',p_ride,'issued_at',issued,'service','NAVE Mobilidade','category','Primeira Classe',
    'pickup',r.pickup_label,'destination',r.destination_label,'driver',driver_name,
    'vehicle',concat_ws(' ',v.make,v.model),'plate',v.plate,
    'started_at',s.started_at,'ended_at',s.ended_at,'observed_distance_m',s.observed_m,
    'duration_seconds',round(extract(epoch from s.ended_at-s.started_at)),
    'gps_points',points,
    'fare',jsonb_build_object('base_cents',base_cents,'per_km_cents',165,'per_minute_cents',20,
       'quoted_distance_m',r.route_distance_m,'quoted_duration_s',r.route_duration_s,
       'distance_component_cents',round(distance_numerator::numeric/3000,4),
       'time_component_cents',round(duration_numerator::numeric/3000,4),
       'total_cents',r.fare_quote_cents,'rounding','total rounded once'),
    'payment',jsonb_build_object('method',pay.method,'status','confirmed','amount_cents',pay.amount_cents,'paid_at',pay.confirmed_at,'note','pago direto ao motorista')
  );
  body:=concat_ws(E'\n','NAVE MOBILIDADE | RECIBO DE CORRIDA','Primeira Classe',
    'Recibo: '||rid,'Embarque: '||r.pickup_label,'Destino: '||r.destination_label,
    'Motorista: '||driver_name,'Veículo: '||concat_ws(' ',v.make,v.model)||' · '||v.plate,
    'Pagamento: pago direto ao motorista');
  insert into public.nave_ride_receipts(ride_id,receipt_id,issued_at,payload,receipt_text)
    values(p_ride,rid,issued,doc,body);
  return 'issued';
end;
$$;

CREATE OR REPLACE FUNCTION public.nave_take_commercial_notices()
 RETURNS TABLE(notice_id uuid, ride_id uuid, kind text, lease timestamp with time zone)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  with expired as (
    select id from public.nave_wa_ride_requests where status='dispatching' and quote_is_test_only is false
      and commercial_offer_until<=clock_timestamp() limit 50 for update skip locked
  ), closed as (
    update public.nave_wa_ride_requests r set status='expired',updated_at=clock_timestamp()
      from expired e where r.id=e.id returning r.id
  )
  update public.nave_wa_driver_offers o set status='expired',responded_at=clock_timestamp()
    from closed c where o.ride_request_id=c.id and o.status='pending';
  return query with due as (
    select n.id from public.nave_commercial_notices n
      where n.delivered_at is null and (n.leased_until is null or n.leased_until<clock_timestamp())
      and n.created_at>clock_timestamp()-interval '15 minutes' and n.attempts<4
      and (n.kind not in ('arriving','payment_confirmed') or not exists (select 1 from public.nave_commercial_notices earlier
          where earlier.ride_id=n.ride_id and earlier.kind='accepted' and earlier.delivered_at is null))
      order by n.created_at limit 4 for update skip locked
  )
  update public.nave_commercial_notices n set leased_until=clock_timestamp()+interval '90 seconds',attempts=n.attempts+1
    from due where n.id=due.id returning n.id,n.ride_id,n.kind,n.leased_until;
end; $function$;

revoke all on function public.nave_driver_daily_fee_ok(uuid, timestamptz), public.nave_direct_payment_confirmed(uuid),
  public.nave_confirm_direct_payment(uuid, uuid), public.nave_advance_commercial(uuid, uuid, text),
  public.nave_request_web_ride(uuid, uuid, text), public.nave_dispatch_commercial(uuid, uuid),
  public.nave_accept_commercial_offer(uuid, uuid, uuid), public.nave_generate_web_ride_receipt(uuid),
  public.nave_generate_ride_receipt(uuid), public.nave_driver_fee_status(uuid),
  public.nave_take_commercial_notices()
  from public, anon, authenticated;
grant execute on function public.nave_driver_daily_fee_ok(uuid, timestamptz), public.nave_direct_payment_confirmed(uuid),
  public.nave_confirm_direct_payment(uuid, uuid), public.nave_advance_commercial(uuid, uuid, text),
  public.nave_request_web_ride(uuid, uuid, text), public.nave_dispatch_commercial(uuid, uuid),
  public.nave_accept_commercial_offer(uuid, uuid, uuid), public.nave_generate_web_ride_receipt(uuid),
  public.nave_generate_ride_receipt(uuid), public.nave_driver_fee_status(uuid),
  public.nave_take_commercial_notices()
  to service_role;

commit;
