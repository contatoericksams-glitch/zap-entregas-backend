-- Bounded commercial intake only. Do not apply until reviewed.
CREATE TABLE IF NOT EXISTS public.nave_live_ai_daily_budget (
  budget_day date PRIMARY KEY,
  reserved_calls integer NOT NULL CHECK (reserved_calls BETWEEN 0 AND 5000)
);
ALTER TABLE public.nave_live_ai_daily_budget ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.nave_live_ai_daily_budget FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.nave_live_ai_daily_budget TO service_role;
CREATE FUNCTION public.nave_reserve_live_ai_call(p_limit integer)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path TO '' AS $$
DECLARE approved integer;
BEGIN
  IF p_limit IS NULL OR p_limit<1 OR p_limit>5000 THEN RETURN false; END IF;
  INSERT INTO public.nave_live_ai_daily_budget AS b (budget_day,reserved_calls)
    VALUES ((clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date,1)
    ON CONFLICT (budget_day) DO UPDATE SET reserved_calls=b.reserved_calls+1
    WHERE b.reserved_calls<p_limit
    RETURNING reserved_calls INTO approved;
  RETURN approved IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.nave_reserve_live_ai_call(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.nave_reserve_live_ai_call(integer) TO service_role;
