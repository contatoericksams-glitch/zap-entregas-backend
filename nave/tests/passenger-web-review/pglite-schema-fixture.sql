create role anon; create role authenticated; create role service_role;
create schema auth;
create table auth.users(id uuid primary key);
create table public.nave_wa_contacts(id uuid primary key default gen_random_uuid(),phone_e164 text not null);
create table public.driver_profiles(user_id uuid primary key,status text,ear_verified boolean,background_check_verified boolean);
create table public.user_profiles(user_id uuid primary key,display_name text);
create table public.vehicles(id uuid primary key,driver_id uuid references driver_profiles(user_id),status text,make text,model text,plate text);
create table public.driver_documents(id uuid primary key,driver_id uuid references driver_profiles(user_id),document_type text,review_status text,uploaded_at timestamptz default now());
create table public.nave_driver_presence(driver_id uuid primary key,vehicle_id uuid,available_until timestamptz);
create table public.nave_wa_ride_requests(id uuid primary key default gen_random_uuid(),passenger_contact_id uuid not null references nave_wa_contacts(id),category_code text,pickup_label text,destination_label text,pickup_lat numeric,pickup_lng numeric,destination_lat numeric,destination_lng numeric,fare_quote_cents bigint,quote_is_test_only boolean not null default true,status text not null default 'draft',accepted_driver_id uuid references driver_profiles(user_id),accepted_vehicle_id uuid references vehicles(id),accepted_at timestamptz,cancellation_reason text,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),route_distance_m integer,route_duration_s integer,pickup_confirmed_at timestamptz,destination_confirmed_at timestamptz,commercial_quote_until timestamptz,commercial_offer_until timestamptz,requested_payment_method text check(requested_payment_method in ('PIX','CARD')),pickup_google_place_id text,destination_google_place_id text,pickup_google_confirmed_id text,destination_google_confirmed_id text,google_quote_until timestamptz,
check(quote_is_test_only is not false or requested_payment_method is not null),
check(status in ('draft','quoted','confirmed','dispatching','accepted','arriving','in_progress','completed','cancelled','expired')),
check((pickup_lat is null)=(pickup_lng is null)), check((destination_lat is null)=(destination_lng is null)),
check(pickup_google_confirmed_id is null or (pickup_google_confirmed_id=pickup_google_place_id and pickup_confirmed_at is not null)),
check(destination_google_confirmed_id is null or (destination_google_confirmed_id=destination_google_place_id and destination_confirmed_at is not null)));
create table public.nave_wa_driver_offers(id uuid primary key default gen_random_uuid(),ride_request_id uuid references nave_wa_ride_requests(id) on delete cascade,driver_id uuid references driver_profiles(user_id),status text,expires_at timestamptz,responded_at timestamptz,unique(ride_request_id,driver_id));
create table public.nave_mp_orders(ride_id uuid primary key references nave_wa_ride_requests(id),link_token uuid unique default gen_random_uuid(),external_reference text,amount_cents bigint,created_at timestamptz default clock_timestamp(),email_hash text,allow_card boolean,mp_order_id text,mp_user_id text,mp_app_id text,checkout_url text,status text default 'pending',provider_status_at timestamptz,payment_reference text,payment_choice text);
create table public.nave_wa_payment_reconciliations(ride_id uuid primary key,pix_reference text unique,amount_cents bigint,paid_at timestamptz,reconciled_by text,payment_method text,provider text);
create table public.nave_commercial_notices(id uuid primary key default gen_random_uuid(),ride_id uuid,kind text,identification_photo_id uuid,notice_outcome text,identification_message_id text,leased_until timestamptz,unique(ride_id,kind));
create table public.nave_trip_summary(ride_id uuid primary key,started_at timestamptz,ended_at timestamptz,observed_m bigint,gps_incomplete boolean,samples integer);
-- Legacy receipt implementation deliberately inert in the fixture; the test targets
-- the new real web receipt and verifies the branch does not call this stub.
create function public.nave_generate_ride_receipt(uuid) returns text language sql as $$ select 'legacy_fixture'::text $$;
