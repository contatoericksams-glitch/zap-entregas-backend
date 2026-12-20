-- Additive migration; apply only to the verified quote service database after review.
ALTER TABLE public.nave_wa_ride_requests
  ADD COLUMN IF NOT EXISTS pickup_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS destination_confirmed_at timestamptz;
