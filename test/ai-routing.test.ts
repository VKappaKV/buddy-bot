import { timingSafeEqual } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { aiAdminPath, serveAiAdmin } from '../src/ai/admin.ts';
import { parseCatalog } from '../src/ai/catalog.ts';
import { openRouterService } from '../src/ai/openrouter.ts';
import { readAiRoute } from '../src/ai/routes.ts';
import { classifyDiaryIntent } from '../src/diary/intent.ts';
import { applyD1Migrations, createD1TestDatabase } from './d1-fixture.ts';

const model = {
  id: 'vendor/primary',
  supported_parameters: ['structured_outputs'],
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  pricing: { prompt: '0.000001', completion: '0.000002' },
};

function completion(content: unknown, metrics?: { model: string; usage: { cost: number } }) {
  return Response.json({
    ...metrics,
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }],
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('allows only the admin to save a catalog route and uses the selected models and provider strategy', async () => {
  const { db, miniflare } = await createD1TestDatabase('ai-routing');
  try {
    await applyD1Migrations(db, ['0025_ai_routes.sql']);
    const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (new URL(url).pathname === '/api/v1/models')
        return Response.json({ data: [model, { ...model, id: 'vendor/fallback' }] });
      expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-key');
      expect(JSON.parse(String(init?.body))).toMatchObject({
        models: ['vendor/primary', 'vendor/fallback'],
        provider: { sort: 'latency', zdr: true, data_collection: 'deny', require_parameters: true },
        response_format: { type: 'json_schema' },
      });
      return completion({ intent: 'today' }, { model: 'vendor/fallback', usage: { cost: 0.0000021 } });
    });
    vi.stubGlobal('fetch', fetch);
    // Workerd exposes this comparison on SubtleCrypto. Node exposes the same primitive separately.
    const subtle = Object.create(crypto.subtle, { timingSafeEqual: { value: timingSafeEqual } });
    vi.spyOn(crypto, 'subtle', 'get').mockReturnValue(subtle);
    const password = 'test-secret-for-buddy-routing-panel';
    const origin = 'https://buddy.test';
    const url = origin + aiAdminPath;
    const authorization = 'Basic ' + btoa('admin:' + password);
    const serve = (req: Request) => serveAiAdmin(req, db, password, true);
    const form = new URLSearchParams({
      use: 'diary-intent',
      model: 'vendor/primary',
      fallback: 'vendor/fallback',
      strategy: 'latency',
      action: 'save',
    });
    const submit = (body: URLSearchParams, site = origin) =>
      serve(
        new Request(url, {
          method: 'POST',
          headers: { authorization, origin: site },
          body,
        }),
      );

    expect((await serve(new Request(url))).status).toBe(401);
    expect((await submit(form, 'https://other.test')).status).toBe(403);
    const unsupported = new URLSearchParams(form);
    unsupported.set('provider', 'unknown');
    expect((await submit(unsupported)).status).toBe(400);
    expect(await readAiRoute(db, 'diary-intent')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();

    expect((await submit(form)).status).toBe(303);
    const route = await readAiRoute(db, 'diary-intent');
    expect(route).toEqual({
      model: 'vendor/primary',
      fallback_model: 'vendor/fallback',
      strategy: 'latency',
    });
    expect(await readAiRoute(db, 'daily-summary')).toBeNull();
    const page = await serve(new Request(url, { headers: { authorization } }));
    expect(await page.text()).toContain('value="latency" selected');
    const asJson = { authorization, accept: 'application/json' };
    const state = await serve(new Request(url, { headers: asJson }));
    expect(await state.json()).toEqual({
      hasApiKey: true,
      routes: { 'diary-intent': route, 'daily-summary': null },
    });
    const observed = {};
    await expect(
      classifyDiaryIntent(
        'Che cosa ho scritto oggi?',
        openRouterService('test-key', 'diary-intent', route!, observed),
      ),
    ).resolves.toBe('today');
    expect(observed).toEqual({ model: 'vendor/fallback', costUsd: 0.0000021 });

    form.set('model', 'vendor/not-in-catalog');
    expect((await submit(form)).status).toBe(400);
    expect(await readAiRoute(db, 'diary-intent')).toEqual(route);
    form.set('action', 'restore');
    const restored = await serve(
      new Request(url, {
        method: 'POST',
        headers: { ...asJson, origin },
        body: form,
      }),
    );
    expect(restored.status).toBe(204);
    expect(await readAiRoute(db, 'diary-intent')).toBeNull();
  } finally {
    await miniflare.dispose();
  }
});

it('sends recap text without owner or message IDs and restores only valid source references', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = String(init?.body);
      expect(body).not.toContain('private-owner');
      expect(body).not.toContain('private-message');
      expect(JSON.parse(body)).toMatchObject({
        model: model.id,
        messages: [{ role: 'system' }, { role: 'user', content: '[{"source":0,"text":"Ho corso."}]' }],
      });
      return completion({
        text: 'Una giornata attiva.',
        facts: [
          { type: 'activity', area: null, description: 'Una corsa', source: 0 },
          { type: 'activity', area: null, description: 'Un’altra corsa', source: 4 },
        ],
      });
    }),
  );
  const service = openRouterService('test-key', 'daily-summary', {
    model: model.id,
    fallback_model: null,
    strategy: 'balanced',
  });
  const response = await service.fetch('https://summarizer.internal/daily', {
    body: JSON.stringify({
      ownerId: 'private-owner',
      sources: [{ messageId: 'private-message', sentAt: 12, text: 'Ho corso.' }],
    }),
  });
  expect(await response.json()).toEqual({
    text: 'Una giornata attiva.',
    facts: [{ type: 'activity', description: 'Una corsa', sourceNoteId: 'private-message' }],
  });
});

