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
