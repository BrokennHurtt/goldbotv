BEGIN;

CREATE TABLE public.fvg06_admission_episode (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  bar_close bigint NOT NULL DEFAULT 0,
  fingerprint jsonb,
  admitted boolean NOT NULL DEFAULT false
);
ALTER TABLE public.fvg06_admission_episode ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.fvg06_admission_episode FROM PUBLIC, anon, authenticated, service_role;

-- Seed from the latest persisted primary FVG06 signal, regardless of terminal status.
INSERT INTO public.fvg06_admission_episode (bar_close, fingerprint, admitted)
SELECT (s.at::bigint / 900000) * 900000,
       jsonb_build_array(s.verdict, round(s.entry_low::numeric * 100), round(s.entry_high::numeric * 100),
         round(s.sl::numeric * 100), round(s.tp1::numeric * 100)), true
FROM public.signals s
WHERE s.src = 'scan' AND s.symbol = 'XAUUSD' AND s.tf = 'M15'
  AND s.level_name ~ '^((GOLDBOT V3|FVG-06( V3)?) [|] )?(bull|bear) FVG$'
  AND s.verdict IN ('BUY', 'SELL') AND s.at > 0
  AND s.entry_low > 0 AND s.entry_high > 0 AND s.sl > 0 AND s.tp1 > 0
ORDER BY s.at DESC, s.id DESC
LIMIT 1;

INSERT INTO public.fvg06_admission_episode DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE FUNCTION public.observe_fvg06_admission(
  p_bar_close bigint, p_fingerprint jsonb, p_row jsonb DEFAULT NULL,
  p_message text DEFAULT NULL, p_photo text DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  state public.fvg06_admission_episode%ROWTYPE;
  signal_id bigint;
  expected jsonb;
BEGIN
  IF p_bar_close IS NULL OR p_bar_close <= 0 OR p_bar_close % 900000 <> 0 THEN
    RAISE EXCEPTION 'Invalid FVG06 decision timestamp';
  END IF;
  IF p_fingerprint IS NOT NULL AND (
    jsonb_typeof(p_fingerprint) <> 'array' OR
    p_fingerprint::text !~ '^\["(BUY|SELL)", [1-9][0-9]*, [1-9][0-9]*, [1-9][0-9]*, [1-9][0-9]*\]$'
  ) THEN
    RAISE EXCEPTION 'Invalid FVG06 fingerprint';
  END IF;
  IF p_row IS NOT NULL THEN
    expected := jsonb_build_array(p_row->>'verdict',
      round((p_row->>'entry_low')::numeric * 100), round((p_row->>'entry_high')::numeric * 100),
      round((p_row->>'sl')::numeric * 100), round((p_row->>'tp1')::numeric * 100));
    IF p_fingerprint IS NULL OR expected IS DISTINCT FROM p_fingerprint
      OR (p_row->>'src') IS DISTINCT FROM 'scan' OR (p_row->>'symbol') IS DISTINCT FROM 'XAUUSD'
      OR (p_row->>'tf') IS DISTINCT FROM 'M15' OR (p_row->>'status') IS DISTINCT FROM 'pending'
      OR p_row->>'filled_at' IS NOT NULL OR (p_row->>'valid_minutes') IS DISTINCT FROM '120'
      OR COALESCE(p_row->>'level_name', '') !~ '^((GOLDBOT V3|FVG-06( V3)?) [|] )?(bull|bear) FVG$'
      OR ((p_row->>'at')::bigint / 900000) * 900000 IS DISTINCT FROM p_bar_close
      OR p_message IS NULL THEN
      RAISE EXCEPTION 'Invalid FVG06 admission row';
    END IF;
  END IF;

  SELECT * INTO STRICT state FROM public.fvg06_admission_episode WHERE singleton FOR UPDATE;
  IF p_bar_close < state.bar_close OR
    (p_bar_close = state.bar_close AND state.fingerprint IS DISTINCT FROM p_fingerprint) THEN
    RETURN 0;
  END IF;
  IF p_bar_close > state.bar_close THEN
    UPDATE public.fvg06_admission_episode SET bar_close = p_bar_close, fingerprint = p_fingerprint,
      admitted = state.admitted AND state.fingerprint IS NOT DISTINCT FROM p_fingerprint
      WHERE singleton RETURNING * INTO state;
  END IF;

  IF state.admitted OR p_fingerprint IS NULL THEN RETURN 0; END IF;
  IF p_row IS NULL THEN RETURN -1; END IF;
  signal_id := public.enqueue_signal_notification(p_row, p_message, p_photo);
  IF signal_id > 0 THEN
    UPDATE public.fvg06_admission_episode SET admitted = true WHERE singleton;
  END IF;
  RETURN signal_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.observe_fvg06_admission(bigint,jsonb,jsonb,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.observe_fvg06_admission(bigint,jsonb,jsonb,text,text) TO service_role;

COMMIT;
