import { fetchCatalog, openRouterApi, type CatalogModel } from '../../src/ai/catalog.ts';
import {
  aiAdminPath,
  aiUses,
  parseRoute,
  type AiAdminState,
  type AiRoute,
  type AiUse,
} from '../../src/ai/routes.ts';
import { cancelBody, readProviderBody } from '../../src/provider-body.ts';
import { decodeExecutions, executionsPath } from '../../src/executions.ts';

type CloudflarePanel = { title: string; metrics: [string, number][] };
export type ModelUsage = {
  model: string;
  requests: number;
  prompt: number;
  completion: number;
  credits: number;
  byok: number;
};
export type DailyUsage = { date: string; requests: number; credits: number };
export type WindowDays = 1 | 7 | 30;
type Env = Record<string, string | undefined>;
type Result<T> = { value: T } | { error: string };
const cloudflareApi = 'https://api.cloudflare.com/client/v4';
const dayMs = 86_400_000;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
const hex = (value: string | undefined, length: number) =>
  value?.length === length && /^[a-f0-9]+$/iu.test(value);

function sum(rows: unknown, fields: string[]) {
  if (!Array.isArray(rows)) throw new Error('Dati Cloudflare inattesi.');
  return fields.map((field) =>
    rows.reduce<number>((total, row: unknown) => {
      const value = isObject(row) && isObject(row.sum) ? row.sum[field] : null;
      if (!isCount(value)) throw new Error('Metrica Cloudflare mancante.');
      return total + value;
    }, 0),
  );
}

async function json(response: Response): Promise<unknown> {
  if (!response.ok) {
    cancelBody(response.body);
    throw new Error(`HTTP ${response.status}`);
  }
  const body = await readProviderBody(response.body, 4 * 1024 * 1024);
  if (!body) throw new Error('Risposta vuota o troppo grande.');
  return JSON.parse(new TextDecoder().decode(body));
}

function failure(error: unknown) {
  if (error instanceof Error && /^HTTP \d{3}$/u.test(error.message)) return error.message;
  if (error instanceof Error && /^(AbortError|TimeoutError)$/u.test(error.name)) return 'Tempo scaduto';
  return 'Dati non disponibili';
}

async function source<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { value: await fn() };
  } catch (error) {
    return { error: failure(error) };
  }
}

function utcWindow(days: WindowDays, now: Date) {
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return {
    start: new Date(end - days * dayMs).toISOString().slice(0, 10),
    last: new Date(end - dayMs).toISOString().slice(0, 10),
  };
}

export function aggregateActivity(payload: unknown, days: WindowDays, now: Date) {
  if (!isObject(payload) || !Array.isArray(payload.data)) throw new Error('Dati OpenRouter inattesi.');
  const { start, last } = utcWindow(days, now);
  const firstDay = Date.parse(start);
  const daily: DailyUsage[] = Array.from({ length: days }, (_, index) => ({
    date: new Date(firstDay + index * dayMs).toISOString().slice(0, 10),
    requests: 0,
    credits: 0,
  }));
  const byDay = new Map(daily.map((bucket) => [bucket.date, bucket]));
  const grouped = new Map<string, ModelUsage>();
  for (const row of payload.data as unknown[]) {
    if (!isObject(row) || typeof row.date !== 'string' || typeof row.model !== 'string')
      throw new Error('Dati OpenRouter inattesi.');
    const day = row.date.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) throw new Error('Data OpenRouter inattesa.');
    if (day < start || day > last) continue;
    const { model, requests, prompt_tokens, completion_tokens, usage, byok_usage_inference = 0 } = row;
    if (
      !isCount(requests) ||
      !isCount(prompt_tokens) ||
      !isCount(completion_tokens) ||
      !isCount(usage) ||
      !isCount(byok_usage_inference)
    )
      throw new Error('Metrica OpenRouter non valida.');
    const bucket = byDay.get(day);
    if (!bucket) throw new Error('Data OpenRouter inattesa.');
    bucket.requests += requests;
    bucket.credits += usage;
    const entry = grouped.get(model) ?? { model, requests: 0, prompt: 0, completion: 0, credits: 0, byok: 0 };
    entry.requests += requests;
    entry.prompt += prompt_tokens;
    entry.completion += completion_tokens;
    entry.credits += usage;
    entry.byok += byok_usage_inference;
    grouped.set(model, entry);
  }
  const models = [...grouped.values()].sort(
    (a, b) => b.credits - a.credits || b.requests - a.requests || a.model.localeCompare(b.model),
  );
  return { models, daily };
}

