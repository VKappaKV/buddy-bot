import { createTestApp } from 'tui';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminApi } from '../scripts/admin-tui/api.ts';
import { createAdminView } from '../scripts/admin-tui/view.ts';
import type { AiAdminState } from '../src/ai/routes.ts';
import { demoApi } from '../scripts/admin-tui/demo.ts';
import { decisionSignals } from '../scripts/admin-tui/decision-preview.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('keeps state labels and the selected tab readable without color at the minimum size', async () => {
  const view = createAdminView(demoApi(), () => undefined, true, true);
  const app = createTestApp({ ...view.options, columns: 54, rows: 22 });
  try {
    await view.load(app.frame);
    app.settle();
    expect(app.screen().join('\n')).toContain('4/4 fonti disponibili');
    expect(app.screen().slice(0, 4).join('')).not.toContain('▀');
    expect(app.screen()[4]).toContain('▸1 Infra');
    expect(app.screen()[19]).toContain('╯');
    app.press('5');
    await vi.waitFor(() => {
      app.settle();
      expect(app.screen().join('\n')).toContain('× Errore');
    });
    expect(app.screen()[4]).toContain('▸5 Esec.');
    expect(app.screen()[21]).toContain('Esc');
  } finally {
    view.stop();
  }
});

it('updates the slowest phases on selection and keeps the selected run on resize', async () => {
  const view = createAdminView(demoApi(), () => undefined, true);
  const app = createTestApp({ ...view.options, columns: 96, rows: 27 });
  const screen = () => {
    app.settle();
    return app.screen().join('\n');
  };
  try {
    app.press('5');
    await vi.waitFor(() => expect(screen()).toContain('Fasi più lunghe'));
    expect(screen()).toMatch(/Trascrizione.*520 ms[\s\S]*Decisione.*268 ms/u);
    app.press('down');
    expect(screen()).toContain('Accodamento');
    expect(screen()).not.toContain('Trascrizione');
    app.resize(78, 26);
    expect(screen()).toContain('◷ In coda');
    expect(screen()).toContain('× Errore');
    app.resize(54, 22);
    expect(screen()).not.toContain('Fasi più lunghe');
    app.press('enter');
    expect(screen()).toContain('Traccia 2d3e4f5a');
  } finally {
    view.stop();
  }
});

it('keeps only known signals in the local preview, including negation', () => {
  expect(decisionSignals('NON salvare il numero di Sara +39 333 1234567')).toEqual([
    'NEGA',
    'SALVA',
    '[DATO]',
  ]);
  expect(decisionSignals('Mostrami le attività di Marco')).toEqual(['LEGGI', 'ATTIVITÀ', '[DATO]']);
});

it.each([
  [54, 22],
  [80, 24],
])('previews locally and configures only the Decision Model at %ix%i', async (columns, rows) => {
  const api = demoApi();
  const previous = await api.control();
  const write = vi.spyOn(api, 'write');
  const catalog = vi.spyOn(api, 'catalog');
  const view = createAdminView(api, () => undefined, true);
  const app = createTestApp({ ...view.options, columns, rows });
  const screen = () => {
    app.settle();
    return app.screen().join('\n');
  };
  try {
    app.press('3');
    await vi.waitFor(() => expect(screen()).toContain('Decision Model'));
    app.press('f4');
    expect(screen()).toContain('Nessun invio al modello');
    expect(screen()).toContain('LEGGI · NOTE · OGGI');
    app.press('down');
    expect(screen()).toContain('LEGGI · ATTIVITÀ');
    app.press('down');
    expect(screen()).toContain('SALVA · NOTE · [DATO]');
    app.press('escape');
    expect(catalog).not.toHaveBeenCalled();
    app.press('enter');
    app.press('f2');
    await vi.waitFor(() => expect(screen()).toContain('example/model-context'));
    app.press('down');
    app.press('enter');
    expect(screen()).toContain('example/model-fallback');
    app.press('f2');
    await vi.waitFor(() => expect(screen()).toContain('example/model-context'));
    app.press('/');
    app.type('reasoning');
    expect(screen()).toContain('example/model-reasoning');
    app.press('enter');
    app.press('f5');
    app.press('f6');
    expect(screen()).toContain('Conferma per Decision Model');
    expect(screen()).toContain('OpenRouter riceve testo e trascrizioni.');
    expect(write).not.toHaveBeenCalled();
    app.press('enter');
    await vi.waitFor(() => expect(screen()).toContain('Configurazione aggiornata.'));
    expect((await api.control()).routes).toEqual({
      'diary-intent': {
        model: 'example/model-fallback',
        fallback_model: 'example/model-reasoning',
        strategy: 'latency',
      },
      'daily-summary': previous.routes['daily-summary'],
    });
  } finally {
    view.stop();
  }
});