it('validates untrusted completion requests and provider envelopes before exposing results', async () => {
  const fetch = vi.fn(async () => completion({ intent: 'today' }));
  vi.stubGlobal('fetch', fetch);
  const metrics = {};
  const service = openRouterService(
    'key',
    'diary-intent',
    {
      model: model.id,
      fallback_model: null,
      strategy: 'balanced',
    },
    metrics,
  );
  for (const body of ['null', '{', '{"text":42}']) {
    expect((await service.fetch('https://intent.internal', { body })).status).toBe(422);
  }
  expect(fetch).not.toHaveBeenCalled();
  for (const payload of [
    null,
    { choices: {} },
    { choices: [null] },
    { choices: [{ finish_reason: 'length', message: { content: '{"intent":"save"}' } }] },
    { choices: [{ finish_reason: 'stop', message: { content: '{"intent":"unknown"}' } }] },
    { choices: [{ finish_reason: 'stop', message: { content: '{"intent":"save","extra":true}' } }] },
  ]) {
    fetch.mockImplementationOnce(async () => Response.json(payload));
    expect((await service.fetch('https://intent.internal', { body: '{"text":"hello"}' })).status).toBe(422);
  }
  fetch.mockImplementationOnce(async () =>
    completion(
      { intent: 'save' },
      {
        model: 'unexpected/model',
        usage: { cost: -1 },
      },
    ),
  );
  expect(await (await service.fetch('https://intent.internal', { body: '{"text":"hello"}' })).json()).toEqual(
    { intent: 'save' },
  );
  expect(metrics).toEqual({});
});

it('decodes catalog rows independently and tolerates missing or corrupt optional pricing', () => {
  expect(() => parseCatalog({ data: {} })).toThrow('Catalogo OpenRouter non valido.');
  expect(
    parseCatalog({
      data: [
        null,
        4,
        {},
        { ...model, architecture: null },
        { ...model, context_length: '4096', pricing: null },
        {
          ...model,
          id: 'vendor/second',
          context_length: 4096,
          pricing: { prompt: ' ', completion: -1, request: '0' },
        },
      ],
    }),
  ).toEqual([
    { id: model.id, context: null, input: null, output: null, request: 0 },
    { id: 'vendor/second', context: 4096, input: null, output: null, request: 0 },
  ]);
});

it('bounds the complete low-cost request by UTF-8 bytes and preserves unrestricted default routing', async () => {
  const bodies: string[] = [];
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    bodies.push(String(init?.body));
    return new Response(null, { status: 402 });
  });
  vi.stubGlobal('fetch', fetch);
  const route = { model: model.id, fallback_model: null, strategy: 'balanced' as const };
  const service = openRouterService('key', 'daily-summary', route, undefined, true);
  const input = (text: string) => ({ body: JSON.stringify({ sources: [{ messageId: 'source', text }] }) });
  const url = 'https://summary.internal';
  for (const body of [
    'null',
    '{"sources":[{"text":"missing ID"}]}',
    '{"sources":[{"messageId":"source","text":4}]}',
  ]) {
    expect((await service.fetch(url, { body })).status).toBe(422);
  }
  expect(fetch).not.toHaveBeenCalled();
  expect((await service.fetch(url, input(''))).status).toBe(402);
  const overhead = new TextEncoder().encode(bodies[0]).byteLength;
  expect(JSON.parse(bodies[0]).provider.max_price).toEqual({ prompt: 0.2, completion: 0.8, request: 0 });
  // Each accented character adds two UTF-8 bytes, while quotes and slashes add escaping overhead.
  const prefix = String.raw`"\è`;
  expect((await service.fetch(url, input(prefix))).status).toBe(402);
  const prefixBytes = new TextEncoder().encode(bodies.at(-1)!).byteLength - overhead;
  const exact = prefix + 'a'.repeat(64 * 1024 - overhead - prefixBytes);
  expect((await service.fetch(url, input(exact))).status).toBe(402);
  expect(new TextEncoder().encode(bodies.at(-1)!).byteLength).toBe(65536);
  const admitted = fetch.mock.calls.length;
  expect((await service.fetch(url, input(exact + 'a'))).status).toBe(413);
  expect(fetch).toHaveBeenCalledTimes(admitted);
  expect((await service.fetch(url, input('è'.repeat(40_000)))).status).toBe(413);
  expect(fetch).toHaveBeenCalledTimes(admitted);

  const unrestricted = openRouterService('key', 'daily-summary', route);
  expect((await unrestricted.fetch(url, input('è'.repeat(40_000)))).status).toBe(402);
  expect(new TextEncoder().encode(bodies.at(-1)!).byteLength).toBeGreaterThan(65536);
  expect(JSON.parse(bodies.at(-1)!).provider).not.toHaveProperty('max_price');
});
