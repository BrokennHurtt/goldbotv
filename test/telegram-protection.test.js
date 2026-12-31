'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function load(name, overrides) {
  const module = { exports: {} };
  vm.runInNewContext(
    fs.readFileSync('lib/' + name + '.js', 'utf8'),
    {
      module, require, __dirname: process.cwd() + '/lib',
      AbortController, AbortSignal, setTimeout,
      clearTimeout, FormData, Blob, Buffer, console,
      ...overrides
    }
  );
  return module.exports;
}

test('Store accepts blocked signal ID zero', async () => {
  const store = load('store', {
    process: {
      env: {
        SUPABASE_URL: 'https://example.invalid',
        SUPABASE_KEY: 'fixture'
      }
    },
    fetch: async () => ({
      ok: true,
      text: async () => '0'
    })
  });

  const result = await store.enqueueSignalAlert(
    { at: Date.now(), valid_minutes: 120 },
    'TEST', null
  );

  assert.equal(result, 0);
});

async function workerTest(message, replies) {
  const calls = [];
  const completed = [];
  const retries = [];

  const store = {
    claimTelegramOutbox: async () => ({
      id: 1,
      message,
      photo_base64: 'dGVzdA==',
      parse_mode: 'HTML'
    }),
    completeTelegramOutbox: async (...args) => {
      completed.push(args);
    },
    retryTelegramOutbox: async (...args) => {
      retries.push(args);
    }
  };

  const worker = load('telegram', {
    require: name => name === './store'
      ? store : require(name),
    process: {
      env: {
        BOT_TOKEN: 'fixture',
        ADMIN_CHAT_ID: 'fixture'
      }
    },
    fetch: async url => {
      calls.push(url.split('/').pop());
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      assert.ok(reply);
      return {
        status: reply.status,
        ok: reply.status === 200,
        json: async () => reply.data
      };
    }
  });

  const result = await worker.runOnce();
  return { result, calls, completed, retries };
}

const success = () => ({
  status: 200,
  data: { ok: true, result: { message_id: 42 } }
});

test('Normal photo delivery', async () => {
  const r = await workerTest('TEST', [success()]);
  assert.deepEqual(r.calls, ['sendPhoto']);
  assert.equal(r.result.action, 'sent');
  assert.equal(r.completed.length, 1);
});

test('Long caption uses text delivery', async () => {
  const r = await workerTest('X'.repeat(1025), [success()]);
  assert.deepEqual(r.calls, ['sendMessage']);
  assert.equal(r.result.action, 'sent');
});

test('Rejected photo falls back to text', async () => {
  const r = await workerTest('TEST', [
    { status: 400, data: { ok: false } },
    success()
  ]);
  assert.deepEqual(r.calls, ['sendPhoto', 'sendMessage']);
  assert.equal(r.completed.length, 1);
  assert.equal(r.retries.length, 0);
});

test('Network failure does not immediately resend', async () => {
  const r = await workerTest('TEST', [
    new Error('Network timeout')
  ]);
  assert.deepEqual(r.calls, ['sendPhoto']);
  assert.equal(r.result.action, 'retry');
  assert.equal(r.completed.length, 0);
  assert.equal(r.retries.length, 1);
});

test('Telegram rate limit preserves retry delay', async () => {
  const r = await workerTest('TEST', [
    {
      status: 429,
      data: {
        ok: false,
        parameters: { retry_after: 90 }
      }
    }
  ]);
  assert.equal(r.result.action, 'retry');
  assert.equal(r.retries[0][3], 90);
  assert.equal(r.completed.length, 0);
});

test('lost Supabase acknowledgement reconciles the exact Telegram message', async () => {
  const calls = [];
  const store = load('store', {
    process: { env: { SUPABASE_URL: 'https://example.invalid', SUPABASE_KEY: 'fixture' } },
    fetch: async (url, options) => {
      calls.push([url, options.method, options.body]);
      if (calls.length === 1) throw new TypeError('Response lost after commit');
      return { ok: true, text: async () => options.method === 'POST' ? 'false' :
        JSON.stringify([{ id: 18, status: 'sent', telegram_message_id: 42 }]) };
    }
  });
  assert.equal(await store.completeTelegramOutbox(18, 'fixture-lease', 42), true);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[2][1], 'GET');
  assert.match(calls[2][0], /telegram_outbox\?select=id,status,telegram_message_id&id=eq\.18&limit=1$/);
});

test('completion cannot adopt a different message or a pending row', async () => {
  for (const row of [{ id: 18, status: 'sent', telegram_message_id: 43 },
    { id: 18, status: 'sending', telegram_message_id: 42 }]) {
    let calls = 0;
    const store = load('store', {
      process: { env: { SUPABASE_URL: 'https://example.invalid', SUPABASE_KEY: 'fixture' } },
      fetch: async (_, options) => {
        calls++;
        return { ok: true, text: async () => options.method === 'POST' ? 'false' : JSON.stringify([row]) };
      }
    });
    await assert.rejects(store.completeTelegramOutbox(18,'fixture-lease',42), /confirmation rejected/);
    assert.equal(calls,2);
  }
});

test('acknowledgement retry retains its original lease; permission errors are not retried', async () => {
  for (const status of [503, 403]) {
    let calls = 0;
    const store = load('store', {
      process: { env: { SUPABASE_URL: 'https://example.invalid', SUPABASE_KEY: 'fixture' } },
      fetch: async (_, options) => {
        assert.equal(options.method,'POST');
        assert.deepEqual(JSON.parse(options.body), {p_id:18,p_token:'fixture-lease',p_message_id:42});
        return ++calls === 1 ? { ok:false,status } : {ok:true,text:async()=> 'true'};
      }
    });
    if (status === 503) assert.equal(await store.completeTelegramOutbox(18,'fixture-lease',42),true);
    else await assert.rejects(store.completeTelegramOutbox(18,'fixture-lease',42),/403/);
    assert.equal(calls,status===503?2:1);
  }
});
