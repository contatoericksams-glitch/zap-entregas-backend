begin;
-- Shared durable claim for the automatic outbox and explicit RECIBO requests.
-- Existing receipt documents, payment fields and GPS summary rules are unchanged.
alter table public.nave_ride_receipts drop constraint nave_ride_receipts_delivery_state_check;
alter table public.nave_ride_receipts add constraint nave_ride_receipts_delivery_state_check
  check(delivery_state in ('pending','attempted','accepted','sent','delivered','read','failed','uncertain'));
create table public.nave_receipt_delivery_attempts (
  id uuid primary key default gen_random_uuid(),
  ride_id uuid not null references public.nave_ride_receipts(ride_id),
  source text not null check(source in ('automatic','request')),
  request_message_id text unique,
  started_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  state text not null default 'attempted' check(state in ('attempted','accepted','sent','delivered','read','failed','uncertain')),
  meta_message_id text unique,
  check((source='request')=(request_message_id is not null))
);
create index nave_receipt_attempts_ride_idx on public.nave_receipt_delivery_attempts(ride_id);
alter table public.nave_receipt_delivery_attempts enable row level security;
revoke all on public.nave_receipt_delivery_attempts from public,anon,authenticated;
grant select,insert,update(state,meta_message_id,updated_at) on public.nave_receipt_delivery_attempts to service_role;
alter table public.nave_ride_receipts add column delivery_attempt_id uuid references public.nave_receipt_delivery_attempts(id);
grant update(delivery_attempt_id) on public.nave_ride_receipts to service_role;

create function public.nave_claim_receipt_delivery_v2(p_contact uuid default null,p_request_id text default null)
returns table(ride_id uuid,receipt_id uuid,phone_e164 text,payload jsonb,receipt_text text,attempt_id uuid)
language plpgsql security invoker set search_path='' as $$
declare candidate public.nave_ride_receipts%rowtype; attempt uuid;
begin
  if (p_contact is null) is distinct from (p_request_id is null) then return; end if;
  if p_contact is not null and (length(p_request_id)>250 or length(p_request_id)=0 or not exists(
    select 1 from public.nave_wa_message_events m where m.contact_id=p_contact
      and m.meta_message_id=p_request_id and m.direction='incoming'
      and m.received_at>clock_timestamp()-interval '23 hours'
  )) then return; end if;
  select x.* into candidate from public.nave_ride_receipts x
    join public.nave_wa_ride_requests r on r.id=x.ride_id
    where r.status='completed' and r.quote_is_test_only is false
      and not exists(select 1 from public.nave_mp_orders mp where mp.ride_id=r.id
        and mp.status in ('review','refunded','charged_back','expired','canceled','failed'))
      and exists(select 1 from public.nave_wa_contacts c where c.id=r.passenger_contact_id
        and c.phone_e164 ~ '^[+][1-9][0-9]{7,14}$')
      and exists(select 1 from public.nave_wa_message_events m where m.contact_id=r.passenger_contact_id
        and m.direction='incoming' and m.received_at>clock_timestamp()-interval '23 hours')
      and ((p_contact is null and x.delivery_state='pending')
       or (p_contact is not null and r.passenger_contact_id=p_contact
          and (x.delivery_state='pending' or (x.delivery_state in ('delivered','read','failed')
            and x.delivery_attempted_at<clock_timestamp()-interval '60 seconds'))
          and r.id=(select latest.id from public.nave_wa_ride_requests latest
             where latest.passenger_contact_id=p_contact and latest.status='completed' and latest.quote_is_test_only is false
             order by latest.updated_at desc,latest.id desc limit 1)))
    order by x.issued_at limit 1 for update of x skip locked;
  if not found then return; end if;
  insert into public.nave_receipt_delivery_attempts(ride_id,source,request_message_id)
    values(candidate.ride_id,case when p_contact is null then 'automatic' else 'request' end,p_request_id)
    on conflict(request_message_id) do nothing returning id into attempt;
  if attempt is null then return; end if;
  update public.nave_ride_receipts x set delivery_state='attempted',delivery_attempted_at=clock_timestamp(),
    delivery_attempt_id=attempt,meta_message_id=null where x.ride_id=candidate.ride_id;
  return query select x.ride_id,x.receipt_id,c.phone_e164,x.payload,x.receipt_text,attempt
    from public.nave_ride_receipts x join public.nave_wa_ride_requests r on r.id=x.ride_id
    join public.nave_wa_contacts c on c.id=r.passenger_contact_id where x.ride_id=candidate.ride_id;
end; $$;

