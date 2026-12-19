-- Aplicar primeiro somente em uma base de homologação explicitamente autorizada.
ALTER TABLE public.nave_wa_ride_requests
  ADD COLUMN IF NOT EXISTS pickup_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS destination_confirmed_at timestamptz;
