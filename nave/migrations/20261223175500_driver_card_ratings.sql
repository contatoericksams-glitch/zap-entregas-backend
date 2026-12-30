begin;
create table public.nave_ride_ratings(
  ride_id uuid primary key references public.nave_wa_ride_requests(id) on delete cascade,
  stars smallint not null check(stars between 1 and 5),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.nave_ride_ratings enable row level security;
revoke all on public.nave_ride_ratings from public, anon, authenticated;
grant select,insert on public.nave_ride_ratings to service_role;
create or replace function public.nave_rate_ride(p_contact uuid,p_stars integer,p_code text default null) returns text
language plpgsql security invoker set search_path='' as $$
declare v_ride uuid; v_count integer;
begin
  if p_contact is null or p_stars is null or p_stars not between 1 and 5 or (p_code is not null and p_code !~ '^[0-9a-f]{8}$') then
    return 'invalid';
  end if;
  if p_code is null then
    select id into v_ride from public.nave_wa_ride_requests
      where passenger_contact_id=p_contact and status='completed' and quote_is_test_only=false
      and accepted_driver_id is not null and updated_at>clock_timestamp()-interval '7 days'
      order by updated_at desc,id desc limit 1 for update;
  else
    select count(*) into v_count from public.nave_wa_ride_requests
      where passenger_contact_id=p_contact and status='completed' and quote_is_test_only=false
      and accepted_driver_id is not null and updated_at>clock_timestamp()-interval '7 days'
      and left(id::text,8)=p_code;
    if v_count>1 then return 'ambiguous'; end if;
    select id into v_ride from public.nave_wa_ride_requests
      where passenger_contact_id=p_contact and status='completed' and quote_is_test_only=false
      and accepted_driver_id is not null and updated_at>clock_timestamp()-interval '7 days'
      and left(id::text,8)=p_code limit 1 for update;
  end if;
  if v_ride is null then return 'no_completed'; end if;
  insert into public.nave_ride_ratings(ride_id,stars) values(v_ride,p_stars)
    on conflict(ride_id) do nothing;
  if not found then return 'already_rated'; end if;
  return 'rated';
end $$;
create or replace function public.nave_driver_rating(p_driver uuid)
returns table(total integer,average numeric) language sql stable security invoker set search_path='' as $$
  select count(*)::integer, round(avg(v.stars),1)
  from public.nave_ride_ratings v join public.nave_wa_ride_requests r on r.id=v.ride_id
  where r.accepted_driver_id=p_driver and r.status='completed' and r.quote_is_test_only=false;
$$;
revoke all on function public.nave_rate_ride(uuid,integer,text) from public,anon,authenticated;
revoke all on function public.nave_driver_rating(uuid) from public,anon,authenticated;
grant execute on function public.nave_rate_ride(uuid,integer,text) to service_role;
grant execute on function public.nave_driver_rating(uuid) to service_role;
alter table public.nave_commercial_notices drop constraint nave_commercial_notices_kind_check;
alter table public.nave_commercial_notices add constraint nave_commercial_notices_kind_check check(kind in ('accepted','arriving','expired','payment_confirmed','completed'));
create or replace function public.nave_queue_commercial_notice() returns trigger language plpgsql set search_path='' as $$
begin
  if new.quote_is_test_only is false and new.status is distinct from old.status
      and new.status in ('accepted','arriving','expired','completed') then
    insert into public.nave_commercial_notices(ride_id,kind) values(new.id,new.status) on conflict do nothing;
  end if;
  return new;
end $$;


-- Distinguish intentional suppression, API acceptance and an uncertain send.
-- The historical delivered_at timestamp is retained for compatibility; only new
-- successful HTTP sends set it, and no status implies the recipient read the message.
alter table public.nave_commercial_notices add column notice_outcome text not null default 'pending'
  check(notice_outcome in ('pending','sending','accepted','uncertain','suppressed','legacy_closed','identification_incomplete')),
  add column send_attempted_at timestamptz,
  add column identification_photo_id uuid,
  add column identification_message_id text unique check(identification_message_id is null or length(identification_message_id) between 1 and 250);
update public.nave_commercial_notices set notice_outcome='legacy_closed' where delivered_at is not null;
grant update(notice_outcome,send_attempted_at,identification_photo_id,identification_message_id) on public.nave_commercial_notices to service_role;

create function public.nave_begin_commercial_notice(p_notice uuid,p_lease timestamptz,p_contact uuid,p_driver uuid,p_vehicle uuid,p_photo uuid default null)
returns text language plpgsql security invoker set search_path='' as $$
declare n public.nave_commercial_notices%rowtype; r public.nave_wa_ride_requests%rowtype;
  d public.driver_documents%rowtype; allowed boolean;
begin
  select * into n from public.nave_commercial_notices where id=p_notice for update;
  if not found or n.notice_outcome<>'pending' or n.leased_until is distinct from p_lease or n.leased_until<=clock_timestamp() then return 'unavailable'; end if;
  select * into r from public.nave_wa_ride_requests where id=n.ride_id for share;
  allowed:=found and r.quote_is_test_only is false and r.passenger_contact_id=p_contact
    and r.accepted_driver_id is not distinct from p_driver and r.accepted_vehicle_id is not distinct from p_vehicle
    and case n.kind
      when 'accepted' then r.status in ('accepted','arriving')
      when 'arriving' then r.status='arriving'
      when 'completed' then r.status='completed' and not exists(select 1 from public.nave_ride_ratings s where s.ride_id=r.id)
      when 'expired' then r.status='expired'
      when 'payment_confirmed' then r.status in ('accepted','arriving','in_progress','completed') and public.nave_prepaid_confirmed(r.id)
      else false end
    and exists(select 1 from public.nave_wa_contacts c where c.id=p_contact and c.phone_e164 ~ '^[+][1-9][0-9]{7,14}$')
    and exists(select 1 from public.nave_wa_message_events m where m.contact_id=p_contact
      and m.direction='incoming' and m.received_at>clock_timestamp()-interval '23 hours');
  if allowed is not true then
    update public.nave_commercial_notices set notice_outcome='suppressed' where id=n.id;
    return 'suppressed';
  end if;
  if p_photo is not null then
    if n.kind<>'accepted' or p_driver is null then return 'photo_changed'; end if;
    select * into d from public.driver_documents where driver_id=p_driver and document_type='driver_photo'
      order by uploaded_at desc,id desc limit 1 for share;
    if not found or d.id is distinct from p_photo or d.review_status is distinct from 'approved' then return 'photo_changed'; end if;
    if not exists(select 1 from public.driver_profiles p where p.user_id=p_driver
      and p.status='approved' and p.ear_verified and p.background_check_verified)
      or not exists(select 1 from public.vehicles v where v.id=p_vehicle and v.driver_id=p_driver and v.status='approved') then
      return 'photo_changed';
    end if;
  end if;
  update public.nave_commercial_notices set notice_outcome='sending',send_attempted_at=clock_timestamp(),identification_photo_id=p_photo where id=n.id;
  return 'send';
end; $$;


create function public.nave_finish_commercial_notice(p_notice uuid,p_lease timestamptz,p_outcome text,p_message_id text default null)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
  if p_outcome is null or p_outcome not in ('accepted','uncertain','identification_incomplete') then return false; end if;
  if p_message_id is not null and length(p_message_id) not between 1 and 250 then return false; end if;
  update public.nave_commercial_notices set notice_outcome=p_outcome,
    delivered_at=case when p_outcome='accepted' then clock_timestamp() else delivered_at end,
    identification_message_id=case when kind='accepted' and p_outcome='accepted' then p_message_id else null end
    where id=p_notice and leased_until=p_lease and notice_outcome='sending'
      and (p_outcome<>'identification_incomplete' or kind='accepted')
      and (kind<>'accepted' or p_outcome<>'accepted' or (identification_photo_id is not null and p_message_id is not null));
  return found;
end; $$;
revoke all on function public.nave_begin_commercial_notice(uuid,timestamptz,uuid,uuid,uuid,uuid),public.nave_finish_commercial_notice(uuid,timestamptz,text,text) from public,anon,authenticated;
grant execute on function public.nave_begin_commercial_notice(uuid,timestamptz,uuid,uuid,uuid,uuid),public.nave_finish_commercial_notice(uuid,timestamptz,text,text) to service_role;

-- Only a photo-bearing image message accepted by Meta unlocks a customer's
-- checkout. 'accepted' never asserts handset delivery. The internal caption
-- may prepare its link during the exclusive photo notice lease; that local token
-- cannot be used to open checkout until Meta has accepted the image message.
create function public.nave_identification_ready(p_ride uuid,p_caption boolean)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select 1 from public.nave_commercial_notices n
    join public.nave_wa_ride_requests r on r.id=n.ride_id
    join public.driver_documents d on d.id=n.identification_photo_id and d.driver_id=r.accepted_driver_id
    join public.driver_profiles p on p.user_id=r.accepted_driver_id
    join public.vehicles v on v.id=r.accepted_vehicle_id and v.driver_id=r.accepted_driver_id
    where n.ride_id=p_ride and n.kind='accepted' and r.quote_is_test_only is false
      and r.status in ('accepted','arriving','in_progress','completed')
      and d.document_type='driver_photo' and d.review_status='approved'
      and d.id=(select latest.id from public.driver_documents latest where latest.driver_id=r.accepted_driver_id
        and latest.document_type='driver_photo' order by latest.uploaded_at desc,latest.id desc limit 1)
      and p.status='approved' and p.ear_verified and p.background_check_verified and v.status='approved'
      and ((n.notice_outcome='accepted' and n.identification_message_id is not null)
        or (p_caption is true and n.notice_outcome='sending' and n.leased_until>clock_timestamp()
          and r.status in ('accepted','arriving'))));
