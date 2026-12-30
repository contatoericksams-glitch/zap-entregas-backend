-- REVIEW ONLY, release remains false.
-- Cancellation locks the same ride as Mercado Pago's atomic checkout claim and
-- reconciliation. Never release a driver while a provider payment is uncertain.
create or replace function public.nave_cancel_web_ride(p_user uuid,p_quote uuid)
returns text language plpgsql security definer set search_path='' as $$
declare q public.nave_passenger_web_quotes%rowtype; r public.nave_wa_ride_requests%rowtype; m public.nave_mp_orders%rowtype;
begin
 select * into q from public.nave_passenger_web_quotes where id=p_quote and auth_user_id=p_user for update;
 if not found or q.ride_id is null then return 'invalid'; end if;
 select * into r from public.nave_wa_ride_requests where id=q.ride_id and web_passenger_id=p_user and quote_is_test_only=false for update;
 if not found then return 'invalid'; end if;
 if r.status in ('cancelled','expired') then return r.status; end if;
 if r.status not in ('dispatching','accepted') or public.nave_prepaid_confirmed(r.id)
 or exists(select 1 from public.nave_wa_payment_reconciliations where ride_id=r.id) then return 'paid_or_started'; end if;
 select * into m from public.nave_mp_orders where ride_id=r.id for update;
 if found and (m.email_hash is not null or m.mp_order_id is not null or m.status<>'pending')
 and m.status not in ('expired','canceled','failed') then return 'payment_review'; end if;
 -- If an unclaimed local order exists, close it, preventing accidental reuse.
 update public.nave_mp_orders set status='canceled' where ride_id=r.id and status='pending' and email_hash is null and mp_order_id is null;
 update public.nave_wa_ride_requests set status='cancelled',cancellation_reason='Cancelamento solicitado pelo passageiro no aplicativo',updated_at=clock_timestamp() where id=r.id;
 update public.nave_wa_driver_offers set status='cancelled',responded_at=clock_timestamp() where ride_request_id=r.id and status='pending';
 return 'cancelled';
end $$;
revoke all on function public.nave_cancel_web_ride(uuid,uuid) from public,anon,authenticated;
grant execute on function public.nave_cancel_web_ride(uuid,uuid) to service_role;

