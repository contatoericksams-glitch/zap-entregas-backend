-- Review only. Never apply until the Google quote/card and driver path are implemented.
-- Holds permitted identifiers and evidence of our own explicit confirmation.
-- Does not modify or loosen existing dispatch/payment RPCs.
ALTER TABLE public.nave_wa_ride_requests
  ADD COLUMN IF NOT EXISTS pickup_google_place_id text,
  ADD COLUMN IF NOT EXISTS destination_google_place_id text,
  ADD COLUMN IF NOT EXISTS pickup_google_confirmed_id text,
  ADD COLUMN IF NOT EXISTS destination_google_confirmed_id text,
  ADD COLUMN IF NOT EXISTS google_quote_until timestamptz;
ALTER TABLE public.nave_wa_ride_requests
  ADD CONSTRAINT nave_google_place_id_valid CHECK (
    (pickup_google_place_id IS NULL OR pickup_google_place_id ~ '^[-A-Za-z0-9_]{6,160}$') AND
    (destination_google_place_id IS NULL OR destination_google_place_id ~ '^[-A-Za-z0-9_]{6,160}$') AND
    (pickup_google_confirmed_id IS NULL OR (pickup_google_place_id IS NOT NULL AND pickup_google_confirmed_id=pickup_google_place_id AND pickup_confirmed_at IS NOT NULL)) AND
    (destination_google_confirmed_id IS NULL OR (destination_google_place_id IS NOT NULL AND destination_google_confirmed_id=destination_google_place_id AND destination_confirmed_at IS NOT NULL))
  ) NOT VALID;
-- This helper validates a place-ID proof without allowing a real ride by itself.
-- Future quote writer must atomically clear the proof on either address revision.
CREATE FUNCTION public.nave_google_quote_ready(p_contact uuid,p_ride uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.nave_wa_ride_requests r
    WHERE r.id=p_ride AND r.passenger_contact_id=p_contact
      AND r.status='draft' AND r.quote_is_test_only
      AND r.fare_quote_cents>0
      AND r.pickup_confirmed_at IS NOT NULL AND r.destination_confirmed_at IS NOT NULL
      AND r.pickup_google_place_id IS NOT NULL AND r.pickup_google_confirmed_id=r.pickup_google_place_id
      AND r.destination_google_place_id IS NOT NULL AND r.destination_google_confirmed_id=r.destination_google_place_id
      AND r.pickup_google_place_id<>r.destination_google_place_id
      AND r.google_quote_until>now()
      AND r.google_quote_until<=now()+interval '10 minutes'
      AND r.commercial_quote_until IS NOT NULL AND r.commercial_quote_until>now()
  )
$$;
REVOKE ALL ON FUNCTION public.nave_google_quote_ready(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.nave_google_quote_ready(uuid,uuid) TO service_role;
