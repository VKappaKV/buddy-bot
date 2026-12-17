import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { afterEach, test, vi } from 'vitest';
import worker from '../../src/worker.ts';

const secret = 'voice-ingress-test-secret';
const owner = '2718';

function signedVoice(messageId: number) {
  return {
    update_id: messageId + 1000,
    message: {
      message_id: messageId,
      date: 1795431600,
      from: { id: Number(owner), is_bot: false, first_name: 'Tester' },
      chat: { id: Number(owner), type: 'private', first_name: 'Tester' },
      voice: {
        file_id: `voice-${messageId}`,
        file_unique_id: `audio-${messageId}`,
        duration: 1,
        mime_type: 'audio/ogg',
        file_size: 64,
      },
    },
  };
}

function request(messageId: number) {
  const body = JSON.stringify(signedVoice(messageId));
  return new Request('https://buddy.test/webhooks/telegram', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-telegram-bot-api-secret-token': secret,
    },
    body,
  });
}

function env(send: (body: unknown) => Promise<void>) {
  return {
    TELEGRAM_USER: owner,
    TELEGRAM_TOKEN: '12345:fake',
    TELEGRAM_WEBHOOK_SECRET: secret,
    TELEGRAM_API_URL: 'https://telegram.test',
    VOICE_QUEUE: { send },
    DB: {
      prepare() {
        throw new Error('D1 owner lookup should not be needed when TELEGRAM_USER is configured');
      },
    },
  } as unknown as Parameters<typeof worker.fetch>[1];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test('Telegram voice ingress awaits queue.send, returns 503 on rejection, and permits replay', async () => {
  const nativeSubtle = webcrypto.subtle;
  const subtle = new Proxy(nativeSubtle, {
    get(target, key) {
      if (key === 'timingSafeEqual')
        return (left: Uint8Array, right: Uint8Array) =>
          left.length === right.length && left.every((value, index) => value === right[index]);
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  vi.stubGlobal(
    'crypto',
    new Proxy(webcrypto, {
      get(target, key) {
        if (key === 'subtle') return subtle;
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  );
  const outbound: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.endsWith('/getMe'))
      return Response.json({
        ok: true,
        result: { id: 12345, is_bot: true, username: 'buddy_test_bot', first_name: 'Buddy' },
      });
    outbound.push(String(input));
    throw new Error('Ingress must not call Telegram APIs');
  });

  let release!: () => void;
  let onSend!: (body: unknown) => void;
  const sendStarted = new Promise<unknown>((resolve) => (onSend = resolve));
  const held = new Promise<void>((resolve) => (release = resolve));
  let responseSettled = false;
  const responsePromise = worker
    .fetch(
      request(701) as Parameters<typeof worker.fetch>[0],
      env(async (body) => {
        onSend(body);
        await held;
      }),
    )
    .then((response) => {
      responseSettled = true;
      return response;
    });

  const first = await Promise.race([
    sendStarted.then((job) => ({ job })),
    responsePromise.then(async (response) => ({ response: `${response.status} ${await response.text()}` })),
  ]);
  if ('response' in first) assert.fail(`webhook returned before queue.send: ${first.response}`);
  const { job } = first;
  assert.equal(responseSettled, false, 'webhook response remains pending until queue.send completes');
  assert.ok(job && typeof job === 'object' && 'executionId' in job);
  const { executionId, ...payload } = job;
  assert.match(String(executionId), /^[a-f0-9-]{36}$/u);
  assert.deepEqual(payload, {
    messageId: `${owner}:701`,
    threadId: `telegram:${owner}`,
    userId: owner,
    fileId: 'voice-701',
    fileSize: 64,
    caption: '',
    sentAt: 1795431600000,
    localDay: '2026-11-23',
  });
  release();
  assert.equal((await responsePromise).status, 200);
  assert.deepEqual(outbound, [], 'queued voice receives no pre-consumer Telegram reply');

  const failed = await worker.fetch(
    request(702) as Parameters<typeof worker.fetch>[0],
    env(async () => {
      throw new Error('queue unavailable');
    }),
  );
  assert.equal(failed.status, 503);

  const replay = await worker.fetch(
    request(702) as Parameters<typeof worker.fetch>[0],
    env(async () => {}),
  );
  assert.equal(replay.status, 200, 'the same update can be accepted again after enqueue failure');
  assert.deepEqual(outbound, []);
});

test('oversized Telegram voice is rejected without enqueueing', async () => {
  const subtle = new Proxy(webcrypto.subtle, {
    get(target, key) {
      if (key === 'timingSafeEqual')
        return (left: Uint8Array, right: Uint8Array) =>
          left.length === right.length && left.every((value, index) => value === right[index]);
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  vi.stubGlobal(
    'crypto',
    new Proxy(webcrypto, {
      get(target, key) {
        if (key === 'subtle') return subtle;
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  );
  vi.stubGlobal('fetch', async () =>
    Response.json({
      ok: true,
      result: {
        message_id: 1,
        date: 1795431600,
        chat: { id: Number(owner), type: 'private' },
        text: 'oversized voice rejected',
      },
    }),
  );
  const event = signedVoice(703);
  event.message.voice.file_size = 1_048_577;
  const body = JSON.stringify(event);
  const response = await worker.fetch(
    new Request('https://buddy.test/webhooks/telegram', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
      body,
    }) as Parameters<typeof worker.fetch>[0],
    env(async () => assert.fail('oversized voice must not be enqueued')),
  );
  assert.equal(response.status, 200);
});
