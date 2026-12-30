-- CPF used only as a login identifier, not as proof of identity.
-- Keep the original browser-bound PIN and its existing attempt limit.
create table public.nave_driver_cpf_login (
  driver_id uuid primary key references public.driver_profiles(user_id) on delete cascade,
  cpf_digest text not null check (cpf_digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
alter table public.nave_driver_cpf_login enable row level security;
revoke all on public.nave_driver_cpf_login from public, anon, authenticated;
grant select, insert on public.nave_driver_cpf_login to service_role;

create function public.nave_match_driver_cpf(p_device text, p_version integer, p_cpf_digest text)
returns boolean
language plpgsql set search_path to ''
as $function$
declare d public.nave_pin_devices%rowtype;
declare stored text;
begin
  if p_cpf_digest is null or p_cpf_digest !~ '^[0-9a-f]{64}$' then return false; end if;
  select * into d from public.nave_pin_devices
    where device_hash=p_device and version=p_version
      and revoked_at is null and expires_at>clock_timestamp() for update;
  if not found or d.attempts < 1 or d.attempts > 5 then return false; end if;
  -- The backend calls this only after verifying the existing PIN and identity.
  insert into public.nave_driver_cpf_login(driver_id,cpf_digest)
    values(d.driver_id,p_cpf_digest) on conflict(driver_id) do nothing;
  select cpf_digest into stored from public.nave_driver_cpf_login where driver_id=d.driver_id;
  if stored is distinct from p_cpf_digest then return false; end if;
  update public.nave_pin_devices set attempts=0 where device_hash=p_device and version=p_version;
  return found;
end;
$function$;
revoke all on function public.nave_match_driver_cpf(text,integer,text) from public, anon, authenticated;
grant execute on function public.nave_match_driver_cpf(text,integer,text) to service_role;