$$;
create function public.nave_identification_accepted(p_ride uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select public.nave_identification_ready(p_ride,false);
$$;
revoke all on function public.nave_identification_ready(uuid,boolean),public.nave_identification_accepted(uuid) from public,anon,authenticated;
grant execute on function public.nave_identification_ready(uuid,boolean),public.nave_identification_accepted(uuid) to service_role;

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
    return query select null::uuid,r.fare_quote_cents::bigint,'paid'::text; return;
  end if;
  if r.status<>'accepted' or r.requested_payment_method not in ('PIX','CARD') then return; end if;
  if r.requested_payment_method='CARD' and not p_allow_card then return; end if;
  if exists(select 1 from public.nave_wa_payment_reconciliations x where x.ride_id=r.id) then
    return query select null::uuid,r.fare_quote_cents::bigint,'review'::text; return;
  end if;
  if r.accepted_at<clock_timestamp()-interval '10 minutes' and not exists(select 1 from public.nave_mp_orders x where x.ride_id=r.id and x.email_hash is not null) then return; end if;
  if not public.nave_identification_ready(r.id,p_ride is not null) then
    return query select null::uuid,r.fare_quote_cents::bigint,'identification_pending'::text; return;
  end if;
  insert into public.nave_mp_orders(ride_id,external_reference,amount_cents,allow_card,payment_choice)
    values(r.id,'nave-ride-'||r.id,r.fare_quote_cents,p_allow_card,r.requested_payment_method) on conflict(ride_id) do nothing;
  return query select x.link_token,x.amount_cents,x.status from public.nave_mp_orders x where x.ride_id=r.id;
end; $$;

create or replace function public.nave_mp_claim_checkout(p_token uuid,p_hash text)
returns setof public.nave_mp_orders language plpgsql security invoker set search_path='' as $$
declare r public.nave_wa_ride_requests%rowtype; m public.nave_mp_orders%rowtype;
begin
  select * into m from public.nave_mp_orders where link_token=p_token;
  if not found then return; end if;
  select * into r from public.nave_wa_ride_requests where id=m.ride_id for update;
  if not found or r.quote_is_test_only is not false or r.status<>'accepted' or r.fare_quote_cents<>m.amount_cents
    or r.requested_payment_method is distinct from m.payment_choice then return; end if;
  if not public.nave_identification_accepted(r.id) then return; end if;
  select * into m from public.nave_mp_orders where link_token=p_token for update;
  if m.status<>'pending' or m.mp_order_id is not null or length(p_hash)<>64 or
    (m.email_hash is not null and m.email_hash<>p_hash) then return; end if;
  if exists(select 1 from public.nave_wa_payment_reconciliations p where p.ride_id=r.id) then return; end if;
  if m.email_hash is null and r.accepted_at<clock_timestamp()-interval '10 minutes' then return; end if;
  update public.nave_mp_orders set email_hash=p_hash where ride_id=m.ride_id returning * into m;
  return next m;
end; $$;

CREATE OR REPLACE FUNCTION public.nave_take_commercial_notices()
 RETURNS TABLE(notice_id uuid, ride_id uuid, kind text, lease timestamp with time zone)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  -- A crash after the outbound request began is ambiguous. Never retry automatically.
  update public.nave_commercial_notices set notice_outcome='uncertain'
    where notice_outcome='sending' and send_attempted_at<clock_timestamp()-interval '2 minutes';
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
      where n.notice_outcome='pending' and n.delivered_at is null and (n.leased_until is null or n.leased_until<clock_timestamp())
      and n.created_at>clock_timestamp()-interval '15 minutes' and n.attempts<4
      and (n.kind not in ('arriving','payment_confirmed') or not exists (select 1 from public.nave_commercial_notices earlier
          where earlier.ride_id=n.ride_id and earlier.kind='accepted' and earlier.delivered_at is null and (earlier.notice_outcome='sending' or (earlier.notice_outcome='pending' and earlier.created_at>clock_timestamp()-interval '15 minutes' and (earlier.attempts<4 or earlier.leased_until>clock_timestamp())))))
      order by n.created_at limit 4 for update skip locked
  )
  update public.nave_commercial_notices n set leased_until=clock_timestamp()+interval '90 seconds',attempts=n.attempts+1
    from due where n.id=due.id returning n.id,n.ride_id,n.kind,n.leased_until;
end; $function$
;
commit;
