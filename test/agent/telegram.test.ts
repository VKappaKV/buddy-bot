import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createD1TestDatabase, d1MigrationStatements } from '../d1-fixture.ts';
import { changeMemory, claimTurn, expireContext, readContext } from '../../src/agent/context.ts';
import { admitAi } from '../../src/ai/budget.ts';
import { recentExecutions } from '../../src/execution-log.ts';
import type { Env } from '../../src/runtime/env.ts';
import { createTaskStore } from '../../src/task/store.ts';
import type { VoiceJob } from '../../src/voice/job.ts';
import worker from '../../src/worker.ts';

const owner = '2718';
const bot = { id: 12345, is_bot: true, username: 'buddy_test_bot', first_name: 'Buddy' };
const soul = readFileSync(new URL('../../src/agent/Soul.md', import.meta.url), 'utf8');
const template = readFileSync(new URL('../../src/agent/Memory.md', import.meta.url), 'utf8');
type Posted = {
  text: string;
  chat_id: string;
  reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] };
};
type Call = {
  model: string;
  messages: { content: string }[];
  response_format: { json_schema: { name: string } };
};

describe('Buddy beta Telegram private chat', () => {
  let fixture: Awaited<ReturnType<typeof createD1TestDatabase>>;
  let env: Env;
  let responses: unknown[];
  let posted: Posted[];
  let calls: Call[];
  let jobs: VoiceJob[];
  beforeEach(async () => {
    fixture = await createD1TestDatabase('buddy-beta');
    const { db } = fixture;
    await db.batch((await d1MigrationStatements()).map((sql) => db.prepare(sql)));
    posted = [];
    responses = [];
    calls = [];
    jobs = [];
    env = {
      DB: db,
      BUDDY_AGENT_MODEL: 'vendor/buddy',
      BUDDY_OPENROUTER_API_KEY: 'test',
      BUDDY_AGENT_SOUL: soul,
      BUDDY_AGENT_MEMORY: template,
      TELEGRAM_API_URL: 'https://telegram.test',
      TELEGRAM_USER: owner,
      TELEGRAM_TOKEN: '12345:buddy',
      TELEGRAM_WEBHOOK_SECRET: 'beta',
      VOICE_QUEUE: {
        async send(job: VoiceJob) {
          jobs.push(job);
        },
      } as unknown as Queue<VoiceJob>,
      PILOT_VOICE_TRANSCRIBER: {
        fetch: async () => Response.json({ success: true, result: { text: 'Ho finito la bozza.' } }),
      } as unknown as Fetcher,
    };
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/getMe')) return Response.json({ ok: true, result: bot });
      if (url.endsWith('/answerCallbackQuery') || url.endsWith('/sendChatAction'))
        return Response.json({ ok: true, result: true });
      if (url.endsWith('/sendMessage')) {
        const body = JSON.parse(String(init?.body)) as Posted;
        posted.push(body);
        return Response.json({
          ok: true,
          result: {
            message_id: posted.length + 1000,
            date: Math.floor(Date.now() / 1000),
            chat: { id: Number(body.chat_id), type: 'private' },
            text: body.text,
          },
        });
      }
      if (url.includes('/getFile'))
        return Response.json({ ok: true, result: { file_path: 'voice/beta.ogg', file_size: 4 } });
      if (url.endsWith('/voice/beta.ogg')) return new Response(new Uint8Array([79, 103, 103, 83]));
      if (url === 'https://openrouter.ai/api/v1/chat/completions') {
        calls.push(JSON.parse(String(init?.body)));
        return Response.json({
          model: env.BUDDY_AGENT_MODEL,
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(responses.shift()) } }],
        });
      }
      throw new Error('Unexpected request');
    });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await fixture.miniflare.dispose();
  });

  async function send(id: number, text: string | null, data?: string, userId = owner) {
    const from = { id: Number(userId), is_bot: false, first_name: 'Tester' };
    const message = {
      message_id: id,
      date: Math.floor(Date.now() / 1000),
      chat: { id: from.id, type: 'private' },
      from: data ? bot : from,
      ...(text === '/ricordi' ? { entities: [{ type: 'bot_command', offset: 0, length: 8 }] } : {}),
      ...(text === null
        ? { voice: { file_id: 'voice', file_unique_id: 'v', duration: 1, file_size: 4 } }
        : { text }),
    };
    const update = data
      ? { callback_query: { id: String(id), data, from, chat_instance: 'buddy', message } }
      : { message };
    const request = new Request('https://buddy.test/webhooks/telegram', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'beta' },
      body: JSON.stringify({ update_id: id + 1000, ...update }),
    });
    const result = await worker.fetch(request, env);
    expect(result.status).toBe(200);
  }
  function button(label: string) {
    const data = posted
      .at(-1)
      ?.reply_markup?.inline_keyboard.flat()
      .find((b) => b.text === label)?.callback_data;
    expect(data).toBeTruthy();
    return data!;
  }
  const mainInput = () => JSON.parse(calls.at(-1)!.messages[1].content);
  const diary = () => env.DB.prepare('SELECT text FROM diary').all();
  const turns = () => env.DB.prepare('SELECT kind,excerpt,answer FROM buddy_turns ORDER BY rowid').all();

  it('requires an owner confirmation and lets the owner forget the exact quotation, including recent echoes', async () => {
    const fact = 'preferisco risposte brevi';
    responses.push(
      { action: 'remember', value: fact },
      { action: 'chat', value: 'Certo.' },
      { action: 'chat', value: 'Risposte brevi.' },
      { action: 'memory', value: '' },
      { action: 'chat', value: 'Ciao!' },
    );
    await send(10, 'Ricorda che ' + fact, undefined, '890');
    expect(calls).toHaveLength(0);
    await send(11, 'Ricorda che ' + fact);
    expect(posted.at(-1)?.text).toContain(fact);
    const keep = button('Ricorda');
    await send(12, 'Ricorda', keep, '890');
    await send(13, 'Ci sei?');
    expect(mainInput().memory).not.toContain(fact);
    await send(14, 'Ricorda', keep);
    expect(posted.at(-1)?.text).toContain('ricorderò');
    await send(15, 'Ricorda', keep);
    await send(16, 'Come preferisco le risposte?');
    expect(mainInput().memory).toBe(template.trim() + '\n- ' + fact);
    expect(mainInput().recent).toEqual([{ message: 'Ci sei?', answer: 'Certo.' }]);
    expect(calls.at(-1)?.messages[0].content).toContain(soul);
    await send(17, 'Cosa ricordi?');
    expect(posted.at(-1)?.text).toContain(fact);
    await send(18, 'Dimentica', button('Dimentica 1'));
    expect(posted.at(-1)?.text).toContain('rimosso');
    await send(19, 'Ciao');
    expect(mainInput().memory).toBe(template.trim());
    expect(mainInput().recent).toEqual([]);
    expect(JSON.stringify(await turns())).not.toContain(fact);
    expect((await diary()).results).toEqual([]);
  });

  it('keeps main, executor and reviewer isolated and only sends selected evidence once', async () => {
    const brief = 'Quali attività ho aperte?';
    const privateFact = 'vivo vicino al lago';
    responses.push(
      { action: 'remember', value: privateFact },
      { action: 'chat', value: 'Va bene.' },
      { action: 'delegate', value: brief },
      { tool: 'tasks_open' },
      { approved: [0] },
      { action: 'chat', value: 'Prego!' },
    );
    await send(20, 'Ricorda che ' + privateFact);
    await send(21, 'Ricorda', button('Ricorda'));
    await send(22, 'Conversazione privata');
    for (const [i, title] of ['Da escludere', 'Rileggere la bozza'].entries()) {
      await createTaskStore(env.DB).add({
        ownerId: owner,
        taskId: String(i),
        commandId: 'add' + i,
        title,
        createdAt: new Date(i * 1000).toISOString(),
      });
    }
    await send(23, 'Dettaglio riservato. ' + brief);
    await send(23, 'Dettaglio riservato. ' + brief);
    expect(calls.map((call) => call.response_format.json_schema.name)).toEqual([
      'buddy_main',
      'buddy_main',
      'buddy_main',
      'buddy_executor',
      'buddy_reviewer',
    ]);
    expect(new Set(calls.map((call) => call.model))).toEqual(new Set(['vendor/buddy']));
    const workers = JSON.stringify(calls.slice(-2));
    expect(workers).not.toMatch(
      /Dettaglio riservato|Conversazione privata|vivo vicino|Ricordi confermati|compagno di diario/,
    );
    expect(workers).toContain(brief);
    expect(calls.at(-2)?.messages[1].content).not.toContain('Rileggere');
    expect(calls.at(-1)?.messages[1].content).toContain('Da escludere');
    expect(posted.filter((reply) => reply.text.includes('Rileggere'))).toHaveLength(1);
    expect(posted.at(-1)?.text).not.toContain('Da escludere');
    await send(24, 'Grazie!');
    expect(JSON.stringify(mainInput())).not.toMatch(/Rileggere|Da escludere|Dettaglio riservato/);
    expect(JSON.stringify(await turns())).not.toMatch(/Rileggere|Da escludere|Dettaglio riservato/);
    expect(JSON.stringify(await recentExecutions(env.DB))).not.toMatch(/Rileggere|Da escludere|vivo vicino/);
    expect((await diary()).results).toEqual([]);
  });

  it('fails closed on invented content, unsupported tools, invalid reviews and a paused model', async () => {
    responses.push(
      { action: 'remember', value: 'inventato' },
      { action: 'delegate', value: 'dati dalla memoria' },
      { action: 'delegate', value: 'Controlla' },
      { tool: 'delete_all' },
      { action: 'delegate', value: 'Controlla' },
      { tool: 'integration_recent' },
      { approved: [0] },
      { action: 'delegate', value: 'Controlla' },
      { tool: 'integration_recent' },
      { approved: [], value: 'testo libero' },
    );
    for (let id = 30; id < 35; id++) await send(id, 'Controlla');
    env.BUDDY_AI_ENABLED = false;
    await send(35, 'Salva questo testo');
    expect(calls).toHaveLength(10);
    expect(posted).toHaveLength(6);
    expect(posted.every((reply) => reply.text.includes('Non ho salvato'))).toBe(true);
    expect(posted.at(-1)?.text).toContain('pausa');
    expect((await turns()).results.every((row) => row.kind === 'done' && row.excerpt === null)).toBe(true);
    expect((await diary()).results).toEqual([]);
  });

  it('routes a queued transcript and diary queries through the existing guarded diary path', async () => {
    responses.push(
      { action: 'save', value: '' },
      { action: 'today', value: '' },
      { action: 'clarify', value: '' },
    );
    await send(40, null);
    const message = { body: jobs[0], ack: vi.fn(), retry: vi.fn() };
    await worker.queue({ messages: [message] } as never, env);
    await worker.queue({ messages: [message] } as never, env);
    expect(message.retry).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(mainInput().message).toBe('Ho finito la bozza.');
    await send(41, 'Cosa ho annotato oggi?');
    expect(posted.at(-1)?.text).toContain('Ho finito la bozza.');
    await send(42, 'Appunti di oggi');
    await send(43, 'Salva', button('Salva come appunto'));
    expect((await diary()).results).toEqual([{ text: 'Ho finito la bozza.' }, { text: 'Appunti di oggi' }]);
  });

  it('defers a queued voice when admission stops after transcription', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    env.BUDDY_AI_LIMITS = '1/2/5';
    await admitAi(env.DB, env);
    await send(50, null);
    const message = { body: jobs[0], ack: vi.fn(), retry: vi.fn() };
    await worker.queue({ messages: [message] } as never, env);
    expect(message.ack).toHaveBeenCalledOnce();
    expect(calls).toHaveLength(0);
    expect((await turns()).results).toEqual([]);
    expect(await env.DB.prepare('SELECT status FROM voice_deferred_jobs').first('status')).toBe('pending');
    expect(posted).toHaveLength(0);
  });

  it('can forget locally while paused and rejects stale replies and legacy replays', async () => {
    const fact = 'preferisco *due* esempi';
    responses.push({ action: 'remember', value: fact }, { action: 'chat', value: 'Ciao!' });
    await send(51, 'Ricorda che ' + fact);
    expect(posted.at(-1)?.text).toContain('\\*due\\*');
    await send(52, 'Ricorda', button('Ricorda'));
    await send(53, 'Ciao');
    const { memory } = await readContext(env.DB, owner);
    expect(memory).toHaveLength(1);
    env.BUDDY_AI_ENABLED = false;
    await send(54, '/ricordi');
    await send(55, 'Dimentica', button('Dimentica 1'));
    expect((await readContext(env.DB, owner)).memory).toEqual([]);
    const msg = { channel: 'telegram', userId: owner, id: '2718:56', text: 'msg' } as const;
    expect(
      await claimTurn(
        env.DB,
        msg,
        { kind: 'chat', excerpt: 'msg', answer: fact },
        undefined,
        Date.now(),
        memory,
      ),
    ).toBe(false);
    delete env.BUDDY_AGENT_MODEL;
    await send(53, 'Ciao');
    expect((await diary()).results).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it('discards rejected proposals, blocks secret-like quotations and respects reviewer refusal', async () => {
    const task = 'Leggi le attività';
    responses.push(
      { action: 'remember', value: 'scrivo in italiano' },
      { action: 'remember', value: 'ghp_private' },
      { action: 'delegate', value: task },
      { tool: 'tasks_open' },
      { approved: [] },
    );
    await send(61, 'Ricorda che scrivo in italiano');
    const keep = button('Ricorda');
    await send(62, 'Scarta', button('Scarta'));
    await send(63, 'Ricorda', keep);
    await send(64, 'Ricorda ghp_private');
    expect(posted.at(-1)?.text).toContain('Non ho salvato');
    await send(65, task);
    expect(posted.at(-1)?.text).toContain('elementi sufficienti');
    expect(JSON.stringify(await turns())).not.toMatch(/italiano|ghp_private/);
  });

  it('enforces expiry, ownership, replay and voice fences on the write itself', async () => {
    const msg = { channel: 'telegram', userId: owner, id: '2718:1', text: 'msg' } as const;
    const db = env.DB;
    const request = { kind: 'pending', excerpt: 'dato privato' } as const;
    const now = 100;
    expect(
      await claimTurn(db, msg, request, { ownerId: owner, messageId: msg.id, fixedOwnerId: '890' }, now),
    ).toBe(false);
    const claims = await Promise.all([
      claimTurn(db, msg, request, undefined, now),
      claimTurn(db, msg, request, undefined, now),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    await changeMemory(db, '890', msg.id, 'memory-keep', now);
    expect((await readContext(db, owner, now)).memory).toEqual([]);
    await claimTurn(
      db,
      { ...msg, id: '2718:2' },
      { kind: 'chat', excerpt: 'testo privato', answer: 'risposta' },
      undefined,
      now,
    );
    const expiry = now + 15 * 60000;
    await changeMemory(db, owner, msg.id, 'memory-keep', expiry);
    expect((await readContext(db, owner, expiry)).memory).toEqual([]);
    expect((await readContext(db, owner, expiry)).recent).toEqual([]);
    await expireContext(db, expiry);
    expect(JSON.stringify(await turns())).not.toMatch(/privato|risposta/);
  });
});
