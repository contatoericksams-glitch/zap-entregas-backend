begin;
-- Payment is recorded by the central office after checking the actual bank credit.
create table public.nave_wa_payment_reconciliations (
  ride_id uuid primary key references public.nave_wa_ride_requests(id),
  pix_reference text not null unique check(length(pix_reference) between 8 and 100),
  amount_cents bigint not null check(amount_cents>0),
  paid_at timestamptz not null,
  reconciled_at timestamptz not null default clock_timestamp(),
  reconciled_by text not null check(length(reconciled_by) between 3 and 150)
);
create table public.nave_ride_receipts (
  ride_id uuid primary key references public.nave_wa_ride_requests(id),
  receipt_id uuid not null unique default gen_random_uuid(),
  issued_at timestamptz not null default clock_timestamp(),
  payload jsonb not null,
  receipt_text text not null,
  delivery_state text not null default 'pending' check(delivery_state in ('pending','attempted','accepted','uncertain')),
  delivery_attempted_at timestamptz, meta_message_id text
);
alter table public.nave_wa_payment_reconciliations enable row level security;
alter table public.nave_ride_receipts enable row level security;
revoke all on public.nave_wa_payment_reconciliations,public.nave_ride_receipts from public,anon,authenticated;
grant select,insert on public.nave_wa_payment_reconciliations,public.nave_ride_receipts to service_role;

grant update(delivery_state,delivery_attempted_at,meta_message_id) on public.nave_ride_receipts to service_role;

create function public.nave_generate_ride_receipt(p_ride uuid)
returns text language plpgsql security invoker set search_path='' as $$
declare
  r public.nave_wa_ride_requests%rowtype;
  s public.nave_trip_summary%rowtype;
  p public.nave_wa_payment_reconciliations%rowtype;
  v public.vehicles%rowtype;
  driver_name text; points jsonb; base_cents integer:=350;
  quote_numerator bigint; distance_numerator bigint; duration_numerator bigint;
  rid uuid; issued timestamptz; doc jsonb; body text;
