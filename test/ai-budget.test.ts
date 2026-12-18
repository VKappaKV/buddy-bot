import { expect, it, vi } from 'vitest';
import {
  admitAi,
  aiBudgetStatus,
  aiPaused,
  dispatchAiBudgetAlert,
  parseAiBudget,
  resumeAi,
  stopAi,
} from '../src/ai/budget.ts';
import { openRouterService } from '../src/ai/openrouter.ts';
import { applyD1Migrations, createD1TestDatabase } from './d1-fixture.ts';

it('reserves attempts atomically, persists shutdown across UTC rollover, and retains monthly usage', async () => {
  const { db, miniflare } = await createD1TestDatabase('ai-budget');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    await applyD1Migrations(db, ['0027_ai_budget.sql', '0028_ai_budget_alerts.sql']);
    const env = { BUDDY_AI_LIMITS: '1/3/4' };
    const today = new Date('2026-12-17T23:59:59Z');
    const tomorrow = new Date('2026-12-18T00:00:00Z');
    const attempts = await Promise.all(Array.from({ length: 10 }, () => admitAi(db, env, today)));
    expect(attempts.filter(Boolean)).toHaveLength(3);
    expect(warn.mock.calls.map(([record]) => record.event)).toEqual([
      'buddy.ai.above-expected',
      'buddy.ai.daily-limit',
    ]);
    const send = vi.fn(async (_text: string) => {
      throw new Error('Unconfirmed Telegram delivery');
    });
    await Promise.all([dispatchAiBudgetAlert(db, send), dispatchAiBudgetAlert(db, send)]);
    await dispatchAiBudgetAlert(db, send);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]?.[0]).toMatch(/sopra il previsto[\s\S]*blocco automatico[\s\S]*giornaliero/);
    expect(warn).toHaveBeenCalledWith({ event: 'buddy.ai.telegram-alert-unconfirmed' });
    expect(await admitAi(db, env, tomorrow)).toBe(false);
    expect(await aiPaused(db, env)).toBe(true);
    await resumeAi(db);
    expect(await aiPaused(db, env)).toBe(false);
    expect(await admitAi(db, env, tomorrow)).toBe(true);
    expect(await admitAi(db, env, today)).toBe(false);
    expect(await aiBudgetStatus(db, env, tomorrow)).toMatch(/monthly-limit.*1\/3.*4\/4/);
    const delivered = vi.fn(async (_text: string) => undefined);
    await dispatchAiBudgetAlert(db, delivered);
    expect(delivered.mock.calls[0]?.[0]).toContain('limite mensile');

    await resumeAi(db);
    const january = new Date('2027-01-01T00:00:00Z');
    expect(await admitAi(db, env, january)).toBe(true);
    await stopAi(db, 'manual');
    expect(await admitAi(db, env, january)).toBe(false);
    await dispatchAiBudgetAlert(db, delivered);
    expect(delivered).toHaveBeenCalledOnce();
    await resumeAi(db);
    expect(await admitAi(db, { ...env, BUDDY_AI_ENABLED: false }, january)).toBe(false);
    expect(await admitAi(db, env, january)).toBe(true);
  } finally {
    warn.mockRestore();
    await miniflare.dispose();
  }
});

it('fails closed with an invalid policy or unavailable counter store', async () => {
  expect(parseAiBudget('15/40/600')).toEqual({ expected: 15, daily: 40, monthly: 600 });
  expect(parseAiBudget('15/15/600')).toBeUndefined();
  const prepare = vi.fn(() => {
    throw new Error('D1 unavailable');
  });
  const db = { prepare } as unknown as D1Database;
  expect(await admitAi(db, { BUDDY_AI_LIMITS: 'invalid' })).toBe(false);
  expect(prepare).not.toHaveBeenCalled();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    expect(await admitAi(db, { BUDDY_AI_LIMITS: '15/40/600' })).toBe(false);
    expect(warn).toHaveBeenCalledWith({ event: 'buddy.ai.budget-unavailable' });
  } finally {
    warn.mockRestore();
  }
});

it('sends price ceilings and refuses an oversized input before contacting OpenRouter', async () => {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    expect(JSON.parse(String(init?.body))).toMatchObject({
      max_tokens: 4096,
      provider: { max_price: { prompt: 0.2, completion: 0.8, request: 0 } },
    });
    return new Response(null, { status: 402 });
  });
  vi.stubGlobal('fetch', fetch);
  try {
    const service = openRouterService(
      'test-key',
      'daily-summary',
      {
        model: 'openai/gpt-oss-20b',
        fallback_model: null,
        strategy: 'price',
      },
      undefined,
      true,
    );
    const url = 'https://summarizer.internal/daily';
    const input = (text: string) => ({
      body: JSON.stringify({ sources: [{ messageId: 'budget-source', text }] }),
    });
    expect((await service.fetch(url, input('è'.repeat(40_000)))).status).toBe(413);
    expect(fetch).not.toHaveBeenCalled();
    expect((await service.fetch(url, input('Un breve appunto.'))).status).toBe(402);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
