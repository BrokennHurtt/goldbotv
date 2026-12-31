'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { PGlite } = require(process.env.GOLDBOT_PGLITE_PATH ||
  path.join(os.tmpdir(), 'goldbot-tracker-postgres/node_modules/@electric-sql/pglite'));
const migration = fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261231_lock_down_signal_tables.sql'),'utf8');

async function fixture(check) {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
      CREATE TABLE public.signals (id int PRIMARY KEY, status text NOT NULL, src text);
      CREATE UNIQUE INDEX signals_one_active_scan ON public.signals ((1))
        WHERE status IN ('pending','open') AND (src = 'scan' OR src IS NULL);
      CREATE TABLE public.alerts (id int PRIMARY KEY);
      CREATE TABLE public.api_usage (id int PRIMARY KEY);
      CREATE TABLE public.telegram_outbox (id int PRIMARY KEY, signal_id text, kind text, UNIQUE(signal_id,kind));
      ALTER TABLE public.alerts ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.api_usage ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.telegram_outbox ENABLE ROW LEVEL SECURITY;
      GRANT ALL ON public.signals,public.alerts TO anon,authenticated;
      GRANT ALL ON public.signals,public.alerts,public.api_usage,public.telegram_outbox TO service_role;
      CREATE FUNCTION public.rls_auto_enable() RETURNS event_trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $body$
        DECLARE cmd record;
        BEGIN
          FOR cmd IN SELECT * FROM pg_event_trigger_ddl_commands() LOOP
            IF cmd.schema_name='public' AND cmd.object_type='table' THEN
              EXECUTE format('alter table %s enable row level security',cmd.object_identity);
            END IF;
          END LOOP;
        END $body$;
      CREATE EVENT TRIGGER ensure_rls ON ddl_command_end WHEN TAG IN ('CREATE TABLE')
        EXECUTE FUNCTION public.rls_auto_enable();
    `);
    await check(db);
  } finally { await db.close(); }
}

test('security migration denies client roles and preserves service CRUD, event trigger and One-Order lock', () => fixture(async db => {
  await db.exec(migration);
  await db.exec(migration);
  for (const role of ['anon','authenticated']) {
    await db.exec('SET ROLE ' + role);
    await assert.rejects(db.exec('SELECT * FROM public.signals'), /permission denied/);
    await assert.rejects(db.exec('TRUNCATE public.alerts'), /permission denied/);
    assert.equal((await db.query("SELECT has_function_privilege(current_user,'public.rls_auto_enable()','EXECUTE') AS allowed")).rows[0].allowed,false);
    await db.exec('RESET ROLE');
  }
  await db.exec("SET ROLE service_role; INSERT INTO public.signals VALUES (1,'pending','scan')");
  await assert.rejects(db.exec("INSERT INTO public.signals VALUES (2,'open','scan')"),/signals_one_active_scan/);
  await db.exec("UPDATE public.signals SET status='expired'; INSERT INTO public.signals VALUES (2,'open','scan')");
  assert.equal((await db.query('SELECT count(*)::int n FROM public.signals')).rows[0].n,2);
  await db.exec("INSERT INTO public.telegram_outbox VALUES (1,'2','closure')");
  await assert.rejects(db.exec("INSERT INTO public.telegram_outbox VALUES (2,'2','closure')"),/duplicate key/);
  await db.exec('RESET ROLE; CREATE TABLE public.event_probe (x int)');
  assert.equal((await db.query("SELECT relrowsecurity FROM pg_class WHERE oid='public.event_probe'::regclass")).rows[0].relrowsecurity,true);
}));

test('unexpected inherited column grants roll the entire migration back', () => fixture(async db => {
  await db.exec('CREATE ROLE fixture_reader; GRANT fixture_reader TO anon; GRANT SELECT(id) ON public.signals TO fixture_reader');
  await assert.rejects(db.exec(migration),/Remaining client privileges/);
  await db.exec('ROLLBACK');
  assert.deepEqual((await db.query("SELECT relrowsecurity,has_table_privilege('anon',oid,'SELECT') AS allowed FROM pg_class WHERE oid='public.signals'::regclass")).rows,
    [{ relrowsecurity:false, allowed:true }]);
}));
