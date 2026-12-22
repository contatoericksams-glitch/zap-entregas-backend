begin;
set local lock_timeout='3s';
create table public.nave_device_invites (
  secret_hash text primary key check(secret_hash ~ '^[a-f0-9]{64}$'),
  driver_id uuid not null references public.driver_profiles(user_id) on delete cascade,
  expires_at timestamptz not null, used_at timestamptz
);
create table public.nave_pin_devices (
  device_hash text primary key check(device_hash ~ '^[a-f0-9]{64}$'),
  driver_id uuid not null references public.driver_profiles(user_id) on delete cascade,
  salt text not null check(salt ~ '^[A-Za-z0-9_-]{43}$'),
  pin_hash text not null check(pin_hash ~ '^[a-f0-9]{64}$'),
  attempts integer not null default 0, version integer not null default 0,
  expires_at timestamptz not null, revoked_at timestamptz
);
alter table public.nave_device_invites enable row level security;
alter table public.nave_pin_devices enable row level security;
revoke all on public.nave_device_invites,public.nave_pin_devices from public,anon,authenticated;
grant select,insert,update,delete on public.nave_device_invites,public.nave_pin_devices to service_role;
create index nave_pin_devices_driver on public.nave_pin_devices(driver_id) where revoked_at is null;
create function public.nave_enroll_pin_device(p_invite text,p_device text,p_salt text,p_pin text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare d uuid;
begin
  select driver_id into d from public.nave_device_invites where secret_hash=p_invite
    and used_at is null and expires_at>clock_timestamp() for update;
  if not found then return false; end if;
  perform 1 from public.driver_profiles where user_id=d and status in ('pending','under_review','rejected','approved') for update;
  if not found then return false; end if;
  if not exists(select 1 from public.nave_device_invites where secret_hash=p_invite and expires_at>clock_timestamp()) then return false; end if;
  update public.nave_pin_devices set revoked_at=clock_timestamp() where driver_id=d and revoked_at is null;
  insert into public.nave_pin_devices(device_hash,driver_id,salt,pin_hash,expires_at)
    values(p_device,d,p_salt,p_pin,clock_timestamp()+interval '90 days');
  update public.nave_device_invites set used_at=clock_timestamp() where secret_hash=p_invite;
  return true;
end; $$;
create function public.nave_take_pin_attempt(p_device text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare d public.nave_pin_devices%rowtype;
begin
  select * into d from public.nave_pin_devices where device_hash=p_device and revoked_at is null
    and expires_at>clock_timestamp() for update;
  if not found then return null; end if;
  if d.attempts>=5 then return jsonb_build_object('status','locked'); end if;
  update public.nave_pin_devices set attempts=d.attempts+1, version=d.version+1 where device_hash=p_device;
  return jsonb_build_object('status','check','driver_id',d.driver_id,'salt',d.salt,'pin_hash',d.pin_hash,'version',d.version+1);
end; $$;
create function public.nave_clear_pin_attempts(p_device text,p_version integer)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
  update public.nave_pin_devices set attempts=0 where device_hash=p_device and version=p_version
    and revoked_at is null and expires_at>clock_timestamp();
  return found;
end; $$;
revoke all on function public.nave_enroll_pin_device(text,text,text,text),public.nave_take_pin_attempt(text),public.nave_clear_pin_attempts(text,integer)
  from public,anon,authenticated;
grant execute on function public.nave_enroll_pin_device(text,text,text,text),public.nave_take_pin_attempt(text),public.nave_clear_pin_attempts(text,integer)
  to service_role;
commit;
