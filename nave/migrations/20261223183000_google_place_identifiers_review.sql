-- Review only. Apply only after approval, before activating Google-only quote flag.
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
