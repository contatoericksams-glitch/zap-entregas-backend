begin;
alter table public.nave_wa_ride_requests add column requested_payment_method text check(requested_payment_method in ('PIX','CARD'));
alter table public.nave_wa_ride_requests add constraint nave_commercial_payment_method_required check(quote_is_test_only is not false or requested_payment_method is not null);
alter table public.nave_mp_orders add column payment_choice text check(payment_choice in ('PIX','CARD'));
alter table public.nave_mp_orders add constraint nave_mp_payment_choice_required check(payment_choice is not null);
-- All new commercial requests require a selected online method. No direct driver Pix.
create function public.nave_dispatch_prepaid(p_contact uuid,p_ride uuid,p_method text)
returns text language plpgsql security invoker set search_path='' as $$
declare r public.nave_wa_ride_requests%rowtype;
begin
  if p_method is null or p_method not in ('PIX','CARD') then return 'invalid'; end if;
  perform 1 from public.nave_wa_contacts where id=p_contact for update;
  if not found then return 'invalid'; end if;
  select * into r from public.nave_wa_ride_requests where id=p_ride and passenger_contact_id=p_contact for update;
  if not found then return 'invalid'; end if;
  if r.quote_is_test_only is false then return 'already'; end if;
  if r.status<>'draft' then return 'invalid'; end if;
  update public.nave_wa_ride_requests set requested_payment_method=p_method where id=p_ride and quote_is_test_only is true;
  return public.nave_dispatch_commercial(p_contact,p_ride);
end; $$;

create function public.nave_prepaid_confirmed(p_ride uuid)
returns boolean language sql security invoker set search_path='' as $$
  select exists(select 1 from public.nave_wa_ride_requests r
    join public.nave_mp_orders m on m.ride_id=r.id and m.status='paid'
    join public.nave_wa_payment_reconciliations p on p.ride_id=r.id and p.provider='mercado_pago'
    where r.id=p_ride and r.quote_is_test_only is false and p.amount_cents=r.fare_quote_cents
      and p.payment_method=r.requested_payment_method and p.payment_method=m.payment_choice
      and p.pix_reference=m.payment_reference and m.amount_cents=p.amount_cents);
$$;

-- Atomically claim creation against the ride lock. A reserve may only expire if
-- no order creation is in flight or the provider confirms a terminal unpaid state.
create function public.nave_mp_claim_checkout(p_token uuid,p_hash text)
returns setof public.nave_mp_orders language plpgsql security invoker set search_path='' as $$
declare r public.nave_wa_ride_requests%rowtype; m public.nave_mp_orders%rowtype;
begin
  select * into m from public.nave_mp_orders where link_token=p_token;
  if not found then return; end if;
  select * into r from public.nave_wa_ride_requests where id=m.ride_id for update;
  if not found or r.quote_is_test_only is not false or r.status<>'accepted' or r.fare_quote_cents<>m.amount_cents
    or r.requested_payment_method is distinct from m.payment_choice then return; end if;
  select * into m from public.nave_mp_orders where link_token=p_token for update;
  if m.status<>'pending' or m.mp_order_id is not null or length(p_hash)<>64 or
    (m.email_hash is not null and m.email_hash<>p_hash) then return; end if;
  if exists(select 1 from public.nave_wa_payment_reconciliations p where p.ride_id=r.id) then return; end if;
  if m.email_hash is null and r.accepted_at<clock_timestamp()-interval '10 minutes' then return; end if;
  update public.nave_mp_orders set email_hash=p_hash where ride_id=m.ride_id returning * into m;
  return next m;
end; $$;

revoke all on function public.nave_dispatch_prepaid(uuid,uuid,text),public.nave_prepaid_confirmed(uuid),public.nave_mp_claim_checkout(uuid,text) from public,anon,authenticated;
grant execute on function public.nave_dispatch_prepaid(uuid,uuid,text),public.nave_prepaid_confirmed(uuid),public.nave_mp_claim_checkout(uuid,text) to service_role;