it('scopes live usage to Buddy, sums endpoints by model and isolates Cloudflare failures', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-07T12:00:00Z'));
  const hash = 'a'.repeat(64);
  const item = {
    date: '2026-12-06',
    model: 'vendor/one',
    requests: 2,
    prompt_tokens: 80,
    completion_tokens: 30,
    usage: 0.125,
    byok_usage_inference: 0.25,
  };
  const fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === 'openrouter.ai') {
      if (url.pathname === `/api/v1/keys/${hash}`)
        return Response.json({ data: { usage_daily: 0.75, byok_usage_daily: 0.5 } });
      expect(url.pathname).toBe('/api/v1/activity');
      expect(url.searchParams.get('api_key_hash')).toBe(hash);
      return Response.json({
        data: [item, item, { ...item, date: '2026-12-07' }, { ...item, date: '2026-11-29' }],
      });
    }
    if (url.pathname.endsWith('/metrics'))
      return Response.json({
        success: true,
        result: { backlog_count: 7, backlog_bytes: 4096 },
      });
    const { query, variables } = JSON.parse(String(init?.body));
    if (query.includes('d1Analytics')) {
      expect(variables.day).toBe('2026-12-07');
      return Response.json({ errors: [{ message: 'private error' }] });
    }
    return Response.json({
      data: {
        viewer: { accounts: [{ workersInvocationsAdaptive: [{ sum: { requests: 12, errors: 2 } }] }] },
      },
    });
  });
  vi.stubGlobal('fetch', fetch);
  const api = createAdminApi({
    BUDDY_OPENROUTER_MANAGEMENT_KEY: 'test-management',
    BUDDY_OPENROUTER_KEY_HASH: hash,
    BUDDY_CF_ACCOUNT_ID: 'd'.repeat(32),
    BUDDY_CF_ANALYTICS_TOKEN: 'test-cloudflare',
    BUDDY_CF_WORKER: 'buddy-pilot',
    BUDDY_CF_D1_ID: 'deadbeef-0000-0000-0000-000000000001',
    BUDDY_CF_QUEUE_ID: 'c'.repeat(32),
  });
  await expect(api.models(7)).resolves.toEqual({
    value: {
      models: [{ model: 'vendor/one', requests: 4, prompt: 160, completion: 60, credits: 0.25, byok: 0.5 }],
      daily: [
        ...[30, 1, 2, 3, 4, 5].map((day) => ({
          date: day === 30 ? '2026-11-30' : `2026-12-0${day}`,
          requests: 0,
          credits: 0,
        })),
        { date: '2026-12-06', requests: 4, credits: 0.25 },
      ],
    },
  });
  await expect(api.infra()).resolves.toEqual([
    [
      'Worker',
      {
        value: {
          title: 'buddy-pilot',
          metrics: [
            ['Richieste', 12],
            ['Errori', 2],
          ],
        },
      },
    ],
    ['D1', { error: 'Dati non disponibili' }],
    [
      'Coda vocali',
      {
        value: {
          title: 'Backlog attuale',
          metrics: [
            ['Messaggi', 7],
            ['Byte', 4096],
          ],
        },
      },
    ],
    ['Coda errori', { error: 'Configurazione mancante' }],
  ]);
  await expect(api.today()).resolves.toEqual({ value: { credits: 0.75, byok: 0.5 } });
  expect(fetch).toHaveBeenCalledTimes(5);
});

it('refreshes the active screen without overlapping, and pauses routing reads while editing', async () => {
  vi.useFakeTimers();
  const api = createAdminApi({});
  const infra = (count: number): Awaited<ReturnType<typeof api.infra>> => [
    ['Worker', { value: { title: 'Test', metrics: [['Richieste', count]] } }],
  ];
  const deferredRead = () => {
    let resolve!: (value: ReturnType<typeof infra>) => void;
    const promise = new Promise<ReturnType<typeof infra>>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  };
  const next = deferredRead();
  const pending = deferredRead();
  api.infra = vi
    .fn<typeof api.infra>()
    .mockResolvedValueOnce(infra(12))
    .mockReturnValueOnce(next.promise)
    .mockReturnValueOnce(pending.promise);
  api.control = vi.fn<typeof api.control>().mockResolvedValue({
    hasApiKey: true,
    routes: { 'daily-summary': null, 'diary-intent': null },
  });
  const view = createAdminView(api, () => undefined, false);
  const app = createTestApp({ ...view.options, columns: 96, rows: 24 });
  const screen = () => {
    app.settle();
    return app.screen().join('\n');
  };
  try {
    view.start(app.frame);
    await vi.advanceTimersByTimeAsync(0);
    expect(screen()).toContain('Richieste 12');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.infra).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(api.infra).toHaveBeenCalledTimes(2);
    expect(screen()).toContain('Richieste 12');
    next.resolve(infra(21));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen()).toContain('Richieste 21');

    await vi.advanceTimersByTimeAsync(10_000);
    const signal = vi.mocked(api.infra).mock.calls[2][0];
    app.press('3');
    await vi.advanceTimersByTimeAsync(0);
    expect(signal?.aborted).toBe(true);
    expect(screen()).toContain('Rotta configurata');
    pending.resolve(infra(51));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen()).not.toContain('Richieste 51');

    app.press('enter');
    app.type('vendor/draft-model');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(api.control).toHaveBeenCalledTimes(1);
    expect(screen()).toContain('vendor/draft-model');
    app.press('escape');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(api.control).toHaveBeenCalledTimes(2);
    view.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.control).toHaveBeenCalledTimes(2);
  } finally {
    view.stop();
  }
});

