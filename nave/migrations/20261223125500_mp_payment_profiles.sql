begin;
create table public.nave_payment_profiles (
  contact_id uuid primary key references public.nave_wa_contacts(id) on delete cascade,
  email_encrypted text not null,
  consented_at timestamptz not null default clock_timestamp()
);
alter table public.nave_payment_profiles enable row level security;
revoke all on public.nave_payment_profiles from public,anon,authenticated;
grant select,insert,update,delete on public.nave_payment_profiles to service_role;
commit;
