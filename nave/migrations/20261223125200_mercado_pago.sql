begin;
create table public.nave_mp_orders (
  ride_id uuid primary key references public.nave_wa_ride_requests(id),
  link_token uuid not null unique default gen_random_uuid(),
  external_reference text not null unique,
  amount_cents bigint not null check(amount_cents between 1 and 1000000),
  created_at timestamptz not null default clock_timestamp(),
  email_hash text,
  allow_card boolean not null default false,
  mp_order_id text unique, mp_user_id text, mp_app_id text, checkout_url text,
  status text not null default 'pending' check(status in ('pending','paid','review','canceled','expired','failed','refunded','charged_back')),
  provider_status_at timestamptz, payment_reference text unique
);
alter table public.nave_mp_orders enable row level security;
revoke all on public.nave_mp_orders from public,anon,authenticated;
grant select,insert,update on public.nave_mp_orders to service_role;
alter table public.nave_wa_payment_reconciliations add column payment_method text not null default 'PIX' check(payment_method in ('PIX','CARD'));
alter table public.nave_wa_payment_reconciliations add column provider text not null default 'manual' check(provider in ('manual','mercado_pago'));

create function public.nave_mp_get_payment_link(p_contact uuid,p_allow_card boolean,p_ride uuid default null)
returns table(link_token uuid,amount_cents bigint,st text)
language plpgsql security invoker set search_path='' as $$
declare r public.nave_wa_ride_requests%rowtype;
begin
  select * into r from public.nave_wa_ride_requests where passenger_contact_id=p_contact and (p_ride is null or id=p_ride)
   and quote_is_test_only is false and status in ('accepted','arriving','in_progress','completed')
   order by case when status='completed' then 1 else 0 end, updated_at desc limit 1 for update;
  if not found or r.fare_quote_cents is null or r.fare_quote_cents<1 then return; end if;
  if exists(select 1 from public.nave_wa_payment_reconciliations x where x.ride_id=r.id) then
    return query select null::uuid,r.fare_quote_cents,'paid'::text; return;
  end if;
  insert into public.nave_mp_orders(ride_id,external_reference,amount_cents,allow_card)
    values(r.id,'nave-ride-'||r.id,r.fare_quote_cents,p_allow_card) on conflict(ride_id) do nothing;
  return query select x.link_token,x.amount_cents,x.status from public.nave_mp_orders x where x.ride_id=r.id;
end; $$;

create function public.nave_mp_record_payment(p_order text,p_reference text,p_amount bigint,p_method text)
returns text language plpgsql security invoker set search_path='' as $$
declare x public.nave_mp_orders%rowtype; r public.nave_wa_ride_requests%rowtype; existing public.nave_wa_payment_reconciliations%rowtype; receipt text;
begin
  select * into x from public.nave_mp_orders where mp_order_id=p_order;
  if not found then return 'not_found'; end if;
  select * into r from public.nave_wa_ride_requests where id=x.ride_id for update;
  select * into x from public.nave_mp_orders where mp_order_id=p_order for update;
  if r.quote_is_test_only is not false or r.status not in ('accepted','arriving','in_progress','completed')
    or p_amount is distinct from x.amount_cents or p_amount is distinct from r.fare_quote_cents
    or p_reference is null or length(p_reference) not between 8 and 100
    or p_method not in ('PIX','CARD') or (p_method='CARD' and not x.allow_card) then
    update public.nave_mp_orders set status='review' where ride_id=x.ride_id;return 'review';
  end if;
  if x.status in ('review','refunded','charged_back','canceled','expired','failed') then return 'review'; end if;
  select * into existing from public.nave_wa_payment_reconciliations where ride_id=r.id;
  if found then
    if existing.pix_reference<>p_reference or existing.amount_cents<>p_amount or existing.payment_method<>p_method or existing.provider<>'mercado_pago' then
      update public.nave_mp_orders set status='review' where ride_id=x.ride_id; return 'review';
    end if;
  else
    -- Only the verified server-side GET of the provider may invoke this service-role function.
    insert into public.nave_wa_payment_reconciliations(ride_id,pix_reference,amount_cents,paid_at,reconciled_by,payment_method,provider)
      values(r.id,p_reference,p_amount,clock_timestamp(),'Mercado Pago confirmado via API',p_method,'mercado_pago')
      on conflict(pix_reference) do nothing;
    if not found then update public.nave_mp_orders set status='review' where ride_id=x.ride_id;return 'review'; end if;
  end if;
  update public.nave_mp_orders set status='paid',payment_reference=p_reference,provider_status_at=clock_timestamp() where ride_id=x.ride_id;
  receipt:=public.nave_generate_ride_receipt(r.id);
  return receipt;
end; $$;

revoke all on function public.nave_mp_get_payment_link(uuid,boolean,uuid), public.nave_mp_record_payment(text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.nave_mp_get_payment_link(uuid,boolean,uuid),public.nave_mp_record_payment(text,text,bigint,text) to service_role;
create or replace function public.nave_generate_ride_receipt(p_ride uuid)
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
  if p.provider='mercado_pago' and not exists(select 1 from public.nave_mp_orders m where m.ride_id=r.id and m.status='paid') then return 'pending_payment_review'; end if;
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
    'payment',jsonb_build_object('method',p.payment_method,'status','confirmed','amount_cents',p.amount_cents,'paid_at',p.paid_at)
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
    'Pagamento: '||case when p.payment_method='CARD' then 'Cartão' else 'PIX' end||case when p.provider='mercado_pago' then ' confirmado via Mercado Pago em ' else ' confirmado pela central em ' end||to_char(p.paid_at at time zone 'America/Sao_Paulo','DD/MM/YYYY HH24:MI:SS'), 'Trajeto GPS: registrado no recibo digital.');
  insert into public.nave_ride_receipts(ride_id,receipt_id,issued_at,payload,receipt_text)
    values(p_ride,rid,issued,doc,body) on conflict(ride_id) do nothing;
  return 'issued';
end; $$;


create or replace function public.nave_claim_receipt_delivery()
returns table(ride_id uuid, receipt_id uuid, phone_e164 text, payload jsonb, receipt_text text)
language sql security invoker set search_path='' as $$
  with due as (
    select x.ride_id from public.nave_ride_receipts x
      join public.nave_wa_ride_requests r on r.id=x.ride_id
      where x.delivery_state='pending' and r.status='completed' and r.quote_is_test_only is false
      and not exists(select 1 from public.nave_mp_orders mp where mp.ride_id=r.id and mp.status in ('review','refunded','charged_back','expired','canceled','failed'))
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


create or replace function public.nave_receipt_for_passenger(p_contact uuid)
returns table(ride_id uuid,receipt_id uuid,payload jsonb,receipt_text text)
language sql security invoker set search_path='' as $$
  select x.ride_id,x.receipt_id,x.payload,x.receipt_text
    from public.nave_ride_receipts x join public.nave_wa_ride_requests r on r.id=x.ride_id
    where r.passenger_contact_id=p_contact and r.status='completed' and r.quote_is_test_only is false
      and not exists(select 1 from public.nave_mp_orders mp where mp.ride_id=r.id and mp.status in ('review','refunded','charged_back','expired','canceled','failed'))
      and r.id=(select latest.id from public.nave_wa_ride_requests latest
        where latest.passenger_contact_id=p_contact and latest.status='completed' and latest.quote_is_test_only is false
        order by latest.updated_at desc limit 1)
    limit 1;
$$;

commit;