begin
  select * into r from public.nave_wa_ride_requests where id=p_ride and quote_is_test_only is false for update;
  if not found then return 'invalid_ride'; end if;
  if exists(select 1 from public.nave_ride_receipts where ride_id=p_ride) then return 'issued'; end if;
  if r.status <> 'completed' then return 'pending_completion'; end if;
  select * into p from public.nave_wa_payment_reconciliations where ride_id=p_ride;
  if not found then return 'pending_payment'; end if;
  if p.amount_cents is distinct from r.fare_quote_cents then return 'payment_mismatch'; end if;
  select * into s from public.nave_trip_summary where ride_id=p_ride;
  if not found or s.ended_at is null or s.gps_incomplete is distinct from false or s.observed_m is null or s.samples<2 then
    return 'pending_gps';
  end if;
  if r.pickup_label is null or r.destination_label is null or r.route_distance_m is null or r.route_duration_s is null then
    return 'pending_details';
  end if;
  select * into v from public.vehicles where id=r.accepted_vehicle_id and driver_id=r.accepted_driver_id;
  if not found or nullif(btrim(v.plate),'') is null or nullif(btrim(v.make),'') is null or nullif(btrim(v.model),'') is null then return 'pending_vehicle'; end if;
  select nullif(btrim(display_name),'') into driver_name from public.user_profiles where user_id=r.accepted_driver_id;
  if driver_name is null then return 'pending_driver'; end if;
  -- Reconstruct only the exact tariff formula of the currently published Primeira Classe quotation.
  distance_numerator:=165::bigint*r.route_distance_m*3;
  duration_numerator:=20::bigint*r.route_duration_s*50;
  quote_numerator:=base_cents*3000+distance_numerator+duration_numerator;
  if (quote_numerator+1500)/3000 <> r.fare_quote_cents then return 'pending_tariff_review'; end if;
  select jsonb_agg(jsonb_build_object('at',sampled_at,'lat',lat,'lng',lng,'accuracy_m',accuracy_m) order by sampled_at)
    into points from public.nave_trip_gps where ride_id=p_ride;
  if points is null or jsonb_array_length(points)<>s.samples then return 'pending_gps'; end if;
  rid:=gen_random_uuid(); issued:=clock_timestamp();
  doc:=jsonb_build_object(
    'receipt_id',rid,'ride_id',p_ride,'issued_at',issued,'service','NAVE Mobilidade','category','Primeira Classe',
    'pickup',r.pickup_label,'destination',r.destination_label,'driver',driver_name,
    'vehicle',concat_ws(' ',v.make,v.model),'plate',v.plate,
    'started_at',s.started_at,'ended_at',s.ended_at,'observed_distance_m',s.observed_m,
    'duration_seconds',round(extract(epoch from s.ended_at-s.started_at)),
    'gps_points',points,
    'fare',jsonb_build_object('base_cents',base_cents,'per_km_cents',165,'per_minute_cents',20,
       'quoted_distance_m',r.route_distance_m,'quoted_duration_s',r.route_duration_s,
       'distance_component_cents',round(distance_numerator::numeric/3000,4),
       'time_component_cents',round(duration_numerator::numeric/3000,4),
       'total_cents',r.fare_quote_cents,'rounding','total rounded once'),
    'payment',jsonb_build_object('method','PIX','status','confirmed','amount_cents',p.amount_cents,'paid_at',p.paid_at)
  );
  body:=concat_ws(E'\n','NAVE MOBILIDADE | RECIBO DE CORRIDA','Primeira Classe',
    'Recibo: '||rid,'Embarque: '||r.pickup_label,'Destino: '||r.destination_label,
    'Motorista: '||driver_name,'Veículo: '||concat_ws(' ',v.make,v.model)||' | Placa: '||v.plate,
    'Início: '||to_char(s.started_at at time zone 'America/Sao_Paulo','DD/MM/YYYY HH24:MI:SS'),
    'Fim: '||to_char(s.ended_at at time zone 'America/Sao_Paulo','DD/MM/YYYY HH24:MI:SS'),
    'Distância registrada: '||replace(to_char(s.observed_m::numeric/1000,'FM999990.00'),'.',',')||' km',
    'Duração: '||round(extract(epoch from s.ended_at-s.started_at)/60,1)||' min',
    'Tarifa base: R$ 3,50 | R$ 1,65/km | R$ 0,20/min',
    'Cotação: '||r.route_distance_m||' m / '||r.route_duration_s||' s (arredondamento no total)',
    'Total pago: R$ '||replace(to_char(p.amount_cents::numeric/100,'FM999999990.00'),'.',','),
    'Componentes da cotação: base R$ 3,50; distância R$ '||replace(to_char(distance_numerator::numeric/300000,'FM999990.0000'),'.',',')||'; tempo R$ '||replace(to_char(duration_numerator::numeric/300000,'FM999990.0000'),'.',','),
    'Pagamento: PIX confirmado pela central em '||to_char(p.paid_at at time zone 'America/Sao_Paulo','DD/MM/YYYY HH24:MI:SS'), 'Trajeto GPS: registrado no recibo digital.');
  insert into public.nave_ride_receipts(ride_id,receipt_id,issued_at,payload,receipt_text)
    values(p_ride,rid,issued,doc,body) on conflict(ride_id) do nothing;
  return 'issued';
end; $$;

