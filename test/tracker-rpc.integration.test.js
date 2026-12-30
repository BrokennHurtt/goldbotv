'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const modulePath = process.env.GOLDBOT_PGLITE_PATH ||
  path.join(os.tmpdir(), 'goldbot-tracker-postgres', 'node_modules', '@electric-sql', 'pglite');
const { PGlite } = require(modulePath);
const sql = file => fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', file), 'utf8').replace(/^\uFEFF/, '');

test('isolated PostgreSQL migration: real v1/v2 RPCs, rollback, legacy replay and durable One-Order/outbox', async () => {
  const db = new PGlite();
  try {
    // The production base schema and legacy closure RPC are not checked into this repository.
    // The fixture supplies their contract; the repository migrations execute unmodified.
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE TABLE public.signals (
        id bigint PRIMARY KEY, src text DEFAULT 'scan', status text NOT NULL, filled_at bigint, closed_at bigint
      );
      CREATE TABLE public.telegram_outbox (
        signal_id text, kind text, message text,
        CONSTRAINT kinds CHECK (kind IN ('signal','closure'))
      );
      CREATE UNIQUE INDEX one_closure_fixture ON public.telegram_outbox(signal_id) WHERE kind='closure';
      CREATE FUNCTION public.enqueue_signal_alert(jsonb,text,text) RETURNS bigint
        LANGUAGE sql AS 'SELECT 0::bigint';
      CREATE FUNCTION public.enqueue_closure_alert(p_id bigint, p_patch jsonb, p_message text)
      RETURNS boolean LANGUAGE plpgsql AS $$
      BEGIN
        IF p_message='fixture reject' THEN RETURN false; END IF;
        UPDATE public.signals SET status=p_patch->>'status',
          filled_at=COALESCE((p_patch->>'filled_at')::bigint,filled_at),
          closed_at=(p_patch->>'closed_at')::bigint
          WHERE id=p_id AND status IN ('open','pending');
        IF NOT FOUND THEN RETURN false; END IF;
        INSERT INTO public.telegram_outbox VALUES(p_id::text,'closure',p_message);
        RETURN true;
      END $$;
      INSERT INTO public.signals(id,status) VALUES (1,'pending');
    `);
    await db.exec(sql('20261217_telegram_entry_notifications.sql'));
    await db.exec(sql('20261217_telegram_entry_protection.sql'));
    await db.exec(sql('20261230_tracker_fill_provenance.sql'));
    const rows = async (query, params) => (await db.query(query, params)).rows;
    const p = { provider:'mt5', source_symbol:'XAUUSD', price_basis:'bid', verified_through:120000 };
    const entry = async (id, evidence = p, patch = null, message = null) =>
      (await rows('SELECT public.enqueue_entry_notification_v2($1,$2,$3,$4,$5,$6) AS ok',
        [id,60000,'entry fixture',evidence,patch,message]))[0].ok;
    const signal = async id => (await rows('SELECT status, filled_at, tracker_fill_provenance FROM public.signals WHERE id=$1',[id]))[0];
    const outbox = async id => (await rows('SELECT kind FROM public.telegram_outbox WHERE signal_id=$1 ORDER BY kind',[String(id)])).map(r=>r.kind);

    assert.equal((await signal(1)).tracker_fill_provenance,null);
    await assert.rejects(db.exec("INSERT INTO public.signals(id,status) VALUES (2,'pending')"), /signals_one_active_scan/);
    await assert.rejects(entry(1,{...p,provider:'unknown'}), /Invalid tracker fill provenance/);
    assert.deepEqual(await outbox(1),[]);
    assert.equal(await entry(1),true);
    assert.deepEqual(await signal(1),{ status:'open', filled_at:60000, tracker_fill_provenance:p });
    assert.deepEqual(await Promise.all([entry(1),entry(1)]),[false,false]);
    assert.deepEqual(await outbox(1),['entry']);
    await assert.rejects(db.exec("INSERT INTO public.signals(id,status) VALUES (2,'pending')"), /signals_one_active_scan/);
    await db.exec("UPDATE public.signals SET status='expired' WHERE id=1; INSERT INTO public.signals(id,status) VALUES(2,'pending')");
    const terminal = { status:'loss', filled_at:60000, closed_at:120000 };
    await assert.rejects(entry(2,p,terminal,'fixture reject'), /Paired closure enqueue/);
    assert.deepEqual(await signal(2),{status:'pending',filled_at:null,tracker_fill_provenance:null});
    assert.deepEqual(await outbox(2),[]);
    assert.equal(await entry(2,p,terminal,'closure fixture'),true);
    assert.deepEqual(await outbox(2),['closure','entry']);
    assert.equal((await signal(2)).status,'loss');
    assert.deepEqual((await signal(2)).tracker_fill_provenance,p);
    assert.equal(await entry(2,p,terminal,'closure fixture'),false);

    await db.exec("INSERT INTO public.signals(id,status) VALUES (3,'pending')");
    const legacy = await rows("SELECT public.enqueue_entry_notification(3,60000,'old RPC') AS ok");
    assert.equal(legacy[0].ok,true);
    assert.equal((await signal(3)).tracker_fill_provenance,null);
    assert.equal(await entry(3,p,terminal,'closure fixture'),true);
    assert.deepEqual(await outbox(3),['closure','entry']);
    assert.deepEqual((await signal(3)).tracker_fill_provenance,p);
    await db.exec("INSERT INTO public.signals(id,status,filled_at) VALUES (4,'open',61000)");
    assert.equal(await entry(4),false);
    assert.equal((await signal(4)).tracker_fill_provenance,null);
    assert.equal((await rows("SELECT has_function_privilege('anon', 'public.enqueue_entry_notification_v2(bigint,bigint,text,jsonb,jsonb,text)', 'EXECUTE') AS ok"))[0].ok,false);
  } finally {
    await db.close();
  }
});
