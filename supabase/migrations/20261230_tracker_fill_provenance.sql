BEGIN;

ALTER TABLE public.signals ADD COLUMN tracker_fill_provenance jsonb;

CREATE FUNCTION public.enqueue_entry_notification_v2(
  p_id bigint, p_filled_at bigint, p_message text, p_fill_provenance jsonb,
  p_close_patch jsonb DEFAULT NULL, p_close_message text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $function$
DECLARE
  current_status text;
  existing_fill bigint;
  existing_provenance jsonb;
BEGIN
  IF p_filled_at IS NULL OR p_filled_at <= 0 OR p_message IS NULL
      OR (p_close_patch IS NULL) <> (p_close_message IS NULL)
      OR jsonb_typeof(p_fill_provenance) IS DISTINCT FROM 'object'
      OR NOT COALESCE(
        (p_fill_provenance->>'provider', p_fill_provenance->>'source_symbol',
          p_fill_provenance->>'price_basis') IN (
          ('mt5', 'XAUUSD', 'bid'), ('twelvedata', 'XAU/USD', 'provider_ohlc')
        ), false)
      OR NOT COALESCE((p_fill_provenance->>'verified_through') ~ '^[0-9]{1,16}$', false)
  THEN
    RAISE EXCEPTION 'Invalid tracker fill provenance';
  END IF;
  IF (p_fill_provenance->>'verified_through')::bigint < p_filled_at THEN
    RAISE EXCEPTION 'Tracker verification precedes fill';
  END IF;

  SELECT status, filled_at, tracker_fill_provenance
    INTO current_status, existing_fill, existing_provenance
    FROM public.signals
    WHERE id = p_id AND (src = 'scan' OR src IS NULL)
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF current_status = 'open' AND existing_fill = p_filled_at AND existing_provenance IS NULL THEN
    -- The caller independently replayed this legacy fill. Do not enqueue a new entry.
    IF p_close_patch IS NOT NULL AND public.enqueue_entry_notification(
      p_id, p_filled_at, p_message, p_close_patch, p_close_message
    ) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Legacy closure enqueue failed';
    END IF;
  ELSIF current_status = 'pending' AND existing_provenance IS NULL THEN
    IF public.enqueue_entry_notification(p_id, p_filled_at, p_message, p_close_patch, p_close_message) IS DISTINCT FROM true THEN
      RETURN false;
    END IF;
  ELSE
    RETURN false;
  END IF;

  UPDATE public.signals SET tracker_fill_provenance = p_fill_provenance
    WHERE id = p_id AND filled_at = p_filled_at AND tracker_fill_provenance IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tracker fill persistence not confirmed'; END IF;
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.enqueue_entry_notification_v2(bigint, bigint, text, jsonb, jsonb, text)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_entry_notification_v2(bigint, bigint, text, jsonb, jsonb, text)
  TO service_role;

COMMIT;
