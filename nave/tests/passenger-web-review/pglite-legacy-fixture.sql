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
end; $function$;
CREATE OR REPLACE FUNCTION public.nave_identification_ready(p_ride uuid, p_caption boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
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
$function$;
CREATE OR REPLACE FUNCTION public.nave_mp_claim_checkout(p_token uuid, p_hash text)
 RETURNS SETOF nave_mp_orders
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
end; $function$;
CREATE OR REPLACE FUNCTION public.nave_prepaid_confirmed(p_ride uuid)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  select exists(select 1 from public.nave_wa_ride_requests r
    join public.nave_mp_orders m on m.ride_id=r.id and m.status='paid'
    join public.nave_wa_payment_reconciliations p on p.ride_id=r.id and p.provider='mercado_pago'
    where r.id=p_ride and r.quote_is_test_only is false and p.amount_cents=r.fare_quote_cents
      and p.payment_method=r.requested_payment_method and p.payment_method=m.payment_choice
      and p.pix_reference=m.payment_reference and m.amount_cents=p.amount_cents);
$function$;