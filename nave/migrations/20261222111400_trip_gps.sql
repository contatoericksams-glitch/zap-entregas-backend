begin;
create table public.nave_trip_gps (
  ride_id uuid not null references public.nave_wa_ride_requests(id) on delete cascade,
  sampled_at timestamptz not null, lat double precision not null check(lat between -90 and 90),
  lng double precision not null check(lng between -180 and 180),
  accuracy_m real not null check(accuracy_m between 0 and 50),
  primary key(ride_id,sampled_at)
);
create table public.nave_trip_summary (
  ride_id uuid primary key references public.nave_wa_ride_requests(id) on delete cascade,
  started_at timestamptz not null, ended_at timestamptz,
  observed_m bigint, samples integer, gps_incomplete boolean
);
alter table public.nave_trip_gps enable row level security;
alter table public.nave_trip_summary enable row level security;
revoke all on public.nave_trip_gps,public.nave_trip_summary from public,anon,authenticated;
grant select,insert on public.nave_trip_gps to service_role;
grant select,insert,update on public.nave_trip_summary to service_role;

create function public.nave_record_trip_gps(p_ride uuid,p_driver uuid,p_lat double precision,p_lng double precision,p_accuracy real)
returns boolean language plpgsql security invoker set search_path='' as $$
declare t timestamptz; started timestamptz; last_at timestamptz;
begin
  if not coalesce(p_lat between -90 and 90 and p_lng between -180 and 180 and p_accuracy between 0 and 50,false)
    then return false; end if;
  perform 1 from public.nave_wa_ride_requests r join public.driver_profiles d on d.user_id=r.accepted_driver_id
   where r.id=p_ride and r.accepted_driver_id=p_driver and r.status='in_progress' and r.quote_is_test_only is false
     and d.status='approved' and d.ear_verified and d.background_check_verified for update of r;
  if not found then return false; end if;
  t:=clock_timestamp();
  select started_at into started from public.nave_trip_summary where ride_id=p_ride and ended_at is null;
  if not found or t-started > interval '3 hours' then return false; end if;
  select max(sampled_at) into last_at from public.nave_trip_gps where ride_id=p_ride;
  if last_at is not null and t-last_at<interval '7 seconds' then return false; end if;
  insert into public.nave_trip_gps(ride_id,sampled_at,lat,lng,accuracy_m)
    values(p_ride,t,p_lat,p_lng,p_accuracy);
  return true;
end; $$;

create function public.nave_summarize_trip_gps() returns trigger
language plpgsql security invoker set search_path='' as $$
declare t timestamptz; started timestamptz;
begin
  if new.quote_is_test_only is not false or new.status is not distinct from old.status then return new; end if;
  t:=clock_timestamp();
  if new.status='in_progress' then
    insert into public.nave_trip_summary(ride_id,started_at) values(new.id,t) on conflict do nothing;
  elsif new.status='completed' then
    select started_at into started from public.nave_trip_summary where ride_id=new.id;
    if not found then return new; end if;
    with points as (
      select sampled_at,lat,lng,lag(sampled_at) over w as prev_at,lag(lat) over w as prev_lat,lag(lng) over w as prev_lng
        from public.nave_trip_gps where ride_id=new.id window w as (order by sampled_at)
    ), segments as (
      select *,2*6371000*asin(sqrt(least(1.0,power(sin(radians(lat-prev_lat)/2),2)+
          cos(radians(lat))*cos(radians(prev_lat))*power(sin(radians(lng-prev_lng)/2),2)))) as meters
        from points
    ), stats as (
      select count(*)::integer as n,min(sampled_at) as first,max(sampled_at) as last,
        coalesce(bool_or(prev_at is not null and (sampled_at-prev_at>interval '45 seconds' or
          meters>55*extract(epoch from sampled_at-prev_at))),false) as gap,
        round(sum(meters) filter(where prev_at is not null and sampled_at-prev_at<=interval '45 seconds'
          and meters<=55*extract(epoch from sampled_at-prev_at)))::bigint as measured from segments
    )
    update public.nave_trip_summary s set ended_at=t,samples=stats.n,observed_m=stats.measured,
      gps_incomplete=(stats.n<2 or stats.gap or stats.first-started>interval '30 seconds' or t-stats.last>interval '45 seconds')
      from stats where s.ride_id=new.id and ended_at is null;
  end if;
  return new;
end; $$;
create trigger nave_trip_gps_summary after update of status on public.nave_wa_ride_requests
for each row execute function public.nave_summarize_trip_gps();
revoke all on function public.nave_record_trip_gps(uuid,uuid,double precision,double precision,real),public.nave_summarize_trip_gps()
from public,anon,authenticated;
grant execute on function public.nave_record_trip_gps(uuid,uuid,double precision,double precision,real),public.nave_summarize_trip_gps()
to service_role;
commit;