function readAdminState(value: unknown): AiAdminState {
  if (!isObject(value) || typeof value.hasApiKey !== 'boolean' || !isObject(value.routes))
    throw new Error('Il Worker non ha restituito la configurazione AI.');
  const routes = Object.fromEntries(
    Object.keys(aiUses).map((id) => {
      const route = (value.routes as Record<string, unknown>)[id];
      if (route === null) return [id, null];
      if (
        !isObject(route) ||
        (route.provider !== undefined && route.provider !== 'openrouter') ||
        typeof route.model !== 'string' ||
        typeof route.strategy !== 'string' ||
        (route.fallback_model !== null && typeof route.fallback_model !== 'string')
      )
        throw new Error('Il Worker ha restituito una rotta non valida.');
      const parsed = parseRoute(route.model, route.fallback_model ?? '', route.strategy);
      if (!parsed) throw new Error('Il Worker ha restituito una rotta non valida.');
      return [id, parsed];
    }),
  ) as AiAdminState['routes'];
  return { hasApiKey: value.hasApiKey, routes };
}

export function createAdminApi(env: Env) {
  const account = env.BUDDY_CF_ACCOUNT_ID;
  const cloudflareToken = env.BUDDY_CF_ANALYTICS_TOKEN;
  const script = env.BUDDY_CF_WORKER;
  const database = env.BUDDY_CF_D1_ID;
  const queues = [env.BUDDY_CF_QUEUE_ID, env.BUDDY_CF_DLQ_ID];
  const management = env.BUDDY_OPENROUTER_MANAGEMENT_KEY;
  const keyHash = env.BUDDY_OPENROUTER_KEY_HASH;
  const target = env.BUDDY_ADMIN_URL;
  const password = env.BUDDY_AI_ADMIN_PASSWORD;

  const request = (url: string | URL, init: RequestInit = {}) => {
    const timeout = AbortSignal.timeout(15_000);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return fetch(url, { ...init, redirect: 'manual', signal });
  };

  async function graphql(
    query: string,
    vars: Record<string, string>,
    dataset: string,
    fields: string[],
    signal?: AbortSignal,
  ) {
    const data = await json(
      await request(cloudflareApi + '/graphql', {
        method: 'POST',
        headers: { authorization: `Bearer ${cloudflareToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ query, variables: { ...vars, account } }),
        signal,
      }),
    );
    if (
      !isObject(data) ||
      (Array.isArray(data.errors) && data.errors.length) ||
      !isObject(data.data) ||
      !isObject(data.data.viewer) ||
      !Array.isArray(data.data.viewer.accounts) ||
      !isObject(data.data.viewer.accounts[0])
    )
      throw new Error('Cloudflare Analytics non disponibile.');
    return sum(data.data.viewer.accounts[0][dataset], fields);
  }

  function workerRequest(form?: URLSearchParams, signal?: AbortSignal, path = aiAdminPath) {
    if (!target || !password) throw new Error('Imposta BUDDY_ADMIN_URL e BUDDY_AI_ADMIN_PASSWORD.');
    const origin = new URL(target);
    if (
      (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && origin.hostname === '127.0.0.1')) ||
      origin.username ||
      origin.password ||
      origin.pathname !== '/' ||
      origin.search ||
      origin.hash
    )
      throw new Error('BUDDY_ADMIN_URL deve essere una origine HTTPS o HTTP su 127.0.0.1.');
    return request(new URL(path, origin), {
      headers: {
        accept: 'application/json',
        authorization: 'Basic ' + btoa('admin:' + password),
        ...(form ? { origin: origin.origin } : {}),
      },
      ...(form ? { method: 'POST', body: form } : {}),
      signal,
    });
  }

  return {
    async infra(signal?: AbortSignal): Promise<[string, Result<CloudflarePanel>][]> {
      const end = new Date();
      const start = new Date(end.getTime() - dayMs);
      const cloudflare = hex(account, 32) && cloudflareToken;
      const metric = (
        title: string,
        ready: unknown,
        task: () => Promise<CloudflarePanel>,
      ): Promise<[string, Result<CloudflarePanel>]> =>
        (ready ? source(task) : Promise.resolve({ error: 'Configurazione mancante' })).then((result) => [
          title,
          result,
        ]);
      return Promise.all([
        metric('Worker', cloudflare && script, async () => {
          const [requests, errors] = await graphql(
            `
              query ($account: string!, $id: string!, $start: Time!, $end: Time!) {
                viewer {
                  accounts(filter: { accountTag: $account }) {
                    workersInvocationsAdaptive(
                      limit: 1
                      filter: { scriptName: $id, datetime_geq: $start, datetime_leq: $end }
                    ) {
                      sum {
                        requests
                        errors
                      }
                    }
                  }
                }
              }
            `,
            { id: script!, start: start.toISOString(), end: end.toISOString() },
            'workersInvocationsAdaptive',
            ['requests', 'errors'],
            signal,
          );
          return {
            title: script!,
            metrics: [
              ['Richieste', requests],
              ['Errori', errors],
            ],
          };
        }),
        metric('D1', cloudflare && database && /^[a-f0-9-]{36}$/iu.test(database), async () => {
          const fields = ['readQueries', 'writeQueries', 'rowsRead', 'rowsWritten'];
          const [reads, writes, scanned, changed] = await graphql(
            `
              query ($account: string!, $id: string!, $day: Date!) {
                viewer {
                  accounts(filter: { accountTag: $account }) {
                    d1AnalyticsAdaptiveGroups(
                      limit: 1
                      filter: { databaseId: $id, date_geq: $day, date_leq: $day }
                    ) {
                      sum {
                        readQueries
                        writeQueries
                        rowsRead
                        rowsWritten
                      }
                    }
                  }
                }
              }
            `,
            { id: database!, day: end.toISOString().slice(0, 10) },
            'd1AnalyticsAdaptiveGroups',
            fields,
            signal,
          );
          return {
            title: 'Oggi UTC',
            metrics: [
              ['Query lettura', reads],
              ['Query scrittura', writes],
              ['Righe lette', scanned],
              ['Righe scritte', changed],
            ],
          };
        }),
        ...queues.map((id, index) =>
          metric(index ? 'Coda errori' : 'Coda vocali', cloudflare && hex(id, 32), async () => {
            const data = await json(
              await request(`${cloudflareApi}/accounts/${account}/queues/${id}/metrics`, {
                headers: { authorization: `Bearer ${cloudflareToken}` },
                signal,
              }),
            );
            if (
              !isObject(data) ||
              data.success !== true ||
              !isObject(data.result) ||
              !isCount(data.result.backlog_count) ||
              !isCount(data.result.backlog_bytes)
            )
              throw new Error('Backlog Cloudflare non disponibile.');
            return {
              title: 'Backlog attuale',
              metrics: [
                ['Messaggi', data.result.backlog_count],
                ['Byte', data.result.backlog_bytes],
              ],
            };
          }),
        ),
      ]);
    },
    async models(days: WindowDays, signal?: AbortSignal) {
      if (!management || !hex(keyHash, 64))
        return { error: 'Configura la chiave di gestione e l’hash della chiave Buddy.' };
      return source(async () => {
        const now = new Date();
        const url = new URL(openRouterApi + '/activity');
        url.searchParams.set('api_key_hash', keyHash!);
        if (days === 1) url.searchParams.set('date', utcWindow(1, now).last);
        return aggregateActivity(
          await json(
            await request(url, {
              headers: { authorization: `Bearer ${management}` },
              signal,
            }),
          ),
          days,
          now,
        );
      });
    },
    async today(signal?: AbortSignal): Promise<Result<{ credits: number; byok: number }>> {
      if (!management || !hex(keyHash, 64)) return { error: 'Configurazione mancante' };
      return source(async () => {
        const payload = await json(
          await request(`${openRouterApi}/keys/${keyHash}`, {
            headers: { authorization: `Bearer ${management}` },
            signal,
          }),
        );
        const key = isObject(payload) ? payload.data : null;
        if (!isObject(key) || !isCount(key.usage_daily) || !isCount(key.byok_usage_daily))
          throw new Error('Dati OpenRouter inattesi.');
        return { credits: key.usage_daily, byok: key.byok_usage_daily };
      });
    },
    async executions(signal?: AbortSignal) {
      const response = await workerRequest(undefined, signal, executionsPath);
      const data = await json(response);
      try {
        return decodeExecutions(data);
      } catch {
        throw new Error('Dati delle esecuzioni non validi.');
      }
    },
    async control(signal?: AbortSignal) {
      const response = await workerRequest(undefined, signal);
      if (response.ok && !response.headers.get('content-type')?.includes('application/json')) {
        cancelBody(response.body);
        throw new Error('Il Worker deve essere aggiornato per supportare la TUI.');
      }
      return readAdminState(await json(response));
    },
    async write(use: AiUse, route: AiRoute | null) {
      const form = new URLSearchParams({
        use,
        action: route ? 'save' : 'restore',
        ...(route
          ? { model: route.model, fallback: route.fallback_model ?? '', strategy: route.strategy }
          : {}),
      });
      const response = await workerRequest(form);
      cancelBody(response.body);
      if (response.status !== 204) {
        if (response.status === 400)
          throw new Error('Il Worker ha rifiutato la rotta. Verifica modelli, strategia e chiave.');
        if (response.status === 503)
          throw new Error('Il Worker o il catalogo è temporaneamente indisponibile.');
        if (response.status >= 300 && response.status < 400)
          throw new Error('Il Worker deve essere aggiornato per supportare la TUI.');
        throw new Error(`Salvataggio rifiutato (HTTP ${response.status}).`);
      }
    },
    catalog: fetchCatalog,
    target: target
      ? (() => {
          try {
            return new URL(target).host;
          } catch {
            return 'Origine non valida';
          }
        })()
      : 'Origine da configurare',
  };
}

export type AdminApi = ReturnType<typeof createAdminApi>;
export type Infra = Awaited<ReturnType<AdminApi['infra']>>;
export type Usage = Awaited<ReturnType<AdminApi['models']>>;
export type { CatalogModel };
