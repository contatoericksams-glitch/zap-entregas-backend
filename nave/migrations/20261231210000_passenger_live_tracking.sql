-- Posição ao vivo do motorista para o passageiro da corrida ativa.
-- Não altera a regra de pagamento antecipado nem o GPS usado no recibo.
begin;

create table if not exists public.nave_ride_live_position (
  ride_id uuid primary key references public.nave_wa_ride_requests(id) on delete cascade,
  driver_id uuid not null references public.driver_profiles(user_id),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  accuracy_m real not null check (accuracy_m between 0 and 80),
  sampled_at timestamptz not null default clock_timestamp()
);

create table if not exists public.nave_ride_track_points (
  ride_id uuid primary key references public.nave_wa_ride_requests(id) on delete cascade,
  pickup_lat double precision check (pickup_lat between -90 and 90),
  pickup_lng double precision check (pickup_lng between -180 and 180),
  destination_lat double precision check (destination_lat between -90 and 90),
  destination_lng double precision check (destination_lng between -180 and 180),
  initial_distance_m integer check (initial_distance_m is null or initial_distance_m >= 0),
  updated_at timestamptz not null default clock_timestamp()
);

alter table public.nave_ride_live_position enable row level security;
alter table public.nave_ride_track_points enable row level security;
revoke all on public.nave_ride_live_position, public.nave_ride_track_points from public, anon, authenticated;
grant select, insert, update, delete on public.nave_ride_live_position, public.nave_ride_track_points to service_role;

create or replace function public.nave_record_live_position(
  p_ride uuid, p_driver uuid, p_lat double precision, p_lng double precision, p_accuracy real
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare v_status text; v_last timestamptz;
begin
  if not coalesce(p_lat between -90 and 90 and p_lng between -180 and 180 and p_accuracy between 0 and 80, false) then
    return false;
  end if;
  select status into v_status from public.nave_wa_ride_requests
    where id = p_ride and accepted_driver_id = p_driver and quote_is_test_only is false
      and status in ('accepted','arriving','in_progress')
    for update;
  if not found then return false; end if;
  select sampled_at into v_last from public.nave_ride_live_position where ride_id = p_ride;
  if v_last is not null and clock_timestamp() - v_last < interval '4 seconds' then return false; end if;
  insert into public.nave_ride_live_position(ride_id, driver_id, lat, lng, accuracy_m, sampled_at)
  values (p_ride, p_driver, p_lat, p_lng, p_accuracy, clock_timestamp())
  on conflict (ride_id) do update set
    driver_id = excluded.driver_id, lat = excluded.lat, lng = excluded.lng,
    accuracy_m = excluded.accuracy_m, sampled_at = excluded.sampled_at;
  return true;
end;
$$;

create or replace function public.nave_clear_live_position() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.quote_is_test_only is false and new.status is distinct from old.status
     and new.status in ('completed','cancelled','expired') then
    delete from public.nave_ride_live_position where ride_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists nave_clear_live_position on public.nave_wa_ride_requests;
create trigger nave_clear_live_position after update of status on public.nave_wa_ride_requests
for each row execute function public.nave_clear_live_position();

revoke all on function public.nave_record_live_position(uuid, uuid, double precision, double precision, real),
  public.nave_clear_live_position() from public, anon, authenticated;
grant execute on function public.nave_record_live_position(uuid, uuid, double precision, double precision, real),
  public.nave_clear_live_position() to service_role;
commit;
