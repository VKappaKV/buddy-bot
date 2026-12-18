import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Miniflare } from 'miniflare';
import { d1MigrationStatements, createD1TestDatabase } from '../d1-fixture.ts';
import worker from '../../src/worker.ts';
import type { Env } from '../../src/runtime/env.ts';
import { createDiaryIntentStore } from '../../src/diary/intent.ts';
import { createDailySummarizerGate } from '../../src/daily/summarizer/gate.ts';
import { createTelegramSummarizer } from '../../src/telegram/ai.ts';
import { admitAi } from '../../src/ai/budget.ts';
import { saveAiRoute } from '../../src/ai/routes.ts';
import { recentExecutions } from '../../src/execution-log.ts';
import type { VoiceJob } from '../../src/voice/job.ts';

const owner = '2718';
const secret = 'runtime-budget-secret';
const route = { model: 'openai/preferred', fallback_model: 'openai/fallback', strategy: 'price' } as const;

describe('AI budget at the refactored worker boundaries', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  let env: Env;
  let replies: string[];
  let recipients: string[];
  let jobs: VoiceJob[];
  let openRouter: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(async () => {
    const fixture = await createD1TestDatabase('runtime-ai-budget');
    mf = fixture.miniflare;
    db = fixture.db;
    await db.batch((await d1MigrationStatements()).map((statement) => db.prepare(statement)));
    replies = [];
    recipients = [];
    jobs = [];
    openRouter = vi.fn<typeof fetch>();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/getMe'))
        return Response.json({
          ok: true,
          result: {
            id: 12345,
            is_bot: true,
            username: 'buddy_budget_test',
            first_name: 'Buddy',
          },
        });
      if (url.endsWith('/sendChatAction')) return Response.json({ ok: true, result: true });
      if (url.endsWith('/sendMessage')) {
        const body = JSON.parse(String(init?.body)) as { text: string; chat_id: string };
        replies.push(body.text);
        recipients.push(body.chat_id);
        return Response.json({
          ok: true,
          result: {
            message_id: replies.length + 1000,
            date: Math.floor(Date.now() / 1000),
            chat: { id: Number(body.chat_id), type: 'private' },
            text: body.text,
          },
        });
      }
      if (url === 'https://openrouter.ai/api/v1/chat/completions') return openRouter(input, init);
      if (url.includes('/getFile'))
        return Response.json({ ok: true, result: { file_path: 'voice/budget.ogg', file_size: 4 } });
      if (url.endsWith('/voice/budget.ogg')) return new Response(new Uint8Array([79, 103, 103, 83]));
      throw new Error(`Unexpected external request: ${url}`);
    });
    env = {
      DB: db as unknown as D1Database,
      TELEGRAM_USER: owner,
      TELEGRAM_TOKEN: '12345:budget',
      TELEGRAM_WEBHOOK_SECRET: secret,
      TELEGRAM_API_URL: 'https://telegram.test',
      BUDDY_DIARY_TIME_ZONE: 'Europe/Rome',
      BUDDY_AI_LIMITS: '2/10/20',
      VOICE_QUEUE: {
        async send(job: VoiceJob) {
          jobs.push(job);
        },
      } as unknown as Queue<VoiceJob>,
    };
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await mf.dispose();
  });

  async function send(id: number, text: string | null, user = owner, chatType = 'private') {
    const command = text?.startsWith('/') ? text.split(/\s/u)[0] : undefined;
    const response = await worker.fetch(
      new Request('https://buddy.test/webhooks/telegram', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
        body: JSON.stringify({
          update_id: id + 1000,
          message: {
            message_id: id,
            date: Math.floor(Date.now() / 1000),
            from: { id: Number(user), is_bot: false, first_name: 'Owner' },
            chat: { id: Number(user), type: chatType, first_name: 'Owner' },
            ...(command ? { entities: [{ type: 'bot_command', offset: 0, length: command.length }] } : {}),
            ...(text === null
              ? {
                  voice: { file_id: `file-${id}`, file_unique_id: `unique-${id}`, duration: 1, file_size: 4 },
                }
              : { text }),
          },
        }),
      }),
      env,
    );
    expect(response.status).toBe(200);
  }

  async function consume(job: VoiceJob) {
    const ack = vi.fn();
    const retry = vi.fn();
    await worker.queue({ messages: [{ body: job, ack, retry }] } as never, env);
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  }

  const budget = () =>
    db
      .prepare('SELECT day_attempts,stopped FROM ai_budget WHERE id=1')
      .first<{ day_attempts: number; stopped: string | null }>();

  it('saves denied text, reuses recorded intent, and restricts budget commands to the private owner', async () => {
    const classify = vi.fn(async () => Response.json({ intent: 'today' }));
    env.DIARY_INTENT_CLASSIFIER = { fetch: classify } as unknown as Fetcher;
    env.BUDDY_AI_ENABLED = false;
    await send(101, 'AI disabled note');
    env.BUDDY_AI_ENABLED = true;
    await db.prepare("UPDATE ai_budget SET stopped='manual' WHERE id=1").run();
    await send(102, 'Paused note');
    expect(classify).not.toHaveBeenCalled();
    expect(await db.prepare('SELECT COUNT(*) AS count FROM diary').first('count')).toBe(2);
    expect(await db.prepare('SELECT COUNT(*) AS count FROM diary_intents').first('count')).toBe(0);
    await createDiaryIntentStore(env.DB).getOrCreate({
      ownerId: owner,
      messageId: `${owner}:103`,
      intent: 'today',
    });
    await send(103, 'Already classified request');
    expect(replies.at(-1)).toContain('Paused note');
    expect(classify).not.toHaveBeenCalled();
    for (const [index, command] of ['/ai_budget', '/ai_pausa', '/ai_riprendi'].entries()) {
      const before = replies.length;
      await send(110 + index * 2, command, '9999');
      await send(111 + index * 2, command, owner, 'group');
      expect(replies).toHaveLength(before);
      expect((await budget())?.stopped).toBe('manual');
    }
    env.BUDDY_AI_ENABLED = false;
    await send(106, '/ai_riprendi');
    expect((await budget())?.stopped).toBe('manual');
    env.BUDDY_AI_ENABLED = true;
    await send(107, '/ai_budget');
    expect(replies.at(-1)).toContain('in pausa (manual)');
    await send(108, '/ai_riprendi');
    expect((await budget())?.stopped).toBeNull();
    await send(116, '/ai_pausa', '9999');
    await send(117, '/ai_pausa', owner, 'group');
    expect((await budget())?.stopped).toBeNull();
    await send(102, 'Paused note');
    expect(classify).not.toHaveBeenCalled();
    expect((await budget())?.day_attempts).toBe(0);
    await send(109, '/ai_pausa');
    expect((await budget())?.stopped).toBe('manual');
  });

  it('preserves selected models and telemetry, and stops protected OpenRouter calls after 402', async () => {
    env.BUDDY_OPENROUTER_API_KEY = 'test-key';
    await saveAiRoute(env.DB, 'diary-intent', route);
    openRouter
      .mockResolvedValueOnce(
        Response.json({
          model: route.fallback_model,
          usage: { cost: 0.0001 },
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ intent: 'today' }) } }],
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 402 }));
    await send(201, 'Read today');
    expect(JSON.parse(String(openRouter.mock.calls[0]?.[1]?.body))).toMatchObject({
      models: [route.model, route.fallback_model],
      provider: { sort: 'price', max_price: { prompt: 0.2, completion: 0.8, request: 0 } },
    });
    const trace = (await recentExecutions(env.DB))[0];
    expect(trace?.intent).toBe('today');
    expect(replies.at(-1)).toBe('Oggi non hai ancora annotato nulla.');
    expect(trace?.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Decisione',
          status: 'ok',
          model: route.fallback_model,
          costUsd: 0.0001,
        }),
      ]),
    );
    await send(202, 'Provider credit exhausted');
    expect(await budget()).toEqual({ day_attempts: 2, stopped: 'provider-credit' });
    await send(203, 'Plain note after provider shutdown');
    expect(openRouter).toHaveBeenCalledTimes(2);
    expect(
      await db.prepare('SELECT text FROM diary WHERE message_id=?').bind(`${owner}:203`).first('text'),
    ).toBe('Plain note after provider shutdown');
    expect(await env.DB.prepare('SELECT model,fallback_model,strategy FROM ai_routes').first()).toEqual(
      route,
    );
    await worker.scheduled({ scheduledTime: Date.now() } as ScheduledController, env);
    expect(replies.at(-1)).toMatch(/blocco automatico[\s\S]*OpenRouter[\s\S]*402/);
    expect(recipients.at(-1)).toBe(owner);
  });

  it('sends one daily warning and one automatic stop to the paired private chat despite repeated ticks', async () => {
    env.BUDDY_AI_LIMITS = '1/3/8';
    await db.prepare("INSERT INTO test_owners(channel,user_id) VALUES ('telegram',?)").bind(owner).run();
    delete env.TELEGRAM_USER;
    const now = new Date();
    const tick = () => worker.scheduled({ scheduledTime: now.getTime() } as ScheduledController, env);
    const attempt = () => admitAi(env.DB, env, now);
    expect(await attempt()).toBe(true);
    await tick();
    expect(replies).toHaveLength(0);
    expect(await attempt()).toBe(true);
    expect(await attempt()).toBe(true);
    await Promise.all([tick(), tick()]);
    expect(replies).toHaveLength(1);
    expect(await attempt()).toBe(false);
    expect(await attempt()).toBe(false);
    await Promise.all([tick(), tick()]);
    await tick();
    expect(replies).toEqual([
      expect.stringContaining('Uso AI sopra il previsto'),
      expect.stringContaining('blocco automatico'),
    ]);
    expect(recipients).toEqual([owner, owner]);
  });

  it('admits summaries only after the gate and does not apply OpenRouter credit shutdown to a default service', async () => {
    const fetchSummary = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ text: 'Recap', facts: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 402 }));
    env.DAILY_SUMMARIZER = { fetch: fetchSummary } as unknown as Fetcher;
    const summarize = (await createTelegramSummarizer(env))!;
    const input = {
      ownerId: owner,
      localDay: '2026-12-01',
      version: 1,
      sources: [{ messageId: 'source', sentAt: Date.now(), text: 'A note' }],
    };
    const gate = createDailySummarizerGate(env.DB);
    await gate.claim('held', Date.now(), Date.now() + 60_000);
    await expect(summarize(input)).rejects.toThrow();
    expect((await budget())?.day_attempts).toBe(0);
    expect(fetchSummary).not.toHaveBeenCalled();
    await gate.release('held');
    await expect(summarize(input)).resolves.toEqual({ text: 'Recap', facts: [] });
    await expect(summarize(input)).rejects.toThrow();
    expect(await budget()).toEqual({ day_attempts: 2, stopped: null });
    await db.prepare("UPDATE ai_budget SET stopped='manual' WHERE id=1").run();
    await expect(summarize(input)).rejects.toThrow();
    expect(fetchSummary).toHaveBeenCalledTimes(2);
    expect((await budget())?.day_attempts).toBe(2);
  });

  it('defers paused voice without quota, finishes pending receipts, and recovers once after resume', async () => {
    const transcribe = vi.fn(async () =>
      Response.json({ success: true, result: { text: 'Recovered voice' } }),
    );
    env.PILOT_VOICE_TRANSCRIBER = { fetch: transcribe } as unknown as Fetcher;
    await send(301, '/ai_pausa');
    await send(302, null);
    expect(jobs).toHaveLength(1);
    const beforeConsume = Date.now();
    await consume(jobs[0]!);
    const afterConsume = Date.now();
    await consume(jobs[0]!);
    const retryAt = await db
      .prepare('SELECT next_attempt_at FROM voice_deferred_jobs WHERE message_id=?')
      .bind(`${owner}:302`)
      .first<number>('next_attempt_at');
    expect(retryAt).toBeGreaterThanOrEqual(beforeConsume + 300_000);
    expect(retryAt).toBeLessThanOrEqual(afterConsume + 300_000);
    expect(transcribe).not.toHaveBeenCalled();
    expect(await db.prepare('SELECT COUNT(*) AS count FROM voice_quota_waits').first('count')).toBe(0);
    expect(
      await db
        .prepare('SELECT status,lease_token FROM voice_deferred_jobs WHERE message_id=?')
        .bind(`${owner}:302`)
        .first(),
    ).toEqual({ status: 'pending', lease_token: null });
    await db
      .prepare("INSERT INTO diary(channel,message_id,owner,text,receipt) VALUES ('telegram',?,?,?,'pending')")
      .bind(`${owner}:303`, owner, 'Already saved')
      .run();
    await consume({ ...jobs[0]!, messageId: `${owner}:303` });
    expect(
      await db.prepare('SELECT receipt FROM diary WHERE message_id=?').bind(`${owner}:303`).first('receipt'),
    ).toBe('sent');
    await db.prepare('UPDATE voice_deferred_jobs SET next_attempt_at=0').run();
    await db
      .prepare(`INSERT INTO voice_deferred_jobs(owner_id,message_id,job_json,status,next_attempt_at,expires_at,created_at)
      VALUES (?,?,'{}','pending',0,0,0)`)
      .bind(owner, `${owner}:304`)
      .run();
    const tick = () => worker.scheduled({ scheduledTime: Date.now() } as ScheduledController, env);
    await tick();
    expect(
      await db
        .prepare('SELECT status FROM voice_deferred_jobs WHERE message_id=?')
        .bind(`${owner}:304`)
        .first('status'),
    ).toBe('expired');
    expect(
      await db
        .prepare('SELECT lease_token FROM voice_deferred_jobs WHERE message_id=?')
        .bind(`${owner}:302`)
        .first('lease_token'),
    ).toBeNull();
    expect(transcribe).not.toHaveBeenCalled();
    await send(305, '/ai_riprendi');
    await tick();
    await tick();
    await consume(jobs[0]!);
    expect(transcribe).toHaveBeenCalledOnce();
    expect(await budget()).toEqual({ day_attempts: 1, stopped: null });
    expect(
      await db
        .prepare('SELECT status,job_json FROM voice_deferred_jobs WHERE message_id=?')
        .bind(`${owner}:302`)
        .first(),
    ).toEqual({ status: 'done', job_json: null });
    expect(await db.prepare('SELECT COUNT(*) AS count FROM voice_quota_waits').first('count')).toBe(0);
    expect(
      await db
        .prepare('SELECT COUNT(*) AS count FROM diary WHERE message_id=?')
        .bind(`${owner}:302`)
        .first('count'),
    ).toBe(1);
    expect(
      (await recentExecutions(env.DB)).some(
        (trace) => trace.input === 'voice' && trace.status === 'deferred',
      ),
    ).toBe(true);
  });
});
