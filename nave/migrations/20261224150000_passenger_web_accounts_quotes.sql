create table if not exists public.nave_passenger_web_accounts (
 auth_user_id uuid primary key references auth.users(id) on delete restrict,
 created_at timestamptz not null default clock_timestamp()
);
create table if not exists public.nave_passenger_web_quotes (
 id uuid primary key,
 auth_user_id uuid not null references public.nave_passenger_web_accounts(auth_user_id) on delete restrict,
 pickup_place_id text not null check (pickup_place_id ~ '^[-A-Za-z0-9_]{6,160}$'),
 destination_place_id text not null check (destination_place_id ~ '^[-A-Za-z0-9_]{6,160}$'),
 fare_cents bigint not null check(fare_cents between 1 and 100000),
 expires_at timestamptz not null,
 ride_id uuid unique references public.nave_wa_ride_requests(id) on delete restrict,
 created_at timestamptz not null default clock_timestamp(),
 check(pickup_place_id<>destination_place_id)
);
create index if not exists nave_passenger_web_quote_owner on public.nave_passenger_web_quotes(auth_user_id,created_at desc);
create table if not exists public.nave_passenger_otp_daily (
 day date not null, bucket text not null, kind text not null check(kind in ('send','verify')),
 reserved integer not null check(reserved>=0), primary key(day,bucket,kind)
);
alter table public.nave_passenger_web_accounts enable row level security;
alter table public.nave_passenger_web_quotes enable row level security;
alter table public.nave_passenger_otp_daily enable row level security;
revoke all on public.nave_passenger_web_accounts,public.nave_passenger_web_quotes,public.nave_passenger_otp_daily from public,anon,authenticated;
grant select,insert,update on public.nave_passenger_web_accounts,public.nave_passenger_web_quotes to service_role;
create or replace function public.nave_reserve_passenger_otp(p_bucket text,p_kind text)
returns boolean language plpgsql security definer set search_path='' as $$
declare d date:=(now() at time zone 'America/Sao_Paulo')::date; c integer; global_cap integer; email_cap integer;
begin
 if p_bucket is null or p_bucket !~ '^[0-9a-f]{64}$' or p_kind is null or p_kind not in ('send','verify') then return false; end if;
 global_cap:=case when p_kind='send' then 100 else 400 end;
 email_cap:=case when p_kind='send' then 4 else 12 end;
 insert into public.nave_passenger_otp_daily(day,bucket,kind,reserved) values(d,'global',p_kind,0) on conflict do nothing;
 select reserved into c from public.nave_passenger_otp_daily where day=d and bucket='global' and kind=p_kind for update;
 if c>=global_cap then return false; end if;
 insert into public.nave_passenger_otp_daily(day,bucket,kind,reserved) values(d,p_bucket,p_kind,1)
 on conflict(day,bucket,kind) do update set reserved=public.nave_passenger_otp_daily.reserved+1
 where public.nave_passenger_otp_daily.reserved<email_cap;
 if not found then return false; end if;
 update public.nave_passenger_otp_daily set reserved=reserved+1 where day=d and bucket='global' and kind=p_kind;
 delete from public.nave_passenger_otp_daily where day<d-1;
 return true;
end $$;
create or replace function public.nave_bind_passenger_web_quote(p_id uuid,p_user uuid,p_pickup text,p_destination text,p_cents bigint,p_until timestamptz)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_id is null or p_user is null or p_pickup is null or p_destination is null or p_pickup=p_destination
 or p_pickup !~ '^[-A-Za-z0-9_]{6,160}$' or p_destination !~ '^[-A-Za-z0-9_]{6,160}$'
 or p_cents is null or p_cents not between 1 and 100000 or p_until is null or p_until<=clock_timestamp()
 or p_until>clock_timestamp()+interval '11 minutes' then return false; end if;
 if not exists(select 1 from public.nave_passenger_web_accounts where auth_user_id=p_user) then return false; end if;
 delete from public.nave_passenger_web_quotes where ride_id is null and expires_at<clock_timestamp()-interval '1 day';
 insert into public.nave_passenger_web_quotes(id,auth_user_id,pickup_place_id,destination_place_id,fare_cents,expires_at)
 values(p_id,p_user,p_pickup,p_destination,p_cents,p_until) on conflict(id) do nothing;
 return exists(select 1 from public.nave_passenger_web_quotes where id=p_id and auth_user_id=p_user and pickup_place_id=p_pickup
 and destination_place_id=p_destination and fare_cents=p_cents and expires_at=p_until and expires_at>clock_timestamp());
end $$;
revoke all on function public.nave_reserve_passenger_otp(text,text),public.nave_bind_passenger_web_quote(uuid,uuid,text,text,bigint,timestamptz) from public,anon,authenticated;
grant execute on function public.nave_reserve_passenger_otp(text,text),public.nave_bind_passenger_web_quote(uuid,uuid,text,text,bigint,timestamptz) to service_role;