-- The same state transition applies to synchronous API acceptance and signed status
-- webhooks. A callback can claim its WAMID before the POST response returns.
create function public.nave_update_receipt_delivery(p_attempt uuid,p_message text,p_state text,p_recipient text,p_webhook boolean)
returns boolean language plpgsql security invoker set search_path='' as $$
declare ride uuid; resolved uuid; a public.nave_receipt_delivery_attempts%rowtype; next_state text;
begin
  if p_webhook is null then return false; end if;
  if p_message is not null and length(p_message) not between 1 and 250 then return false; end if;
  if p_webhook then
    if p_message is null or p_recipient is null or p_recipient !~ '^[+][1-9][0-9]{7,14}$'
      or p_state is null or p_state not in ('sent','delivered','read','failed') then return false; end if;
  elsif p_attempt is null or p_state is null or p_state not in ('accepted','failed','uncertain')
    or (p_state='accepted' and p_message is null) then return false; end if;
  select t.ride_id,t.id into ride,resolved from public.nave_receipt_delivery_attempts t
    where (p_attempt is not null and t.id=p_attempt) or (p_attempt is null and t.meta_message_id=p_message);
  if not found then return false; end if;
  -- All writers use the same lock order as claim. Old callbacks cannot change
  -- the currently selected delivery attempt on the receipt.
  perform 1 from public.nave_ride_receipts x where x.ride_id=ride for update;
  select * into a from public.nave_receipt_delivery_attempts t where t.id=resolved for update;
  if not found then return false; end if;
  if p_webhook and not exists(select 1 from public.nave_wa_ride_requests r
    join public.nave_wa_contacts c on c.id=r.passenger_contact_id
    where r.id=ride and c.phone_e164=p_recipient) then return false; end if;
  if a.meta_message_id is not null and p_message is not null and a.meta_message_id<>p_message then return false; end if;
  if p_message is not null and exists(select 1 from public.nave_receipt_delivery_attempts t where t.meta_message_id=p_message and t.id<>a.id) then return false; end if;
  next_state:=case
    when a.state='read' or p_state='read' then 'read'
    when a.state='delivered' or p_state='delivered' then 'delivered'
    when a.state='failed' or p_state='failed' then 'failed'
    when a.state='sent' or p_state='sent' then 'sent'
    when a.state='accepted' or p_state='accepted' then 'accepted'
    else 'uncertain' end;
  update public.nave_receipt_delivery_attempts t
    set state=next_state,meta_message_id=coalesce(a.meta_message_id,p_message),updated_at=clock_timestamp()
    where t.id=a.id;
  update public.nave_ride_receipts x set delivery_state=next_state,meta_message_id=coalesce(a.meta_message_id,p_message)
    where x.ride_id=ride and x.delivery_attempt_id=a.id;
  return true;
end; $$;

create function public.nave_receipt_delivery_for_passenger(p_contact uuid)
returns table(state text)
language sql security invoker set search_path='' as $$
  select case when x.delivery_state='attempted' and x.delivery_attempted_at<clock_timestamp()-interval '2 minutes' then 'uncertain'
    when x.ride_id is not null then x.delivery_state
    when p.ride_id is not null and (s.ride_id is null or s.ended_at is null or s.gps_incomplete is distinct from false
      or s.observed_m is null or s.samples<2) then 'pending_gps' else 'unavailable' end
    from public.nave_wa_ride_requests r
    left join public.nave_ride_receipts x on x.ride_id=r.id
    left join public.nave_wa_payment_reconciliations p on p.ride_id=r.id
    left join public.nave_trip_summary s on s.ride_id=r.id
    where r.passenger_contact_id=p_contact and r.status='completed' and r.quote_is_test_only is false
    and r.id=(select latest.id from public.nave_wa_ride_requests latest
      where latest.passenger_contact_id=p_contact and latest.status='completed' and latest.quote_is_test_only is false
      order by latest.updated_at desc,latest.id desc limit 1)
    and not exists(select 1 from public.nave_mp_orders mp where mp.ride_id=r.id and mp.status in ('review','refunded','charged_back','expired','canceled','failed'))
    order by r.updated_at desc,r.id desc limit 1;
$$;
revoke all on function public.nave_claim_receipt_delivery_v2(uuid,text),
  public.nave_update_receipt_delivery(uuid,text,text,text,boolean),public.nave_receipt_delivery_for_passenger(uuid)
  from public,anon,authenticated;
grant execute on function public.nave_claim_receipt_delivery_v2(uuid,text),
  public.nave_update_receipt_delivery(uuid,text,text,text,boolean),public.nave_receipt_delivery_for_passenger(uuid)
  to service_role;
commit;
