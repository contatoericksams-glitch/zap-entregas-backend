-- Permite despacho comercial de cotação WhatsApp confirmada por Place ID do Google.
-- Não grava coordenada do Google. Exige distância e duração já usadas na tarifa,
-- rótulos dos dois pontos e janela comercial ainda válida.
-- Aplicar no Supabase da NAVE antes de ligar NAVE_COMMERCIAL_DISPATCH.
-- Não executar a partir deste repositório contra produção.

begin;

create or replace function public.nave_dispatch_commercial(p_contact uuid, p_ride uuid)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r public.nave_wa_ride_requests%rowtype;
  deadline timestamptz;
  offered integer;
  pickup_ready boolean;
  destination_ready boolean;
begin
  perform 1 from public.nave_wa_contacts where id = p_contact for update;
  if not found then return 'invalid'; end if;

  select * into r
    from public.nave_wa_ride_requests
   where id = p_ride and passenger_contact_id = p_contact
   for update;
  if not found then return 'invalid'; end if;
  if r.quote_is_test_only is false then return 'already'; end if;

  pickup_ready := (r.pickup_lat is not null and r.pickup_lng is not null)
    or (r.pickup_google_confirmed_id is not null
        and r.pickup_google_place_id is not null
        and r.pickup_google_confirmed_id = r.pickup_google_place_id);
  destination_ready := (r.destination_lat is not null and r.destination_lng is not null)
    or (r.destination_google_confirmed_id is not null
        and r.destination_google_place_id is not null
        and r.destination_google_confirmed_id = r.destination_google_place_id);

  if r.status <> 'draft'
     or r.commercial_quote_until is null
     or r.commercial_quote_until <= clock_timestamp()
     or r.pickup_confirmed_at is null
     or r.destination_confirmed_at is null
     or r.fare_quote_cents is null
     or r.route_distance_m is null
     or r.route_duration_s is null
     or nullif(btrim(r.pickup_label), '') is null
     or nullif(btrim(r.destination_label), '') is null
     or not pickup_ready
     or not destination_ready then
    return 'invalid';
  end if;

  if exists (
    select 1 from public.nave_wa_ride_requests
     where passenger_contact_id = p_contact
       and quote_is_test_only is false
       and status in ('dispatching', 'accepted', 'arriving', 'in_progress')
  ) then
    return 'active';
  end if;

  deadline := clock_timestamp() + interval '2 minutes';
  insert into public.nave_wa_driver_offers (ride_request_id, driver_id, status, expires_at)
  select p_ride, d.user_id, 'pending', deadline
    from public.nave_driver_presence a
    join public.driver_profiles d on d.user_id = a.driver_id
    join public.vehicles v on a.vehicle_id = v.id and v.driver_id = d.user_id
   where a.available_until > clock_timestamp()
     and d.status = 'approved'
     and d.ear_verified
     and d.background_check_verified
     and v.status = 'approved'
     and not exists (
       select 1 from public.nave_wa_ride_requests busy
        where busy.accepted_driver_id = d.user_id
          and busy.quote_is_test_only is false
          and busy.status in ('accepted', 'arriving', 'in_progress')
     )
  on conflict (ride_request_id, driver_id) do nothing;

  get diagnostics offered = row_count;
  if offered = 0 then return 'no_driver'; end if;

  update public.nave_wa_ride_requests
     set quote_is_test_only = false,
         status = 'dispatching',
         commercial_offer_until = deadline,
         updated_at = clock_timestamp()
   where id = p_ride;
  return 'sent';
end;
$$;

revoke all on function public.nave_dispatch_commercial(uuid, uuid) from public, anon, authenticated;
grant execute on function public.nave_dispatch_commercial(uuid, uuid) to service_role;

commit;
