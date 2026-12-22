begin;
alter table public.nave_wa_ride_requests add column commercial_quote_until timestamptz;
alter table public.nave_wa_ride_requests add column commercial_offer_until timestamptz;
create table public.nave_driver_presence (
  driver_id uuid primary key references public.driver_profiles(user_id) on delete cascade,
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  available_until timestamptz not null
);
create table public.nave_commercial_notices (
  id uuid primary key default gen_random_uuid(),
  ride_id uuid not null references public.nave_wa_ride_requests(id) on delete cascade,
  kind text not null check (kind in ('accepted','arriving','expired')),
  created_at timestamptz not null default now(),
  leased_until timestamptz, delivered_at timestamptz,
  attempts int not null default 0,
  unique(ride_id,kind)
);
alter table public.nave_driver_presence enable row level security;
alter table public.nave_commercial_notices enable row level security;
revoke all on public.nave_driver_presence,public.nave_commercial_notices from public,anon,authenticated;
grant select,insert,update,delete on public.nave_driver_presence to service_role;
grant select,insert,update on public.nave_commercial_notices to service_role;
create index nave_pending_commercial_notices on public.nave_commercial_notices(created_at) where delivered_at is null;
create index nave_pending_commercial_dispatch on public.nave_wa_ride_requests(commercial_offer_until) where status='dispatching' and quote_is_test_only is false;
create unique index nave_one_active_commercial_ride_per_contact on public.nave_wa_ride_requests(passenger_contact_id)
where quote_is_test_only is false and status in ('dispatching','accepted','arriving','in_progress');

create function public.nave_dispatch_commercial(p_contact uuid,p_ride uuid)
returns text language plpgsql security invoker set search_path='' as $$
declare r public.nave_wa_ride_requests%rowtype; deadline timestamptz; offered integer;
begin
  perform 1 from public.nave_wa_contacts where id=p_contact for update;
  if not found then return 'invalid'; end if;
  select * into r from public.nave_wa_ride_requests where id=p_ride and passenger_contact_id=p_contact for update;
  if not found then return 'invalid'; end if;
  if r.quote_is_test_only is false then return 'already'; end if;
  if r.status <> 'draft' or r.commercial_quote_until is null or r.commercial_quote_until<=clock_timestamp()
     or r.pickup_confirmed_at is null or r.destination_confirmed_at is null or r.fare_quote_cents is null
     or r.route_distance_m is null or r.route_duration_s is null
     or r.pickup_lat is null or r.destination_lat is null then return 'invalid'; end if;
  if exists(select 1 from public.nave_wa_ride_requests where passenger_contact_id=p_contact
      and quote_is_test_only is false and status in ('dispatching','accepted','arriving','in_progress')) then return 'active'; end if;
  deadline:=clock_timestamp()+interval '2 minutes';
  insert into public.nave_wa_driver_offers(ride_request_id,driver_id,status,expires_at)
  select p_ride,d.user_id,'pending',deadline
    from public.nave_driver_presence a join public.driver_profiles d on d.user_id=a.driver_id
    join public.vehicles v on a.vehicle_id=v.id and v.driver_id=d.user_id
    where a.available_until>clock_timestamp() and d.status='approved' and d.ear_verified
    and d.background_check_verified and v.status='approved'
    and not exists(select 1 from public.nave_wa_ride_requests busy where busy.accepted_driver_id=d.user_id
      and busy.quote_is_test_only is false and busy.status in ('accepted','arriving','in_progress'))
    on conflict(ride_request_id,driver_id) do nothing;
  get diagnostics offered=row_count;
  if offered=0 then return 'no_driver'; end if;
  update public.nave_wa_ride_requests set quote_is_test_only=false,status='dispatching',
    commercial_offer_until=deadline,updated_at=clock_timestamp() where id=p_ride;
  return 'sent';
end; $$;

create function public.nave_advance_commercial(p_ride uuid,p_driver uuid,p_next text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare r public.nave_wa_ride_requests%rowtype;
begin
  select * into r from public.nave_wa_ride_requests where id=p_ride and accepted_driver_id=p_driver
    and quote_is_test_only is false for update;
  if not found then return false; end if;
  perform 1 from public.driver_profiles where user_id=p_driver and status='approved' and ear_verified
    and background_check_verified for update;
  if not found then return false; end if;
  perform 1 from public.vehicles where id=r.accepted_vehicle_id and driver_id=p_driver and status='approved' for update;
  if not found then return false; end if;
  if r.status=p_next then return p_next in ('arriving','in_progress','completed'); end if;
  if not ((r.status='accepted' and p_next='arriving') or (r.status='arriving' and p_next='in_progress')
      or (r.status='in_progress' and p_next='completed')) then return false; end if;
  update public.nave_wa_ride_requests set status=p_next,updated_at=clock_timestamp() where id=p_ride;
  return true;
end; $$;

create function public.nave_cancel_dispatch(p_contact uuid)
returns text language plpgsql security invoker set search_path='' as $$
declare r public.nave_wa_ride_requests%rowtype;
begin
  select * into r from public.nave_wa_ride_requests where passenger_contact_id=p_contact
   and quote_is_test_only is false and status in ('dispatching','accepted','arriving','in_progress') for update;
  if not found then return 'none'; end if;
  if r.status<>'dispatching' then return 'assigned'; end if;
  update public.nave_wa_ride_requests set status='cancelled',updated_at=clock_timestamp() where id=r.id;
  update public.nave_wa_driver_offers set status='cancelled',responded_at=clock_timestamp()
    where ride_request_id=r.id and status='pending';
  return 'cancelled';
end; $$;

create function public.nave_queue_commercial_notice() returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if new.quote_is_test_only is false and new.status is distinct from old.status
      and new.status in ('accepted','arriving','expired') then
    insert into public.nave_commercial_notices(ride_id,kind) values(new.id,new.status) on conflict do nothing;
  end if;
  return new;
end; $$;
create trigger nave_commercial_notice after update of status on public.nave_wa_ride_requests
  for each row execute function public.nave_queue_commercial_notice();

create function public.nave_take_commercial_notices()
returns table(notice_id uuid,ride_id uuid,kind text,lease timestamptz) language plpgsql security invoker set search_path='' as $$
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
      and (n.kind<>'arriving' or not exists (select 1 from public.nave_commercial_notices earlier
          where earlier.ride_id=n.ride_id and earlier.kind='accepted' and earlier.delivered_at is null))
      order by n.created_at limit 4 for update skip locked
  )
  update public.nave_commercial_notices n set leased_until=clock_timestamp()+interval '90 seconds',attempts=n.attempts+1
    from due where n.id=due.id returning n.id,n.ride_id,n.kind,n.leased_until;
end; $$;

revoke all on function public.nave_dispatch_commercial(uuid,uuid),public.nave_advance_commercial(uuid,uuid,text),
 public.nave_cancel_dispatch(uuid),public.nave_queue_commercial_notice(),public.nave_take_commercial_notices() from public,anon,authenticated;
grant execute on function public.nave_dispatch_commercial(uuid,uuid),public.nave_advance_commercial(uuid,uuid,text),
 public.nave_cancel_dispatch(uuid),public.nave_queue_commercial_notice(),public.nave_take_commercial_notices() to service_role;
commit;
