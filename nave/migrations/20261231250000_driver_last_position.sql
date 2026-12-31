-- Última posição conhecida do motorista para a Central. Não altera o GPS da corrida.
begin;

create table if not exists public.nave_driver_last_position (
  driver_id uuid primary key references public.driver_profiles(user_id) on delete cascade,
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  accuracy_m real not null check (accuracy_m between 0 and 80),
  sampled_at timestamptz not null default clock_timestamp()
);

alter table public.nave_driver_last_position enable row level security;
revoke all on public.nave_driver_last_position from public, anon, authenticated;
grant select, insert, update, delete on public.nave_driver_last_position to service_role;

commit;
