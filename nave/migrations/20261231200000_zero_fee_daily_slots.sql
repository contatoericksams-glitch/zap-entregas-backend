-- Taxa zero diária: 20 vagas por dia, rodízio entre motoristas aprovados.
-- Não liga despacho, pagamento nem altera corridas já aceitas.
begin;

alter table public.nave_wa_ride_requests add column if not exists platform_fee_percent smallint;
alter table public.nave_wa_ride_requests add column if not exists platform_fee_cents bigint;
alter table public.nave_wa_ride_requests add column if not exists zero_fee_day date;

create table if not exists public.nave_zero_fee_settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default true,
  slot_count integer not null default 20 check (slot_count between 1 and 200),
  hour_threshold numeric not null default 6 check (hour_threshold > 0 and hour_threshold <= 24),
  updated_at timestamptz not null default clock_timestamp(),
  updated_by uuid
);
insert into public.nave_zero_fee_settings(singleton) values (true) on conflict do nothing;

create table if not exists public.nave_driver_online_sessions (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles(user_id) on delete cascade,
  started_at timestamptz not null,
  last_heartbeat_at timestamptz not null,
  ended_at timestamptz,
  check (last_heartbeat_at >= started_at),
  check (ended_at is null or ended_at >= started_at)
);
create unique index if not exists nave_driver_one_open_online_session
  on public.nave_driver_online_sessions(driver_id) where ended_at is null;
create index if not exists nave_driver_online_sessions_driver_time
  on public.nave_driver_online_sessions(driver_id, started_at);

create table if not exists public.nave_zero_fee_days (
  day date primary key,
  assigned_at timestamptz not null default clock_timestamp(),
  slot_count integer not null,
  hour_threshold numeric not null,
  eligible_count integer not null
);
create table if not exists public.nave_zero_fee_assignments (
  day date not null references public.nave_zero_fee_days(day),
  driver_id uuid not null references public.driver_profiles(user_id),
  rank integer not null,
  previous_online_seconds integer not null,
  last_zero_fee_day date,
  approved_at timestamptz,
  primary key (day, driver_id)
);

alter table public.nave_zero_fee_settings enable row level security;
alter table public.nave_driver_online_sessions enable row level security;
alter table public.nave_zero_fee_days enable row level security;
alter table public.nave_zero_fee_assignments enable row level security;
revoke all on public.nave_zero_fee_settings, public.nave_driver_online_sessions, public.nave_zero_fee_days, public.nave_zero_fee_assignments from public, anon, authenticated;
grant select, insert, update on public.nave_zero_fee_settings to service_role;
grant select, insert, update on public.nave_driver_online_sessions to service_role;
grant select, insert on public.nave_zero_fee_days, public.nave_zero_fee_assignments to service_role;

create or replace function public.nave_sp_day(p_at timestamptz)
returns date language sql immutable set search_path = '' as $$
  select (p_at at time zone 'America/Sao_Paulo')::date;
$$;

create or replace function public.nave_close_stale_online_sessions()
returns void language plpgsql security invoker set search_path = '' as $$
begin
  update public.nave_driver_online_sessions
    set ended_at = last_heartbeat_at
    where ended_at is null
      and last_heartbeat_at < clock_timestamp() - interval '2 minutes';
end;
$$;