-- Store the identification actually presented, so receipt cannot pick up later vehicle/name edits.
alter table public.nave_web_driver_identification add column if not exists driver_name text;
alter table public.nave_web_driver_identification add column if not exists vehicle_make text;
alter table public.nave_web_driver_identification add column if not exists vehicle_model text;
alter table public.nave_web_driver_identification add column if not exists vehicle_plate text;
create or replace function public.nave_web_present_identification(p_ride uuid,p_user uuid,p_photo uuid,p_hash text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.nave_wa_ride_requests where id=p_ride and web_passenger_id=p_user for update;
 if not found or p_hash is null or p_hash !~ '^[a-f0-9]{64}$' or not public.nave_web_current_identification(p_ride,p_user,p_photo) then return false; end if;
 insert into public.nave_web_driver_identification(ride_id,auth_user_id,photo_id,proof_hash,driver_name,vehicle_make,vehicle_model,vehicle_plate)
 select p_ride,p_user,p_photo,p_hash,u.display_name,v.make,v.model,v.plate from public.nave_wa_ride_requests r
 join public.user_profiles u on u.user_id=r.accepted_driver_id
 join public.vehicles v on v.id=r.accepted_vehicle_id and v.driver_id=r.accepted_driver_id and v.status='approved'
 where r.id=p_ride and nullif(btrim(u.display_name),'') is not null and nullif(btrim(v.make),'') is not null and nullif(btrim(v.model),'') is not null and nullif(btrim(v.plate),'') is not null on conflict(ride_id) do update
 set photo_id=excluded.photo_id,proof_hash=excluded.proof_hash,presented_at=clock_timestamp(),acknowledged_at=null,driver_name=excluded.driver_name,vehicle_make=excluded.vehicle_make,vehicle_model=excluded.vehicle_model,vehicle_plate=excluded.vehicle_plate;
 return found;
end $$;

-- A receipt contains own settled fare and observed GPS; Google-derived route
-- estimates/labels/coordinates are NOT stored or reconstructed. Place IDs may be
-- persisted, actual GPS summary comes exclusively from driver's real trip.
create table if not exists public.nave_web_ride_receipts (
 ride_id uuid primary key references public.nave_wa_ride_requests(id) on delete restrict,
 receipt_id uuid unique not null default gen_random_uuid(),
 auth_user_id uuid not null references public.nave_passenger_web_accounts(auth_user_id),
 issued_at timestamptz not null default clock_timestamp(),
 payload jsonb not null
);
alter table public.nave_web_ride_receipts enable row level security;
revoke all on public.nave_web_ride_receipts from public,anon,authenticated;
grant select on public.nave_web_ride_receipts to service_role;
create or replace function public.nave_generate_web_ride_receipt(p_ride uuid)
returns text language plpgsql security definer set search_path='' as $$
declare r public.nave_wa_ride_requests%rowtype; s public.nave_trip_summary%rowtype; p public.nave_wa_payment_reconciliations%rowtype; q public.nave_passenger_web_quotes%rowtype; i public.nave_web_driver_identification%rowtype;
begin
 select * into r from public.nave_wa_ride_requests where id=p_ride and web_passenger_id is not null and quote_is_test_only=false for update;
 if not found then return 'invalid_ride'; end if;
 if exists(select 1 from public.nave_web_ride_receipts where ride_id=r.id) then return 'issued'; end if;
 if r.status<>'completed' then return 'pending_completion'; end if;
 if not public.nave_prepaid_confirmed(r.id) then return 'pending_payment'; end if;
 select * into p from public.nave_wa_payment_reconciliations where ride_id=r.id and provider='mercado_pago';
 if not found or p.amount_cents is distinct from r.fare_quote_cents then return 'payment_mismatch'; end if;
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
 'total_cents',p.amount_cents,'payment_method',p.payment_method,'paid_at',p.paid_at,'payment_status','confirmed'))
 on conflict(ride_id) do nothing;
 return 'issued';
end $$;
revoke all on function public.nave_generate_web_ride_receipt(uuid) from public,anon,authenticated;
grant execute on function public.nave_generate_web_ride_receipt(uuid) to service_role;
create or replace function public.nave_receipt_after_completion()
returns trigger language plpgsql set search_path='' as $$
begin
 if new.status='completed' and old.status is distinct from new.status and new.quote_is_test_only is false then
   if new.web_passenger_id is null then perform public.nave_generate_ride_receipt(new.id);
   else perform public.nave_generate_web_ride_receipt(new.id); end if;
 end if;
 return new;
end $$;

create or replace function public.nave_identification_accepted(p_ride uuid)
returns boolean language sql stable set search_path='' as $$
 select public.nave_identification_ready(p_ride,false) or exists(
 select 1 from public.nave_web_driver_identification i join public.nave_web_driver_photo_consent c
 on c.driver_id=(select accepted_driver_id from public.nave_wa_ride_requests where id=i.ride_id)
 where i.ride_id=p_ride and i.acknowledged_at is not null and i.acknowledged_at>=c.consented_at
 and public.nave_web_current_identification(i.ride_id,i.auth_user_id,i.photo_id)
 and exists(select 1 from public.nave_wa_ride_requests r join public.user_profiles u on u.user_id=r.accepted_driver_id
 join public.vehicles v on v.id=r.accepted_vehicle_id and v.driver_id=r.accepted_driver_id
 where r.id=i.ride_id and u.display_name=i.driver_name and v.make=i.vehicle_make and v.model=i.vehicle_model and v.plate=i.vehicle_plate));
$$;
