BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS signals_one_active_scan
ON public.signals ((1))
WHERE status IN ('pending', 'open')
AND (src = 'scan' OR src IS NULL);

CREATE OR REPLACE FUNCTION public.enqueue_signal_notification(
    p_row jsonb,
    p_message text,
    p_photo text DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
    signal_key bigint;
    updated_count integer;
    conflict_name text;
BEGIN
    BEGIN
        signal_key := public.enqueue_signal_alert(
            p_row, p_message, p_photo
        );
    EXCEPTION WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS
            conflict_name = CONSTRAINT_NAME;

        IF conflict_name = 'signals_one_active_scan' THEN
            RETURN 0;
        END IF;

        RAISE;
    END;

    UPDATE public.telegram_outbox
    SET message = replace(
        message,
        '__GOLDBOT_SIGNAL_ID__',
        signal_key::text
    )
    WHERE signal_id = signal_key::text
      AND kind = 'signal';

    GET DIAGNOSTICS updated_count = ROW_COUNT;

    IF updated_count <> 1 THEN
        RAISE EXCEPTION 'Initial notification missing';
    END IF;

    RETURN signal_key;
END;
$function$;

REVOKE ALL ON FUNCTION
public.enqueue_signal_notification(jsonb,text,text)
FROM public, anon, authenticated;

GRANT EXECUTE ON FUNCTION
public.enqueue_signal_notification(jsonb,text,text)
TO service_role;

COMMIT;