create function public.nave_reconcile_ride_pix(p_ride uuid,p_reference text,p_amount bigint,p_paid_at timestamptz,p_operator text)
returns text language plpgsql security invoker set search_path='' as $$
declare r public.nave_wa_ride_requests%rowtype; existing public.nave_wa_payment_reconciliations%rowtype;
begin
  select * into r from public.nave_wa_ride_requests where id=p_ride and quote_is_test_only is false for update;
  if not found or r.status not in ('accepted','arriving','in_progress','completed') then return 'invalid_ride'; end if;
  if p_amount is null or p_amount<=0 or p_amount is distinct from r.fare_quote_cents or p_paid_at is null
     or p_paid_at>clock_timestamp() or p_paid_at<r.accepted_at
     or p_reference is null or length(btrim(p_reference)) not between 8 and 100
     or p_operator is null or length(btrim(p_operator)) not between 3 and 150 then return 'invalid_payment'; end if;
  select * into existing from public.nave_wa_payment_reconciliations where ride_id=p_ride;
  if found then
    if existing.pix_reference<>btrim(p_reference) or existing.amount_cents<>p_amount then return 'already_reconciled'; end if;
  else
    insert into public.nave_wa_payment_reconciliations(ride_id,pix_reference,amount_cents,paid_at,reconciled_by)
     values(p_ride,btrim(p_reference),p_amount,p_paid_at,btrim(p_operator)) on conflict(pix_reference) do nothing;
    if not found then return 'reference_already_used'; end if;
  end if;
  return public.nave_generate_ride_receipt(p_ride);
end; $$;

create function public.nave_receipt_after_completion() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if new.status='completed' and old.status is distinct from new.status and new.quote_is_test_only is false then
    perform public.nave_generate_ride_receipt(new.id);
  end if;
  return new;
end; $$;
-- PostgreSQL runs triggers of the same event alphabetically: summary precedes receipt.
create trigger zz_nave_receipt_after_completion after update of status on public.nave_wa_ride_requests
for each row execute function public.nave_receipt_after_completion();
revoke all on function public.nave_generate_ride_receipt(uuid),public.nave_reconcile_ride_pix(uuid,text,bigint,timestamptz,text),
  public.nave_receipt_after_completion() from public,anon,authenticated;
grant execute on function public.nave_generate_ride_receipt(uuid),public.nave_reconcile_ride_pix(uuid,text,bigint,timestamptz,text),
  public.nave_receipt_after_completion() to service_role;

-- Only auto-send in the verified recent customer-service window. Claim once: a lost
-- HTTP response must never cause a repeated automatic receipt. A customer can request another copy.
create function public.nave_claim_receipt_delivery()
returns table(ride_id uuid, receipt_id uuid, phone_e164 text, payload jsonb, receipt_text text)
language sql security invoker set search_path='' as $$
  with due as (
    select x.ride_id from public.nave_ride_receipts x
      join public.nave_wa_ride_requests r on r.id=x.ride_id
      where x.delivery_state='pending' and r.status='completed' and r.quote_is_test_only is false
      and exists(select 1 from public.nave_wa_message_events m where m.contact_id=r.passenger_contact_id
        and m.direction='incoming' and m.received_at>clock_timestamp()-interval '23 hours')
      order by x.issued_at limit 1 for update of x skip locked
  ), claimed as (
    update public.nave_ride_receipts x set delivery_state='attempted',delivery_attempted_at=clock_timestamp()
      from due where x.ride_id=due.ride_id returning x.*
  )
  select x.ride_id,x.receipt_id,c.phone_e164,x.payload,x.receipt_text
    from claimed x join public.nave_wa_ride_requests r on r.id=x.ride_id
    join public.nave_wa_contacts c on c.id=r.passenger_contact_id;
$$;

create function public.nave_receipt_for_passenger(p_contact uuid)
returns table(ride_id uuid,receipt_id uuid,payload jsonb,receipt_text text)
language sql security invoker set search_path='' as $$
  select x.ride_id,x.receipt_id,x.payload,x.receipt_text
    from public.nave_ride_receipts x join public.nave_wa_ride_requests r on r.id=x.ride_id
    where r.passenger_contact_id=p_contact and r.status='completed' and r.quote_is_test_only is false
      and r.id=(select latest.id from public.nave_wa_ride_requests latest
        where latest.passenger_contact_id=p_contact and latest.status='completed' and latest.quote_is_test_only is false
        order by latest.updated_at desc limit 1)
    limit 1;
$$;
revoke all on function public.nave_claim_receipt_delivery(),public.nave_receipt_for_passenger(uuid) from public,anon,authenticated;
grant execute on function public.nave_claim_receipt_delivery(),public.nave_receipt_for_passenger(uuid) to service_role;
commit;
