BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE public.signals ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.signals, public.alerts,
  public.api_usage, public.telegram_outbox FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;

DO $check$
DECLARE
  t text;
  r text;
  privilege text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role' AND rolbypassrls)
     OR EXISTS (SELECT FROM pg_roles WHERE rolname IN ('anon','authenticated') AND rolbypassrls) THEN
    RAISE EXCEPTION 'Unexpected role RLS behavior';
  END IF;
  FOREACH t IN ARRAY ARRAY['signals','alerts','api_usage','telegram_outbox'] LOOP
    IF NOT EXISTS (SELECT FROM pg_class WHERE oid = ('public.' || t)::regclass AND relrowsecurity) THEN
      RAISE EXCEPTION 'RLS is not enabled on %', t;
    END IF;
    FOREACH privilege IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE'] LOOP
      IF NOT has_table_privilege('service_role','public.' || t,privilege) THEN
        RAISE EXCEPTION 'Missing service_role % on %', privilege,t;
      END IF;
    END LOOP;
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF has_table_privilege(r,'public.' || t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         OR has_any_column_privilege(r,'public.' || t,'SELECT,INSERT,UPDATE,REFERENCES') THEN
        RAISE EXCEPTION 'Remaining client privileges for % on %', r,t;
      END IF;
    END LOOP;
  END LOOP;
  IF has_function_privilege('anon','public.rls_auto_enable()','EXECUTE')
     OR has_function_privilege('authenticated','public.rls_auto_enable()','EXECUTE')
     OR NOT EXISTS (
       SELECT FROM pg_event_trigger WHERE evtname = 'ensure_rls'
       AND evtfoid = 'public.rls_auto_enable()'::regprocedure AND evtenabled IN ('O','A')
     ) THEN
    RAISE EXCEPTION 'Unexpected RLS event-trigger configuration';
  END IF;
END
$check$;

COMMIT;