create or replace function public.nave_driver_online_heartbeat(p_driver uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare v_now timestamptz := clock_timestamp();
begin
  update public.nave_driver_online_sessions
    set ended_at = last_heartbeat_at
    where driver_id = p_driver and ended_at is null
      and last_heartbeat_at < v_now - interval '2 minutes';
  update public.nave_driver_online_sessions
    set last_heartbeat_at = v_now
    where driver_id = p_driver and ended_at is null;
  if not exists (
    select 1 from public.nave_driver_online_sessions
    where driver_id = p_driver and ended_at is null
  ) then
    insert into public.nave_driver_online_sessions(driver_id, started_at, last_heartbeat_at)
    values (p_driver, v_now, v_now);
  end if;
end;
$$;

create or replace function public.nave_driver_online_stop(p_driver uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare v_now timestamptz := clock_timestamp();
begin
  update public.nave_driver_online_sessions
    set ended_at = case
      when last_heartbeat_at >= v_now - interval '2 minutes' then v_now
      else last_heartbeat_at
    end
    where driver_id = p_driver and ended_at is null;
end;
$$;

create or replace function public.nave_driver_online_seconds(p_driver uuid, p_day date, p_now timestamptz default clock_timestamp())
returns integer language plpgsql stable security invoker set search_path = '' as $$
declare
  v_start timestamptz := (p_day::timestamp at time zone 'America/Sao_Paulo');
  v_end timestamptz := ((p_day + 1)::timestamp at time zone 'America/Sao_Paulo');
  v_seconds numeric := 0;
  r record;
  v_session_end timestamptz;
begin
  for r in
    select started_at, last_heartbeat_at, ended_at
    from public.nave_driver_online_sessions
    where driver_id = p_driver
      and started_at < v_end
      and coalesce(ended_at, last_heartbeat_at) > v_start
  loop
    if r.ended_at is not null then
      v_session_end := r.ended_at;
    elsif r.last_heartbeat_at < p_now - interval '2 minutes' then
      v_session_end := r.last_heartbeat_at;
    else
      v_session_end := p_now;
    end if;
    v_seconds := v_seconds + greatest(0, extract(epoch from (least(v_session_end, v_end) - greatest(r.started_at, v_start))));
  end loop;
  return floor(v_seconds)::integer;
end;
$$;

create or replace function public.nave_assign_zero_fee_day(p_day date)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_slots integer;
  v_hours numeric;
  v_prev date := p_day - 1;
  v_eligible integer;
begin
  perform pg_advisory_xact_lock(hashtext('nave_zero_fee_day'), hashtext(p_day::text));
  if exists (select 1 from public.nave_zero_fee_days where day = p_day) then
    return;
  end if;
  perform public.nave_close_stale_online_sessions();
  select slot_count, hour_threshold into v_slots, v_hours
    from public.nave_zero_fee_settings where singleton;
  if v_slots is null then
    v_slots := 20;
    v_hours := 6;
  end if;

  insert into public.nave_zero_fee_days(day, slot_count, hour_threshold, eligible_count)
  values (p_day, v_slots, v_hours, 0);

  with eligible as (
    select d.user_id,
      public.nave_driver_online_seconds(d.user_id, v_prev, ((p_day)::timestamp at time zone 'America/Sao_Paulo')) as previous_online_seconds,
      (select max(a.day) from public.nave_zero_fee_assignments a where a.driver_id = d.user_id and a.day < p_day) as last_zero_fee_day,
      coalesce(d.reviewed_at, d.created_at) as approved_at
    from public.driver_profiles d
    where d.status = 'approved' and d.ear_verified and d.background_check_verified
  ), ranked as (
    select *, row_number() over (
      order by last_zero_fee_day nulls first, previous_online_seconds desc, approved_at asc nulls last, user_id
    ) as rank
    from eligible
    where previous_online_seconds >= (v_hours * 3600)
  )
  insert into public.nave_zero_fee_assignments(day, driver_id, rank, previous_online_seconds, last_zero_fee_day, approved_at)
  select p_day, user_id, rank, previous_online_seconds, last_zero_fee_day, approved_at
  from ranked
  where rank <= v_slots;

  select count(*) into v_eligible
  from public.driver_profiles d
  where d.status = 'approved' and d.ear_verified and d.background_check_verified
    and public.nave_driver_online_seconds(d.user_id, v_prev, ((p_day)::timestamp at time zone 'America/Sao_Paulo')) >= (v_hours * 3600);
  update public.nave_zero_fee_days set eligible_count = v_eligible where day = p_day;
end;
$$;

create or replace function public.nave_driver_fee_percent(p_driver uuid, p_at timestamptz default clock_timestamp())
returns smallint language plpgsql security invoker set search_path = '' as $$
declare
  v_day date := public.nave_sp_day(p_at);
  v_enabled boolean;
begin
  perform public.nave_assign_zero_fee_day(v_day);
  select enabled into v_enabled from public.nave_zero_fee_settings where singleton;
  if v_enabled is distinct from true then
    return 15;
  end if;
  if exists (select 1 from public.nave_zero_fee_assignments where day = v_day and driver_id = p_driver) then
    return 0;
  end if;
  return 15;
end;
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
  v_fee smallint;
begin
  perform public.nave_assign_zero_fee_day(v_day);
  select enabled, slot_count, hour_threshold into v_enabled, v_slots, v_hours
    from public.nave_zero_fee_settings where singleton;
  v_online := public.nave_driver_online_seconds(p_driver, v_day, v_now);
  v_fee := public.nave_driver_fee_percent(p_driver, v_now);
  return jsonb_build_object(
    'day', v_day,
    'programEnabled', coalesce(v_enabled, true),
    'feePercent', v_fee,
    'onlineSecondsToday', v_online,
    'hourThreshold', coalesce(v_hours, 6),
    'slotCount', coalesce(v_slots, 20),
    'assignedToday', exists (select 1 from public.nave_zero_fee_assignments where day = v_day and driver_id = p_driver),
    'thresholdReachedToday', v_online >= (coalesce(v_hours, 6) * 3600)
  );
end;
$$;

create or replace function public.nave_admin_update_zero_fee_settings(p_enabled boolean, p_slot_count integer, p_hour_threshold numeric)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.nave_is_admin() then raise exception 'Acesso restrito'; end if;
  if p_enabled is null or p_slot_count is null or p_hour_threshold is null
     or p_slot_count < 1 or p_slot_count > 200
     or p_hour_threshold <= 0 or p_hour_threshold > 24 then
    raise exception 'Configuração inválida';
  end if;
  update public.nave_zero_fee_settings
    set enabled = p_enabled, slot_count = p_slot_count, hour_threshold = p_hour_threshold,
        updated_at = clock_timestamp(), updated_by = auth.uid()
    where singleton;
end;
$$;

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

revoke all on function public.nave_sp_day(timestamptz), public.nave_close_stale_online_sessions(),
  public.nave_driver_online_heartbeat(uuid), public.nave_driver_online_stop(uuid),
  public.nave_driver_online_seconds(uuid, date, timestamptz), public.nave_assign_zero_fee_day(date),
  public.nave_driver_fee_percent(uuid, timestamptz), public.nave_driver_fee_status(uuid),
  public.nave_accept_commercial_offer(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.nave_sp_day(timestamptz), public.nave_close_stale_online_sessions(),
  public.nave_driver_online_heartbeat(uuid), public.nave_driver_online_stop(uuid),
  public.nave_driver_online_seconds(uuid, date, timestamptz), public.nave_assign_zero_fee_day(date),
  public.nave_driver_fee_percent(uuid, timestamptz), public.nave_driver_fee_status(uuid),
  public.nave_accept_commercial_offer(uuid, uuid, uuid)
  to service_role;
revoke all on function public.nave_admin_update_zero_fee_settings(boolean, integer, numeric) from public, anon;
grant execute on function public.nave_admin_update_zero_fee_settings(boolean, integer, numeric) to authenticated, service_role;
commit;
