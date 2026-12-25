-- Read-only, backend-only readiness check for the independent passenger registration gate.
create function public.nave_passenger_profile_enrollment_ready()
returns boolean language sql stable security definer set search_path=''
as $function$ select coalesce((select enabled from public.nave_passenger_profile_release where singleton is true),false); $function$;
revoke all on function public.nave_passenger_profile_enrollment_ready() from public,anon,authenticated;
grant execute on function public.nave_passenger_profile_enrollment_ready() to service_role;
