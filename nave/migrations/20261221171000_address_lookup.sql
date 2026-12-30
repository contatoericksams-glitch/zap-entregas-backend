begin;

alter table public.nave_wa_conversation_states
  add column if not exists address_attempts integer not null default 0,
  add column if not exists address_options jsonb;

-- Only aggregate counts; no phone, message, house number, or coordinates.
create table if not exists public.nave_address_search_failures (
  day date not null,
  city text not null check (city in ('Toledo','Ouro Verde do Oeste','Novo Sobradinho')),
  phase text not null check (phase in ('pickup','destination')),
  reason text not null check (reason in ('number_unverified','route_point_unverified','no_number_match','no_place_match')),
  attempts bigint not null default 0,
  primary key (day,city,phase,reason)
);
alter table public.nave_address_search_failures enable row level security;
revoke all on public.nave_address_search_failures from public, anon, authenticated;
grant select, insert, update on public.nave_address_search_failures to service_role;

create or replace function public.nave_record_address_search_failure(p_city text,p_phase text,p_reason text)
returns void language sql security invoker set search_path = '' as $$
  insert into public.nave_address_search_failures (day,city,phase,reason,attempts)
  values ((now() at time zone 'America/Sao_Paulo')::date,p_city,p_phase,p_reason,1)
  on conflict (day,city,phase,reason) do update
    set attempts = public.nave_address_search_failures.attempts + 1;
$$;
revoke all on function public.nave_record_address_search_failure(text,text,text) from public, anon, authenticated;
grant execute on function public.nave_record_address_search_failure(text,text,text) to service_role;

commit;
