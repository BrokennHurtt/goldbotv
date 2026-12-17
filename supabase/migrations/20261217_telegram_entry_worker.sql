BEGIN;

CREATE OR REPLACE FUNCTION public.claim_telegram_outbox(
    p_token text
)
RETURNS SETOF public.telegram_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    IF p_token IS NULL OR length(p_token) = 0 THEN
        RAISE EXCEPTION 'Invalid lease token';
    END IF;

    UPDATE public.telegram_outbox AS o
    SET status = 'cancelled',
        photo_base64 = NULL,
        lease_token = NULL,
        lease_until = NULL
    WHERE (
        o.status = 'pending'
        OR (
            o.status = 'sending'
            AND o.lease_until <= NOW()
        )
    )
    AND (
        (o.expires_at IS NOT NULL
         AND o.expires_at <= NOW())
        OR (
            o.kind = 'signal'
            AND EXISTS (
                SELECT 1 FROM public.signals AS s
                WHERE s.id::text = o.signal_id
                AND s.status IN ('win','loss','expired')
            )
        )
    );

    UPDATE public.telegram_outbox AS o
    SET status = 'cancelled',
        lease_token = NULL,
        lease_until = NULL
    WHERE o.kind IN ('entry','closure')
    AND (
        o.status = 'pending'
        OR (
            o.status = 'sending'
            AND o.lease_until <= NOW()
        )
    )
    AND EXISTS (
        SELECT 1 FROM public.signals AS s
        WHERE s.id::text = o.signal_id
        AND s.sent IS NOT TRUE
    )
    AND EXISTS (
        SELECT 1 FROM public.telegram_outbox AS e
        WHERE e.signal_id = o.signal_id
        AND e.kind = 'signal'
        AND e.status IN ('cancelled','failed')
    );

    RETURN QUERY
    UPDATE public.telegram_outbox AS o
    SET status = 'sending',
        attempts = o.attempts + 1,
        lease_token = p_token,
        lease_until = NOW() + INTERVAL '60 seconds'
    WHERE o.id = (
        SELECT q.id
        FROM public.telegram_outbox AS q
        WHERE (
            (q.status = 'pending'
             AND q.next_retry_at <= NOW())
            OR (
                q.status = 'sending'
                AND q.lease_until <= NOW()
            )
        )
        AND (
            q.expires_at IS NULL
            OR q.expires_at > NOW()
        )
        AND (
            (
                q.kind = 'signal'
                AND EXISTS (
                    SELECT 1 FROM public.signals AS s
                    WHERE s.id::text = q.signal_id
                    AND s.status IN ('pending','open')
                    AND s.sent IS NOT TRUE
                )
            )
            OR (
                q.kind = 'entry'
                AND EXISTS (
                    SELECT 1 FROM public.signals AS s
                    WHERE s.id::text = q.signal_id
                    AND s.sent IS TRUE
                    AND s.filled_at IS NOT NULL
                )
            )
            OR (
                q.kind = 'closure'
                AND EXISTS (
                    SELECT 1 FROM public.signals AS s
                    WHERE s.id::text = q.signal_id
                    AND s.sent IS TRUE
                )
                AND NOT EXISTS (
                    SELECT 1 FROM public.telegram_outbox AS e
                    WHERE e.signal_id = q.signal_id
                    AND e.kind = 'entry'
                    AND e.status IN ('pending','sending')
                )
            )
        )
        ORDER BY q.created_at, q.id
        LIMIT 1
        FOR UPDATE OF q SKIP LOCKED
    )
    RETURNING o.*;
END;
$function$;

REVOKE ALL ON FUNCTION
public.claim_telegram_outbox(text)
FROM public, anon, authenticated;

GRANT EXECUTE ON FUNCTION
public.claim_telegram_outbox(text)
TO service_role;

COMMIT;
