-- Número sequencial da corrida para a Central. Não altera tarifa nem pagamento.
begin;

alter table public.nave_wa_ride_requests add column if not exists ride_number bigint;
create sequence if not exists public.nave_ride_number_seq;
update public.nave_wa_ride_requests
  set ride_number = nextval('public.nave_ride_number_seq')
  where ride_number is null and quote_is_test_only is false;
alter table public.nave_wa_ride_requests alter column ride_number set default nextval('public.nave_ride_number_seq');
create unique index if not exists nave_wa_ride_requests_ride_number
  on public.nave_wa_ride_requests(ride_number) where ride_number is not null;

commit;
