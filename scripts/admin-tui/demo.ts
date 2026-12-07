import { aiUses, type AiAdminState } from '../../src/ai/routes.ts';
import { aggregateActivity, type AdminApi, type CatalogModel, type Infra } from './api.ts';

export function demoApi(): AdminApi {
  const state: AiAdminState = {
    hasApiKey: true,
    routes: {
      'diary-intent': { model: 'example/model-fast', fallback_model: null, strategy: 'latency' },
      'daily-summary': {
        model: 'example/model-recap',
        fallback_model: 'example/model-fast',
        strategy: 'balanced',
      },
    },
  };
  const catalog: CatalogModel[] = [
    { id: 'example/model-fast', context: 128_000, input: 0.0000002, output: 0.0000006, request: 0 },
    { id: 'example/model-recap', context: 200_000, input: 0.000001, output: 0.000002, request: 0 },
    { id: 'example/model-reasoning', context: 262_144, input: 0.000002, output: 0.000008, request: 0 },
    { id: 'example/model-fallback', context: 128_000, input: 0.0000004, output: 0.0000015, request: 0 },
    { id: 'example/model-multilingual', context: 96_000, input: 0.0000008, output: 0.0000024, request: 0 },
    { id: 'example/model-private', context: 128_000, input: 0.0000015, output: 0.000005, request: 0 },
    { id: 'example/model-context', context: 1_000_000, input: 0.0000009, output: 0.000003, request: 0 },
    { id: 'example/model-small', context: 64_000, input: 0.00000005, output: 0.0000002, request: 0 },
    { id: 'example/model-preview', context: 32_000, input: 0, output: 0, request: 0 },
  ];
  const infra: Infra = [
    [
      'Worker',
      {
        value: {
          title: 'buddy-demo',
          metrics: [
            ['Richieste', 1208],
            ['Errori', 3],
          ],
        },
      },
    ],
    [
      'D1',
      {
        value: {
          title: 'Oggi UTC',
          metrics: [
            ['Query lettura', 420],
            ['Query scrittura', 71],
            ['Righe lette', 814],
            ['Righe scritte', 92],
          ],
        },
      },
    ],
    [
      'Coda vocali',
      {
        value: {
          title: 'Backlog attuale',
          metrics: [
            ['Messaggi', 12],
            ['Byte', 9220],
          ],
        },
      },
    ],
    [
      'Coda errori',
      {
        value: {
          title: 'Backlog attuale',
          metrics: [
            ['Messaggi', 3],
            ['Byte', 1720],
          ],
        },
      },
    ],
  ];
  const now = new Date();
  let infraReads = 0;
  let usageReads = 0;
  return {
    target: 'buddy-demo',
    infra: async () => {
      const current = structuredClone(infra);
      const step = infraReads++;
      const worker = current[0][1];
      const queue = current[2][1];
      if ('value' in worker) worker.value.metrics[0][1] += step * 7;
      if ('value' in queue) {
        const change = step % 5;
        queue.value.metrics[0][1] += change;
        queue.value.metrics[1][1] += change * 680;
      }
      return current;
    },
    today: async () => ({ value: { credits: 0.134 + 0.004 * usageReads++, byok: 0.015 } }),
    models: async (days) => {
      const data = Array.from({ length: days }, (_, index) => {
        const time = now.getTime() - (days - index) * 86_400_000;
        const utc = new Date(time);
        const date = utc.toISOString().slice(0, 10);
        const day = Math.floor(time / 86_400_000);
        const weekend = utc.getUTCDay() === 0 || utc.getUTCDay() === 6;
        return catalog.slice(0, 6).map(({ id: model, input, output }, modelIndex) => {
          const traffic = 70 + ((day * (13 + modelIndex * 7)) % 105);
          const requests = Math.round(traffic / (modelIndex + 1) / (weekend ? 2 : 1));
          const promptTokens = requests * (620 + modelIndex * 510);
          const completionTokens = requests * (110 + modelIndex * 80);
          const cost = promptTokens * (input ?? 0) + completionTokens * (output ?? 0);
          const byok = model === 'example/model-private';
          return {
            date,
            model,
            requests,
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
            usage: byok ? 0 : cost,
            byok_usage_inference: byok ? cost : 0,
          };
        });
      }).flat();
      return { value: aggregateActivity({ data }, days, now) };
    },
    control: async () => structuredClone(state),
    write: async (use, route) => {
      if (
        route &&
        (!catalog.some(({ id }) => id === route.model) ||
          (route.fallback_model && !catalog.some(({ id }) => id === route.fallback_model)))
      )
        throw new Error(`Scegli un modello dal catalogo demo per ${aiUses[use]}.`);
      state.routes[use] = route;
    },
    catalog: async () => [...catalog],
  };
}
