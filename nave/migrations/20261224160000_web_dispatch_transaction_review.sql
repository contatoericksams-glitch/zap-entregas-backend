-- REVIEW ONLY. This migration deliberately keeps release false. Do not enable
-- until web-native identification, checkout, receipts & driver application are validated.
alter table public.nave_wa_ride_requests add column if not exists web_passenger_id uuid references public.nave_passenger_web_accounts(auth_user_id);
alter table public.nave_wa_ride_requests alter column passenger_contact_id drop not null;
alter table public.nave_wa_ride_requests add constraint nave_ride_exactly_one_passenger_source check (
 (passenger_contact_id is not null and web_passenger_id is null) or
 (passenger_contact_id is null and web_passenger_id is not null)
) not valid;
create index if not exists nave_web_ride_owner on public.nave_wa_ride_requests(web_passenger_id,status) where web_passenger_id is not null;
create table if not exists public.nave_web_dispatch_release (
 singleton boolean primary key default true check(singleton), enabled boolean not null default false
);
alter table public.nave_web_dispatch_release enable row level security;
revoke all on public.nave_web_dispatch_release from public,anon,authenticated,service_role;
insert into public.nave_web_dispatch_release(singleton,enabled) values(true,false) on conflict do nothing;
-- Both owner and quote row are locked before inventory, preventing duplicate offers
-- and competing web requests by the same passenger. Existing driver acceptance still
-- locks approved driver + vehicle, preventing concurrent accepted rides.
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
 if q.expires_at<=clock_timestamp() then return query select 'expired'::text,null::uuid; return; end if;
 if exists(select 1 from public.nave_wa_ride_requests r where r.web_passenger_id=p_user and r.quote_is_test_only=false and r.status in ('dispatching','accepted','arriving','in_progress')) then return query select 'active'::text,null::uuid; return; end if;
 deadline:=clock_timestamp()+interval '2 minutes';
 insert into public.nave_wa_ride_requests(web_passenger_id,pickup_google_place_id,destination_google_place_id,pickup_google_confirmed_id,destination_google_confirmed_id,pickup_confirmed_at,destination_confirmed_at,google_quote_until,fare_quote_cents,requested_payment_method,status,quote_is_test_only,commercial_offer_until)
 values(p_user,q.pickup_place_id,q.destination_place_id,q.pickup_place_id,q.destination_place_id,q.created_at,q.created_at,q.expires_at,q.fare_cents,p_method,'draft',true,deadline)
 returning id into rid;
 insert into public.nave_wa_driver_offers(ride_request_id,driver_id,status,expires_at)
 select distinct rid,d.user_id,'pending',deadline
 from public.nave_driver_presence a
 join public.driver_profiles d on d.user_id=a.driver_id
 join public.vehicles v on a.vehicle_id=v.id and v.driver_id=d.user_id
 where a.available_until>clock_timestamp() and d.status='approved' and d.ear_verified and d.background_check_verified and v.status='approved'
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
 return query select 'sent'::text,rid;
end $$;
revoke all on function public.nave_request_web_ride(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.nave_request_web_ride(uuid,uuid,text) to service_role;
-- Do not generate WhatsApp notifications for web-only identity. Web card,
-- payment-status notices and receipts require an authenticated web outbox.
create or replace function public.nave_queue_commercial_notice()
returns trigger language plpgsql set search_path='' as $$
begin
 if new.web_passenger_id is null and new.quote_is_test_only is false and new.status is distinct from old.status
 and new.status in ('accepted','arriving','expired','completed') then
   insert into public.nave_commercial_notices(ride_id,kind) values(new.id,new.status) on conflict do nothing;
 end if;
 return new;
end $$;

-- Preserve legacy acceptance checks, add explicit proof for web only.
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
    and status = 'approved' and ear_verified and background_check_verified for update;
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
      and q.auth_user_id=v_ride.web_passenger_id and q.fare_cents=v_ride.fare_quote_cents
      and q.pickup_place_id=v_ride.pickup_google_confirmed_id and q.destination_place_id=v_ride.destination_google_confirmed_id)
    or not exists(select 1 from public.driver_documents photo where photo.driver_id=p_driver_id and photo.document_type='driver_photo' and photo.review_status='approved'
      and photo.id=(select latest.id from public.driver_documents latest where latest.driver_id=p_driver_id and latest.document_type='driver_photo' order by latest.uploaded_at desc,latest.id desc limit 1)) then return null; end if;

  if exists (select 1 from public.nave_wa_ride_requests
      where accepted_driver_id = p_driver_id and quote_is_test_only is false
      and status in ('accepted','arriving','in_progress')) then return null; end if;

  update public.nave_wa_ride_requests set status = 'accepted', accepted_driver_id = p_driver_id,
    accepted_vehicle_id = p_vehicle_id, accepted_at = v_now, updated_at = v_now where id = v_ride_id;
  update public.nave_wa_driver_offers
    set status = case when id = p_offer_id then 'accepted' else 'cancelled' end,
        responded_at = v_now
    where ride_request_id = v_ride_id and status = 'pending';
  return v_ride_id;
end;
$function$

