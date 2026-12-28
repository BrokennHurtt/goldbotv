BEGIN;

-- The existing RPC returns bigint, which does not establish the column type.
-- Resolve the actual FK type on the target before creating the table.
DO $migration$
DECLARE
    id_type oid;
    id_typmod integer;
BEGIN
    SELECT a.atttypid, a.atttypmod INTO id_type, id_typmod
    FROM pg_catalog.pg_attribute AS a
    WHERE a.attrelid = 'public.signals'::regclass
        AND a.attname = 'id' AND NOT a.attisdropped;

    IF id_type IS NULL OR id_type NOT IN ('bigint'::regtype, 'integer'::regtype, 'smallint'::regtype) THEN
        RAISE EXCEPTION 'Unsupported public.signals.id type for signal evidence';
    END IF;

    EXECUTE format($ddl$
        CREATE TABLE public.signal_evidence (
            signal_id %s PRIMARY KEY REFERENCES public.signals(id) ON DELETE CASCADE,
            signal_at timestamptz NOT NULL,
            decision_at timestamptz NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            schema_version smallint NOT NULL,
            engine_sha text,
            strategy text NOT NULL,
            symbol text NOT NULL,
            timeframe text NOT NULL,
            inputs jsonb NOT NULL,
            setup_evidence jsonb NOT NULL,
            risk_evidence jsonb NOT NULL
        )
    $ddl$, pg_catalog.format_type(id_type, id_typmod));
END;
$migration$;

CREATE INDEX signal_evidence_retention_idx
    ON public.signal_evidence (created_at, signal_id);

ALTER TABLE public.signal_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.signal_evidence FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.signal_evidence TO service_role;
CREATE POLICY signal_evidence_server_read ON public.signal_evidence
    FOR SELECT TO service_role USING (true);
CREATE POLICY signal_evidence_server_insert ON public.signal_evidence
    FOR INSERT TO service_role WITH CHECK (true);

-- Run using a separately authorized maintenance schedule. Only evidence is purged.
CREATE FUNCTION public.prune_signal_evidence()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    deleted_count integer;
BEGIN
    WITH expired AS (
        SELECT e.signal_id
        FROM public.signal_evidence AS e
        WHERE e.created_at < pg_catalog.now() - interval '90 days'
        ORDER BY e.created_at, e.signal_id
        LIMIT 500
        FOR UPDATE SKIP LOCKED
    )
    DELETE FROM public.signal_evidence AS e
    USING expired
    WHERE e.signal_id = expired.signal_id;

    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    RETURN deleted_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.prune_signal_evidence() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_signal_evidence() TO service_role;

COMMIT;
