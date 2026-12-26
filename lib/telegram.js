'use strict';

const crypto = require('crypto');
const store = require('./store');
const diagnostics = process.env.GOLDBOT_DIAGNOSTICS === '1' ? require('./diagnostics') : null;

let locked = false;
let timer = null;

async function deliver(row, textOnly = false) {
  const token = process.env.BOT_TOKEN;
  const chat = process.env.ADMIN_CHAT_ID;

  if (!token || !chat) {
    throw new Error('Telegram configuration missing');
  }

  const message = String(row.message || '');
  const photo = !textOnly &&
    Boolean(row.photo_base64) &&
    message.length <= 1024;

  const method = photo ? 'sendPhoto' : 'sendMessage';
  const form = new FormData();

  form.append('chat_id', chat);

  if (photo) {
    form.append(
      'photo',
      new Blob(
        [Buffer.from(row.photo_base64, 'base64')],
        { type: 'image/png' }
      ),
      'signal.png'
    );
    form.append('caption', message);
  } else {
    form.append('text', message);
  }

  if (row.parse_mode) {
    form.append('parse_mode', row.parse_mode);
  }

  let response;
  let data;

  try {
    response = await fetch(
      'https://api.telegram.org/bot' + token + '/' + method,
      {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(10000)
      }
    );

    data = await response.json();
  } catch (_) {
    throw new Error('Telegram network or response error');
  }

  if (photo && response.status === 400 && data.ok === false) {
    return deliver(row, true);
  }

  if (!response.ok || data.ok !== true) {
    const error = new Error(
      'Telegram HTTP ' + response.status
    );

    error.retryAfter = Number(
      data.parameters && data.parameters.retry_after
    ) || 0;

    throw error;
  }

  const id = data.result && data.result.message_id;

  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error('Telegram confirmation missing');
  }

  return id;
}

async function runOnce() {
  if (locked) return { action: 'busy' };

  if (!process.env.BOT_TOKEN ||
      !process.env.ADMIN_CHAT_ID) {
    return { action: 'disabled' };
  }

  locked = true;
  const token = crypto.randomUUID();

  try {
    const row = await store.claimTelegramOutbox(token);

    if (!row) return { action: 'idle' };

    let messageId;

    try {
      messageId = await deliver(row);
    } catch (error) {
      await store.retryTelegramOutbox(
        row.id,
        token,
        error.message,
        error.retryAfter || 0
      );
      if (diagnostics) diagnostics.emit('outbox_retry', { id: Number(row.id), attempts: Number(row.attempts),
        reason: diagnostics.errorKind(error), retryAfter: error.retryAfter || 0 });

      return { action: 'retry' };
    }

    await store.completeTelegramOutbox(
      row.id,
      token,
      messageId
    );
    diagnostics?.emit('outbox_sent', { id: Number(row.id), attempts: Number(row.attempts) });

    return { action: 'sent' };

  } catch (_) {
    console.error('[telegram] Outbox operation failed');
    return { action: 'error' };
  } finally {
    locked = false;
  }
}

function start() {
  if (timer) return;

  timer = setInterval(() => {
    runOnce().catch(() => {
      console.error('[telegram] Worker failed');
    });
  }, 10000);
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  runOnce,
  start,
  stop
};
