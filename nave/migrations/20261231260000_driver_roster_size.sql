-- Teto configurável da frota mostrada na Central. Padrão: 30 vagas.
begin;

create table if not exists public.nave_ops_settings (
  singleton boolean primary key default true check (singleton),
  roster_size integer not null default 30 check (roster_size between 1 and 200),
  updated_at timestamptz not null default clock_timestamp(),
  updated_by uuid
);
insert into public.nave_ops_settings(singleton) values (true) on conflict do nothing;

alter table public.nave_ops_settings enable row level security;
revoke all on public.nave_ops_settings from public, anon, authenticated;
grant select, insert, update on public.nave_ops_settings to service_role;

commit;
