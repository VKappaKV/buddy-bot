import { afterEach, expect, it, vi } from 'vitest';
import { createAgentModel } from '../../src/agent/model.ts';
import { AiPaused } from '../../src/ai/budget.ts';
import { ExecutionTrace } from '../../src/execution-log.ts';
import type { Env } from '../../src/runtime/env.ts';
import { applyD1Migrations, createD1TestDatabase } from '../d1-fixture.ts';

const model = 'vendor/buddy';
const config = { BUDDY_AGENT_MODEL: model, BUDDY_OPENROUTER_API_KEY: 'test-key' };
const schema = { type: 'object', properties: {}, additionalProperties: false };
const signal = new AbortController().signal;

function completion(content = '{}', id = model, reason = 'stop') {
  return Response.json({
    model: id,
    usage: { cost: 0.0001 },
    choices: [{ finish_reason: reason, message: { content } }],
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('pins one model, isolates each prompt, and charges each role before contacting the provider', async () => {
  const { db, miniflare } = await createD1TestDatabase('buddy-agent-model');
  try {
    await applyD1Migrations(db, ['0027_ai_budget.sql', '0028_ai_budget_alerts.sql']);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const env = { DB: db, ...config, BUDDY_AI_LIMITS: '5/6/7' };
    const trace = new ExecutionTrace();
    const run = createAgentModel(env, trace, signal);
    const attempts = () => db.prepare('SELECT day_attempts FROM ai_budget').first('day_attempts');
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => completion());
    vi.stubGlobal('fetch', fetch);
    await expect(run('main', '', 'è'.repeat(40_000), schema)).rejects.toThrow();
    expect(await attempts()).toBe(0);
    for (const role of ['main', 'executor', 'reviewer'] as const) {
      const input = { text: 'private-' + role };
      const instructions = 'instructions-' + role;
      await expect(run(role, instructions, input, schema)).resolves.toEqual({});
      const [url, init] = fetch.mock.calls.at(-1)!;
      expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
      expect(init.signal).toBe(signal);
      expect(init.redirect).toBe('manual');
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer test-key');
      expect(JSON.parse(String(init.body))).toEqual({
        model,
        provider: {
          require_parameters: true,
          data_collection: 'deny',
          zdr: true,
          max_price: { prompt: 0.2, completion: 0.8, request: 0 },
        },
        max_tokens: 1024,
        messages: [
          { role: 'system', content: instructions },
          { role: 'user', content: JSON.stringify(input) },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'buddy_' + role, strict: true, schema },
        },
      });
      expect(await attempts()).toBe(fetch.mock.calls.length);
    }
    expect(trace.steps.slice(1)).toMatchObject(
      ['Buddy', 'Executor', 'Reviewer'].map((name) => ({ name, model, costUsd: 0.0001, status: 'ok' })),
    );
    expect(JSON.stringify(trace)).not.toMatch(/private-|instructions-|test-key/);
    fetch.mockResolvedValueOnce(new Response(null, { status: 402 }));
    await expect(run('executor', '', {}, schema)).rejects.toBeInstanceOf(AiPaused);
    await expect(run('reviewer', '', {}, schema)).rejects.toBeInstanceOf(AiPaused);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(await attempts()).toBe(4);
    expect(await db.prepare('SELECT stopped FROM ai_budget').first('stopped')).toBe('provider-credit');
  } finally {
    await miniflare.dispose();
  }
});

it('never sends inputs with missing credentials, a router alias, a disabled budget, or cancellation', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const env = { ...config, DB: {} as D1Database };
  const run = (overrides: Partial<Env>, cancel = signal) =>
    createAgentModel({ ...env, ...overrides }, new ExecutionTrace(), cancel)('main', '', {}, schema);
  for (const id of ['', 'OpenRouter/auto', 'openrouter/free', 'vendor/auto', 'bad/id:online'])
    await expect(run({ BUDDY_AGENT_MODEL: id })).rejects.toThrow();
  await expect(run({ BUDDY_OPENROUTER_API_KEY: '' })).rejects.toThrow();
  await expect(run({ BUDDY_AI_ENABLED: false })).rejects.toBeInstanceOf(AiPaused);
  await expect(run({}, AbortSignal.abort())).rejects.toThrow();
  await expect(
    createAgentModel(env, new ExecutionTrace(), signal)('main', 'x'.repeat(65536), {}, schema),
  ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it('cancels a stalled provider body without retaining the abort reason', async () => {
  const controller = new AbortController();
  const cancel = vi.fn();
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(
        new ReadableStream({
          pull() {
            controller.abort('private reason');
          },
          cancel,
        }),
      ),
  );
  const run = createAgentModel({ ...config, DB: {} as D1Database }, new ExecutionTrace(), controller.signal);
  await expect(run('executor', '', {}, schema)).rejects.toThrow('Buddy model unavailable');
  expect(cancel).toHaveBeenCalledOnce();
});

it('rejects malformed or oversized responses and never reflects provider content in diagnostics', async () => {
  const trace = new ExecutionTrace();
  const run = createAgentModel({ ...config, DB: {} as D1Database }, trace, signal);
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const response of [
    Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] }),
    completion('{"private":"ok"}', 'other/model'),
    completion('{}', model, 'length'),
    completion('not-json-private'),
    completion('[]'),
    completion(JSON.stringify({ value: 'x'.repeat(128 * 1024) })),
  ]) {
    fetch.mockResolvedValueOnce(response);
    await expect(run('reviewer', '', {}, schema)).rejects.toThrow('Buddy model unavailable');
  }
  expect(trace.steps.every((step) => step.status === 'error')).toBe(true);
  expect(JSON.stringify(trace)).not.toMatch(/private|other\/model/);
});
