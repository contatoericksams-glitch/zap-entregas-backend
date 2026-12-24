-- Persistent cross-instance cap for all paid Google operations made by passenger PWA.
create table if not exists public.nave_passenger_google_daily (
 day date primary key,
 reserved integer not null check(reserved >= 0)
);
alter table public.nave_passenger_google_daily enable row level security;
revoke all on public.nave_passenger_google_daily from public,anon,authenticated;
create or replace function public.nave_reserve_passenger_google_call(p_cap integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
 v_day date := (now() at time zone 'America/Sao_Paulo')::date;
 v_count integer;
begin
 if p_cap is null or p_cap not between 10 and 5000 then return false; end if;
 insert into public.nave_passenger_google_daily(day,reserved) values(v_day,0) on conflict do nothing;
 select reserved into v_count from public.nave_passenger_google_daily where day=v_day for update;
 if v_count>=p_cap then return false; end if;
 update public.nave_passenger_google_daily set reserved=reserved+1 where day=v_day;
 delete from public.nave_passenger_google_daily where day<v_day-35;
 return true;
end;
$$;
revoke all on function public.nave_reserve_passenger_google_call(integer) from public,anon,authenticated;
grant execute on function public.nave_reserve_passenger_google_call(integer) to service_role;