it('renders the dashboards and saves or restores a route only after operator confirmation', async () => {
  const state: AiAdminState = { hasApiKey: true, routes: { 'daily-summary': null, 'diary-intent': null } };
  const api = createAdminApi({});
  api.target = 'local-test';
  api.infra = async () => [['Worker', { value: { title: 'local-test', metrics: [['Richieste', 12]] } }]];
  api.models = async () => ({
    value: {
      models: [{ model: 'vendor/main', requests: 4, prompt: 20, completion: 10, credits: 0.25, byok: 0 }],
      daily: [{ date: '2026-12-06', requests: 4, credits: 0.25 }],
    },
  });
  api.control = async () => structuredClone(state);
  api.write = vi.fn<typeof api.write>(async (use, route) => {
    state.routes[use] = route;
  });
  api.catalog = async () => [
    { id: 'vendor/main', context: 16384, input: 0.000001, output: 0.000002, request: 0 },
  ];
  const view = createAdminView(api, () => undefined, false);
  const app = createTestApp({ ...view.options, columns: 96, rows: 24 });
  const screen = () => {
    app.settle();
    return app.screen().join('\n');
  };
  await view.load(app.frame);
  expect(screen()).toContain('Richieste 12');
  app.press('2');
  await vi.waitFor(() => expect(screen()).toContain('Richieste / giorno'));
  expect(screen()).toContain('2026-12-06 UTC');
  expect(screen()).toContain('100%');
  app.press('v');
  expect(screen()).toContain('Token in');
  expect(screen()).toContain('vendor/main');
  app.resize(54, 22);
  app.press('v');
  expect(screen()).toContain('Crediti / giorno');
  expect(screen()).toContain('100%');
  app.resize(96, 24);
  app.press('4');
  await vi.waitFor(() => expect(screen()).toContain('Output / 1M'));
  app.resize(54, 22);
  expect(screen()).toContain('Prezzi per milione di token');
  expect(screen()).toContain('vendor/main');
  expect(screen()).toContain('4 Catalogo');
  app.press('/');
  app.type('absent');
  expect(screen()).toContain('Nessun modello corrispondente.');
  app.press('escape');
  app.press('3');
  await vi.waitFor(() => expect(screen()).toContain('Percorso predefinito'));
  app.press('down');
  app.press('enter');
  expect(screen()).toContain('Modello principale');
  app.type('vendor/main');
  app.press('f5');
  app.press('f6');
  expect(screen()).toContain('Conferma per Riepilogo giornaliero');
  expect(api.write).not.toHaveBeenCalled();
  app.press('enter');
  await vi.waitFor(() => expect(screen()).toContain('Configurazione aggiornata.'));
  expect(api.write).toHaveBeenCalledWith('daily-summary', {
    model: 'vendor/main',
    fallback_model: null,
    strategy: 'price',
  });
  app.press('f7');
  expect(screen()).toContain('Ripristina il percorso predefinito.');
  app.press('enter');
  await vi.waitFor(() => expect(api.write).toHaveBeenCalledWith('daily-summary', null));
  expect(state.routes['diary-intent']).toBeNull();
});

it.each([
  [54, 22],
  [80, 24],
])('keeps the selected execution open at %ix%i', async (columns, rows) => {
  const api = createAdminApi({ BUDDY_ADMIN_URL: 'https://buddy.test', BUDDY_AI_ADMIN_PASSWORD: 'test' });
  const traces = await demoApi().executions();
  const quit = vi.fn();
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    expect(url.href).toBe('https://buddy.test/admin/executions');
    expect(new Headers(init.headers).get('authorization')).toBe('Basic ' + btoa('admin:test'));
    return Response.json(traces);
  });
  vi.stubGlobal('fetch', fetch);
  const view = createAdminView(api, quit, false);
  const app = createTestApp({ ...view.options, columns, rows });
  const screen = () => {
    app.settle();
    return app.screen().join('\n');
  };
  try {
    app.press('5');
    await vi.waitFor(() => expect(screen()).toContain('In coda'));
    expect(screen()).toContain('5 Esec');
    app.press('down');
    app.press('enter');
    expect(screen()).toContain('Traccia 2d3e4f5a');
    expect(screen()).toContain('Accodamento');
    app.press('escape');
    expect(quit).not.toHaveBeenCalled();
    expect(screen()).toContain('Esecuzioni recenti');
    app.press('up');
    app.press('enter');
    expect(screen()).toContain('Origine 2d3e4f5a');
    expect(screen()).toContain('Trascrizione');
    expect(screen()).toMatch(/Trascrizione.*—/u);
    expect(screen()).toContain('0,000012');
    traces.shift();
    await view.load(app.frame);
    expect(screen()).toContain('Traccia 7f4a8d1c');
    app.press('pagedown');
    expect(screen()).toContain('Risposta');
    app.press('escape');
    expect(screen()).toContain('Esecuzioni recenti');
    app.press('escape');
    expect(quit).toHaveBeenCalledOnce();
  } finally {
    view.stop();
  }
});
