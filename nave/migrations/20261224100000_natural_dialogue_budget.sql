-- Review before activation. A fixed call budget never relies solely on Render memory.
create table if not exists public.nave_natural_ai_daily_budget (
  day date primary key, reserved integer not null check (reserved >= 0)
);
create table if not exists public.nave_natural_ai_windows (
  bucket text primary key check (bucket ~ '^[0-9a-f]{64}$'),
  started_at timestamptz not null,
  reserved integer not null check (reserved >= 0)
);
alter table public.nave_natural_ai_daily_budget enable row level security;
alter table public.nave_natural_ai_windows enable row level security;
revoke all on public.nave_natural_ai_daily_budget,public.nave_natural_ai_windows from public,anon,authenticated;
create or replace function public.nave_reserve_natural_ai_call(p_day_cap integer,p_bucket text,p_window_cap integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_day date := (now() at time zone 'America/Sao_Paulo')::date;
  v_count integer;
begin
  if p_day_cap is null or p_day_cap not between 1 and 5000 or p_window_cap is null or p_window_cap not between 1 and 12 or p_bucket is null or p_bucket !~ '^[0-9a-f]{64}$' then return false; end if;
  -- All reservations take the daily row lock first: concurrent instances cannot exceed cap.
  insert into public.nave_natural_ai_daily_budget(day,reserved) values(v_day,0) on conflict do nothing;
  select reserved into v_count from public.nave_natural_ai_daily_budget where day=v_day for update;
  if v_count >= p_day_cap then return false; end if;
  insert into public.nave_natural_ai_windows(bucket,started_at,reserved) values(p_bucket,now(),1)
    on conflict (bucket) do update set
      reserved=case when public.nave_natural_ai_windows.started_at <= now()-interval '30 minutes' then 1 else public.nave_natural_ai_windows.reserved+1 end,
      started_at=case when public.nave_natural_ai_windows.started_at <= now()-interval '30 minutes' then now() else public.nave_natural_ai_windows.started_at end
    where public.nave_natural_ai_windows.started_at <= now()-interval '30 minutes' or public.nave_natural_ai_windows.reserved < p_window_cap;
  if not found then return false; end if;
  update public.nave_natural_ai_daily_budget set reserved=reserved+1 where day=v_day;
  delete from public.nave_natural_ai_windows where started_at < now()-interval '1 day';
  delete from public.nave_natural_ai_daily_budget where day < v_day-30;
  return true;
end;
$$;
revoke all on function public.nave_reserve_natural_ai_call(integer,text,integer) from public,anon,authenticated;
grant execute on function public.nave_reserve_natural_ai_call(integer,text,integer) to service_role;
alter table public.nave_wa_ride_requests add column if not exists destination_first boolean not null default false;
alter table public.nave_wa_ride_requests add column if not exists natural_card_revision text;