alter table public.nave_commercial_notices drop constraint if exists nave_commercial_notices_kind_check;
alter table public.nave_commercial_notices add constraint nave_commercial_notices_kind_check check(kind in ('accepted','arriving','expired','payment_confirmed'));
CREATE OR REPLACE FUNCTION public.nave_advance_commercial(p_ride uuid, p_driver uuid, p_next text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare r public.nave_wa_ride_requests%rowtype;
begin
  select * into r from public.nave_wa_ride_requests where id=p_ride and accepted_driver_id=p_driver
    and quote_is_test_only is false for update;
  if not found then return false; end if;
  perform 1 from public.driver_profiles where user_id=p_driver and status='approved' and ear_verified
    and background_check_verified for update;
  if not found then return false; end if;
  perform 1 from public.vehicles where id=r.accepted_vehicle_id and driver_id=p_driver and status='approved' for update;
  if not found then return false; end if;
  if p_next in ('arriving','in_progress') and not public.nave_prepaid_confirmed(p_ride) then return false; end if;
  if r.status=p_next then return p_next in ('arriving','in_progress','completed'); end if;
  if not ((r.status='accepted' and p_next='arriving') or (r.status='arriving' and p_next='in_progress')
      or (r.status='in_progress' and p_next='completed')) then return false; end if;
  update public.nave_wa_ride_requests set status=p_next,updated_at=clock_timestamp() where id=p_ride;
  return true;
end; $function$
;
create or replace function public.nave_mp_get_payment_link(p_contact uuid,p_allow_card boolean,p_ride uuid default null)
returns table(link_token uuid,amount_cents bigint,st text)
language plpgsql security invoker set search_path='' as $$
declare r public.nave_wa_ride_requests%rowtype;
begin
  select * into r from public.nave_wa_ride_requests where passenger_contact_id=p_contact and (p_ride is null or id=p_ride)
   and quote_is_test_only is false and status in ('accepted','arriving','in_progress','completed')
   order by case when status='completed' then 1 else 0 end, updated_at desc limit 1 for update;
  if not found or r.fare_quote_cents is null or r.fare_quote_cents<1 then return; end if;
  if public.nave_prepaid_confirmed(r.id) then
    return query select null::uuid,r.fare_quote_cents,'paid'::text; return;
  end if;
  if r.status<>'accepted' or r.requested_payment_method not in ('PIX','CARD') then return; end if;
  if r.requested_payment_method='CARD' and not p_allow_card then return; end if;
  if exists(select 1 from public.nave_wa_payment_reconciliations x where x.ride_id=r.id) then
    return query select null::uuid,r.fare_quote_cents,'review'::text; return;
  end if;
  if r.accepted_at<clock_timestamp()-interval '10 minutes' and not exists(select 1 from public.nave_mp_orders x where x.ride_id=r.id and x.email_hash is not null) then return; end if;
  insert into public.nave_mp_orders(ride_id,external_reference,amount_cents,allow_card,payment_choice)
    values(r.id,'nave-ride-'||r.id,r.fare_quote_cents,p_allow_card,r.requested_payment_method) on conflict(ride_id) do nothing;
  return query select x.link_token,x.amount_cents,x.status from public.nave_mp_orders x where x.ride_id=r.id;
end; $$;


create or replace function public.nave_mp_record_payment(p_order text,p_reference text,p_amount bigint,p_method text)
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
    or p_method not in ('PIX','CARD') or p_method is distinct from x.payment_choice or p_method is distinct from r.requested_payment_method or (p_method='CARD' and not x.allow_card) then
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
  insert into public.nave_commercial_notices(ride_id,kind) values(r.id,'payment_confirmed') on conflict do nothing;
  receipt:=public.nave_generate_ride_receipt(r.id);
  return receipt;
end; $$;


CREATE OR REPLACE FUNCTION public.nave_take_commercial_notices()
 RETURNS TABLE(notice_id uuid, ride_id uuid, kind text, lease timestamp with time zone)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  with expired as (
    select id from public.nave_wa_ride_requests where status='dispatching' and quote_is_test_only is false
      and commercial_offer_until<=clock_timestamp() limit 50 for update skip locked
  ), closed as (
    update public.nave_wa_ride_requests r set status='expired',updated_at=clock_timestamp()
      from expired e where r.id=e.id returning r.id
  )
  update public.nave_wa_driver_offers o set status='expired',responded_at=clock_timestamp()
    from closed c where o.ride_request_id=c.id and o.status='pending';

  -- Safe expiry: no submitted checkout, or provider-confirmed terminal unpaid order.
  with due_unpaid as (
    select r.id from public.nave_wa_ride_requests r where r.status='accepted' and r.quote_is_test_only is false
      and not exists(select 1 from public.nave_wa_payment_reconciliations p where p.ride_id=r.id)
      and ((r.accepted_at<=clock_timestamp()-interval '10 minutes' and
        not exists(select 1 from public.nave_mp_orders x where x.ride_id=r.id and (x.email_hash is not null or x.mp_order_id is not null)))
        or exists(select 1 from public.nave_mp_orders x where x.ride_id=r.id and x.status in ('expired','canceled','failed')))
      limit 50 for update of r skip locked
  )
  update public.nave_wa_ride_requests r set status='expired',cancellation_reason='Pagamento não confirmado no prazo',updated_at=clock_timestamp()
    from due_unpaid d where r.id=d.id;
  return query with due as (
    select n.id from public.nave_commercial_notices n
      where n.delivered_at is null and (n.leased_until is null or n.leased_until<clock_timestamp())
      and n.created_at>clock_timestamp()-interval '15 minutes' and n.attempts<4
      and (n.kind not in ('arriving','payment_confirmed') or not exists (select 1 from public.nave_commercial_notices earlier
          where earlier.ride_id=n.ride_id and earlier.kind='accepted' and earlier.delivered_at is null))
      order by n.created_at limit 4 for update skip locked
  )
  update public.nave_commercial_notices n set leased_until=clock_timestamp()+interval '90 seconds',attempts=n.attempts+1
    from due where n.id=due.id returning n.id,n.ride_id,n.kind,n.leased_until;
end; $function$
;
create or replace function public.nave_reconcile_ride_pix(p_ride uuid,p_reference text,p_amount bigint,p_paid_at timestamptz,p_operator text)
returns text language plpgsql security invoker set search_path='' as $$
declare r public.nave_wa_ride_requests%rowtype; existing public.nave_wa_payment_reconciliations%rowtype;
begin
  select * into r from public.nave_wa_ride_requests where id=p_ride and quote_is_test_only is false for update;
  if not found or r.status not in ('accepted','arriving','in_progress','completed') then return 'invalid_ride'; end if;
  if r.requested_payment_method is not null then return 'online_payment_required'; end if;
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


commit;
