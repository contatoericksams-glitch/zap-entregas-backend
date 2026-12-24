-- REVIEW ONLY. Does not alter release=false. Apply only after full independent review.
create table if not exists public.nave_web_driver_photo_consent (
 driver_id uuid primary key references public.driver_profiles(user_id),
 consented_at timestamptz not null default clock_timestamp()
);
create table if not exists public.nave_web_driver_identification (
 ride_id uuid primary key references public.nave_wa_ride_requests(id) on delete cascade,
 auth_user_id uuid not null references public.nave_passenger_web_accounts(auth_user_id),
 photo_id uuid not null references public.driver_documents(id),
 proof_hash text not null check(proof_hash ~ '^[a-f0-9]{64}$'),
 presented_at timestamptz not null default clock_timestamp(),
 acknowledged_at timestamptz
);
alter table public.nave_web_driver_photo_consent enable row level security;
alter table public.nave_web_driver_identification enable row level security;
revoke all on public.nave_web_driver_photo_consent,public.nave_web_driver_identification from public,anon,authenticated;
grant select,insert,delete on public.nave_web_driver_photo_consent to service_role;
grant select on public.nave_web_driver_identification to service_role;
-- Revocation deletes consent; old identification proof no longer qualifies.
create or replace function public.nave_web_current_identification(p_ride uuid,p_user uuid,p_photo uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.nave_wa_ride_requests r
 join public.nave_passenger_web_quotes q on q.ride_id=r.id and q.auth_user_id=r.web_passenger_id and q.fare_cents=r.fare_quote_cents
 join public.driver_profiles p on p.user_id=r.accepted_driver_id
 join public.vehicles v on v.id=r.accepted_vehicle_id and v.driver_id=p.user_id
 join public.nave_web_driver_photo_consent c on c.driver_id=p.user_id
 join public.driver_documents d on d.id=p_photo and d.driver_id=p.user_id
 where r.id=p_ride and r.web_passenger_id=p_user and r.quote_is_test_only=false and r.status='accepted'
 and p.status='approved' and p.ear_verified and p.background_check_verified and v.status='approved'
 and d.document_type='driver_photo' and d.review_status='approved'
 and d.id=(select latest.id from public.driver_documents latest where latest.driver_id=p.user_id
 and latest.document_type='driver_photo' order by latest.uploaded_at desc,latest.id desc limit 1)
 and exists(select 1 from public.nave_web_dispatch_release where singleton is true and enabled is true));
