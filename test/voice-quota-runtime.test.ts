import { readFile, readdir } from 'node:fs/promises';
import { URL } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import worker from '../src/worker.ts';

const owner = '2718';
const secret = 'voice-quota-runtime-secret';
const aiUrl =
  'https://api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ai/run/@cf/openai/whisper-large-v3-turbo';
const sentAt = Date.parse('2026-11-30T23:59:30.000Z');

function update(id: number, body: { voice: true } | { text: string }) {
  return {
    update_id: id + 1000,
    message: {
      message_id: id,
      date: Math.floor(sentAt / 1000),
      from: { id: Number(owner), is_bot: false, first_name: 'Tester' },
      chat: { id: Number(owner), type: 'private', first_name: 'Tester' },
      ...('text' in body && body.text === '/vocali'
        ? { entities: [{ type: 'bot_command', offset: 0, length: 7 }] }
        : {}),
      ...('voice' in body
        ? { voice: { file_id: `file-${id}`, file_unique_id: `unique-${id}`, duration: 1, file_size: 4 } }
        : body),
    },
  };
}

function webhook(id: number, body: { voice: true } | { text: string }) {
  return new Request('https://buddy.test/webhooks/telegram', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
    body: JSON.stringify(update(id, body)),
  });
}

describe('voice quota runtime with Miniflare D1 and Queue', () => {
  let mf: Miniflare | undefined;

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await mf?.dispose();
    mf = undefined;
  });

  it('parks an exhausted queued voice, gates later voice, and retries it at next UTC 00:01', async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: { DB: 'voice-quota-runtime' },
      queueProducers: { VOICE_QUEUE: 'voice-quota-runtime-jobs' },
    });
    const db = await mf.getD1Database('DB');
    const migrationNames = (await readdir(new URL('../migrations/', import.meta.url)))
      .filter((name) => /^\d+.*\.sql$/u.test(name))
      .sort();
    const migrations = await Promise.all(
      migrationNames.map((name) => readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8')),
    );
    const statements = migrations.flatMap((migration) =>
      migration
        .split(';')
        .map((sql) => sql.trim())
        .filter(Boolean),
    );
    await db.batch(statements.map((statement) => db.prepare(statement)));
    const queue = await mf.getQueueProducer<Record<string, unknown>>('VOICE_QUEUE');
    const queued: Record<string, unknown>[] = [];
    let quota = true;
    let aiRequests = 0;
    let telegramFileLookups = 0;
    const telegramReplies: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/getMe'))
        return Response.json({
          ok: true,
          result: { id: 12345, is_bot: true, username: 'buddy_test_bot', first_name: 'Buddy' },
        });
      if (url.includes('/getFile')) {
        telegramFileLookups += 1;
        return Response.json({ ok: true, result: { file_path: 'voice/test.ogg', file_size: 4 } });
      }
      if (url.endsWith('/voice/test.ogg')) return new Response(new Uint8Array([79, 103, 103, 83]));
      if (url === aiUrl) {
        aiRequests += 1;
        if (quota)
          return Response.json(
            { errors: [{ code: 3036, message: 'Daily free allocation exhausted' }] },
            { status: 429 },
          );
        return Response.json({ success: true, result: { text: 'Trascrizione dopo il rinnovo.' } });
      }
      if (url.endsWith('/sendMessage')) {
        const request = JSON.parse(String(init?.body)) as { text: string };
        telegramReplies.push(request.text);
        return Response.json({
          ok: true,
          result: {
            message_id: telegramReplies.length + 200,
            date: 1796083200,
            chat: { id: Number(owner), type: 'private' },
            text: request.text,
          },
        });
      }
      throw new Error(`Unexpected external request: ${url}`);
    });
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

    const env = {
      DB: db,
      TELEGRAM_USER: owner,
      TELEGRAM_TOKEN: '12345:fake-token',
      TELEGRAM_WEBHOOK_SECRET: secret,
      TELEGRAM_API_URL: 'https://telegram.test',
      BUDDY_DIARY_TIME_ZONE: 'Europe/Rome',
      BUDDY_STT_ACCOUNT_ID: 'a'.repeat(32),
      BUDDY_STT_API_TOKEN: 'local-test-token',
      VOICE_QUEUE: {
        async send(body: Record<string, unknown>) {
          await queue.send(body);
          queued.push(body);
        },
      },
    } as never;

    let fakeNow = Date.parse('2026-11-30T23:59:45.000Z');
    const NativeDate = Date;
    class ClockDate extends NativeDate {
      constructor(value?: string | number | Date) {
        if (arguments.length === 0) super(fakeNow);
        else super(value instanceof NativeDate ? value.getTime() : (value as string | number));
      }
      static now() {
        return fakeNow;
      }
    }
    const priorDate = globalThis.Date;
    vi.stubGlobal('Date', ClockDate);

    expect((await worker.fetch(webhook(701, { voice: true }) as never, env)).status).toBe(200);
    expect(queued).toHaveLength(1);
    const message = (body: Record<string, unknown>) => {
      let action = '';
      return {
        body,
        ack() {
          action = 'ack';
        },
        retry() {
          action = 'retry';
        },
        get action() {
          return action;
        },
      };
    };
    const malformed = message({ ...queued[0], messageId: '4297:701', threadId: 'telegram:4297' });
    await worker.queue!({ messages: [malformed] } as never, env);
    expect(malformed.action).toBe('retry');
    expect(telegramFileLookups).toBe(0);
    expect(aiRequests).toBe(0);
    await db
      .prepare(`CREATE TRIGGER quota_write_fixture_failure BEFORE INSERT ON voice_quota_waits
      BEGIN SELECT RAISE(ABORT, 'fixture parks must roll back'); END`)
      .run();
    const interrupted = message(queued[0]!);
    await worker.queue!({ messages: [interrupted] } as never, env);
    expect(interrupted.action).toBe('retry');
    expect(await db.prepare('SELECT message_id FROM voice_deferred_jobs').all()).toMatchObject({
      results: [],
    });
    await db.prepare('DROP TRIGGER quota_write_fixture_failure').run();

    const original = message(queued[0]!);
    await worker.queue!({ messages: [original] } as never, env);
    expect(original.action).toBe('ack');
    expect(aiRequests).toBe(2);
    expect(telegramReplies).not.toContain('Annotazione salvata.');
    expect(await db.prepare('SELECT message_id FROM diary').all()).toMatchObject({ results: [] });
    const deferred = await db
      .prepare('SELECT * FROM voice_deferred_jobs WHERE message_id=?')
      .bind(`${owner}:701`)
      .first<Record<string, unknown>>();
    expect(deferred).toMatchObject({
      owner_id: owner,
      status: 'pending',
      job_json: JSON.stringify(queued[0]),
    });
    expect(JSON.parse(String(deferred?.job_json))).toMatchObject({
      localDay: '2026-12-01',
      messageId: `${owner}:701`,
    });
    expect(
      await db.prepare('SELECT quota_until FROM voice_quota_waits WHERE owner_id=?').bind(owner).first(),
    ).toEqual({ quota_until: Date.parse('2026-12-01T00:01:00.000Z') });

    const savedId = `${owner}:700`;
    await db
      .prepare("INSERT INTO diary (channel,message_id,owner,text,receipt) VALUES ('telegram',?,?,?,'sent')")
      .bind(savedId, owner, 'Vocale già salvato')
      .run();
    const savedReplay = message({ ...queued[0], messageId: savedId });
    await worker.queue!({ messages: [savedReplay] } as never, env);
    expect(savedReplay.action).toBe('ack');
    expect(
      await db.prepare('SELECT status FROM voice_deferred_jobs WHERE message_id=?').bind(savedId).first(),
    ).toBeNull();

    expect((await worker.fetch(webhook(702, { voice: true }) as never, env)).status).toBe(200);
    const second = message(queued[1]!);
    await worker.queue!({ messages: [second] } as never, env);
    expect(second.action).toBe('ack');
    expect(aiRequests).toBe(2);
    expect(telegramFileLookups).toBe(2);
    expect((await worker.fetch(webhook(704, { text: '/vocali' }) as never, env)).status).toBe(200);
    expect(telegramReplies.at(-1)).toMatch(/Vocali in attesa · 2[\s\S]*Nuovi tentativi dopo/u);

    expect((await worker.fetch(webhook(703, { text: 'Testo durante la quota' }) as never, env)).status).toBe(
      200,
    );
    expect(telegramReplies).toContain('Annotazione salvata.');
    expect(
      await db.prepare('SELECT text FROM diary WHERE message_id=?').bind(`${owner}:703`).first(),
    ).toEqual({ text: 'Testo durante la quota' });
    expect(aiRequests).toBe(2);

    try {
      fakeNow = Date.parse('2026-12-01T00:00:59.000Z');
      await worker.scheduled!({} as never, env);
      expect(aiRequests).toBe(2);
      fakeNow = Date.parse('2026-12-01T00:01:00.000Z');
      quota = false;
      await worker.scheduled!({} as never, env);
    } finally {
      vi.stubGlobal('Date', priorDate);
    }

    expect(aiRequests).toBe(3);
    expect(telegramReplies.filter((reply) => reply === 'Annotazione salvata.')).toHaveLength(2);
    const rows = await db
      .prepare(
        'SELECT message_id, text, sent_at, local_day, audio_key, audio_bytes, receipt FROM diary ORDER BY message_id',
      )
      .all<Record<string, unknown>>();
    expect(rows.results).toHaveLength(3);
    expect(rows.results).toContainEqual({
      message_id: `${owner}:701`,
      text: 'Trascrizione dopo il rinnovo.',
      sent_at: sentAt,
      local_day: '2026-12-01',
      audio_key: null,
      audio_bytes: null,
      receipt: 'sent',
    });
    expect(rows.results).toContainEqual({
      message_id: `${owner}:703`,
      text: 'Testo durante la quota',
      sent_at: sentAt,
      local_day: '2026-12-01',
      audio_key: null,
      audio_bytes: null,
      receipt: 'sent',
    });
    const finished = await db
      .prepare('SELECT status, job_json FROM voice_deferred_jobs WHERE message_id=?')
      .bind(`${owner}:701`)
      .first();
    expect(finished).toEqual({ status: 'done', job_json: null });
    const parked = await db
      .prepare('SELECT status, job_json FROM voice_deferred_jobs WHERE message_id=?')
      .bind(`${owner}:702`)
      .first();
    expect(parked).toMatchObject({ status: 'pending' });
    expect(String(parked?.job_json)).not.toContain('audio');
  }, 15_000);
});