$$;
create or replace function public.nave_web_present_identification(p_ride uuid,p_user uuid,p_photo uuid,p_hash text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.nave_wa_ride_requests where id=p_ride and web_passenger_id=p_user for update;
 if not found or p_hash is null or p_hash !~ '^[a-f0-9]{64}$' or not public.nave_web_current_identification(p_ride,p_user,p_photo) then return false; end if;
 insert into public.nave_web_driver_identification(ride_id,auth_user_id,photo_id,proof_hash)
 values(p_ride,p_user,p_photo,p_hash) on conflict(ride_id) do update
 set photo_id=excluded.photo_id,proof_hash=excluded.proof_hash,presented_at=clock_timestamp(),acknowledged_at=null;
 return true;
end $$;
create or replace function public.nave_web_ack_identification(p_ride uuid,p_user uuid,p_hash text)
returns boolean language plpgsql security definer set search_path='' as $$
declare i public.nave_web_driver_identification%rowtype;
begin
 perform 1 from public.nave_wa_ride_requests where id=p_ride and web_passenger_id=p_user for update;
 if not found then return false; end if;
 select * into i from public.nave_web_driver_identification where ride_id=p_ride and auth_user_id=p_user for update;
 if not found or p_hash is null or i.proof_hash<>p_hash or i.presented_at<clock_timestamp()-interval '10 minutes'
 or not public.nave_web_current_identification(p_ride,p_user,i.photo_id) then return false; end if;
 update public.nave_web_driver_identification set acknowledged_at=coalesce(acknowledged_at,clock_timestamp()) where ride_id=p_ride;
 return true;
end $$;
create or replace function public.nave_identification_accepted(p_ride uuid)
returns boolean language sql stable set search_path='' as $$
 select public.nave_identification_ready(p_ride,false) or exists(
 select 1 from public.nave_web_driver_identification i join public.nave_web_driver_photo_consent c
 on c.driver_id=(select accepted_driver_id from public.nave_wa_ride_requests where id=i.ride_id)
 where i.ride_id=p_ride and i.acknowledged_at is not null and i.acknowledged_at>=c.consented_at
 and public.nave_web_current_identification(i.ride_id,i.auth_user_id,i.photo_id));
$$;
create or replace function public.nave_web_mp_prepare(p_user uuid,p_ride uuid,p_allow_card boolean)
returns setof public.nave_mp_orders language plpgsql security definer set search_path='' as $$
declare r public.nave_wa_ride_requests%rowtype;
begin
 select * into r from public.nave_wa_ride_requests where id=p_ride and web_passenger_id=p_user for update;
 if not found or r.status<>'accepted' or r.quote_is_test_only is not false or r.fare_quote_cents is null or r.requested_payment_method not in ('PIX','CARD')
 or (r.requested_payment_method='CARD' and p_allow_card is distinct from true) or not public.nave_identification_accepted(r.id)
 or public.nave_prepaid_confirmed(r.id) or exists(select 1 from public.nave_wa_payment_reconciliations where ride_id=r.id)
 or (r.accepted_at<clock_timestamp()-interval '10 minutes' and not exists(select 1 from public.nave_mp_orders where ride_id=r.id and email_hash is not null)) then return; end if;
 insert into public.nave_mp_orders(ride_id,external_reference,amount_cents,allow_card,payment_choice)
 values(r.id,'nave-ride-'||r.id,r.fare_quote_cents,p_allow_card,r.requested_payment_method) on conflict(ride_id) do nothing;
 return query select x.* from public.nave_mp_orders x where x.ride_id=r.id and x.status='pending';
end $$;
revoke all on function public.nave_web_current_identification(uuid,uuid,uuid), public.nave_web_present_identification(uuid,uuid,uuid,text), public.nave_web_ack_identification(uuid,uuid,text), public.nave_web_mp_prepare(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.nave_web_current_identification(uuid,uuid,uuid),public.nave_web_present_identification(uuid,uuid,uuid,text),public.nave_web_ack_identification(uuid,uuid,text),public.nave_web_mp_prepare(uuid,uuid,boolean) to service_role;

-- Preserve signed-provider reconciliation; web status is polled by authenticated owner.
CREATE OR REPLACE FUNCTION public.nave_mp_record_payment(p_order text, p_reference text, p_amount bigint, p_method text)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare x public.nave_mp_orders%rowtype; r public.nave_wa_ride_requests%rowtype; existing public.nave_wa_payment_reconciliations%rowtype; receipt text;
begin
  select * into x from public.nave_mp_orders where mp_order_id=p_order;
  if not found then return 'not_found'; end if;
  select * into r from public.nave_wa_ride_requests where id=x.ride_id for update;
  select * into x from public.nave_mp_orders where mp_order_id=p_order for update;
  if r.quote_is_test_only is not false or r.status not in ('accepted','arriving','in_progress','completed')
    or p_amount is distinct from x.amount_cents or p_amount is distinct from r.fare_quote_cents
    or p_reference is null or length(p_reference) not between 8 and 100
    or p_method not in ('PIX','CARD') or p_method is distinct from x.payment_choice or p_method is distinct from r.requested_payment_method or (p_method='CARD' and not x.allow_card) then
    update public.nave_mp_orders set status='review' where ride_id=x.ride_id;return 'review';
  end if;
  if x.status in ('review','refunded','charged_back','canceled','expired','failed') then return 'review'; end if;
  select * into existing from public.nave_wa_payment_reconciliations where ride_id=r.id;
  if found then
    if existing.pix_reference<>p_reference or existing.amount_cents<>p_amount or existing.payment_method<>p_method or existing.provider<>'mercado_pago' then
      update public.nave_mp_orders set status='review' where ride_id=x.ride_id; return 'review';
    end if;
  else
    -- Only the verified server-side GET of the provider may invoke this service-role function.
    insert into public.nave_wa_payment_reconciliations(ride_id,pix_reference,amount_cents,paid_at,reconciled_by,payment_method,provider)
      values(r.id,p_reference,p_amount,clock_timestamp(),'Mercado Pago confirmado via API',p_method,'mercado_pago')
      on conflict(pix_reference) do nothing;
    if not found then update public.nave_mp_orders set status='review' where ride_id=x.ride_id;return 'review'; end if;
  end if;
  update public.nave_mp_orders set status='paid',payment_reference=p_reference,provider_status_at=clock_timestamp() where ride_id=x.ride_id;
  if r.web_passenger_id is null then
    insert into public.nave_commercial_notices(ride_id,kind) values(r.id,'payment_confirmed') on conflict do nothing;
    receipt:=public.nave_generate_ride_receipt(r.id);
    return receipt;
  end if;
  return 'paid_web';
end; $function$

create or replace function public.nave_web_release_ready()
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.nave_web_dispatch_release where singleton is true and enabled is true);
$$;
revoke all on function public.nave_web_release_ready() from public,anon,authenticated;
grant execute on function public.nave_web_release_ready() to service_role;

-- Require actual opt-in, current presence, and quote still valid when web offer accepted.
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
 return query select 'sent'::text,rid;
end $$;
revoke all on function public.nave_request_web_ride(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.nave_request_web_ride(uuid,uuid,text) to service_role;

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
      and q.auth_user_id=v_ride.web_passenger_id and q.fare_cents=v_ride.fare_quote_cents and q.expires_at>clock_timestamp()
      and q.pickup_place_id=v_ride.pickup_google_confirmed_id and q.destination_place_id=v_ride.destination_google_confirmed_id)
    or not exists(select 1 from public.nave_web_driver_photo_consent where driver_id=p_driver_id)
    or not exists(select 1 from public.nave_driver_presence a where a.driver_id=p_driver_id and a.vehicle_id=p_vehicle_id and a.available_until>clock_timestamp())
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

