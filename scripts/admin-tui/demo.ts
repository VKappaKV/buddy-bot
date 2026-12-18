import { aiUses, type AiAdminState } from '../../src/ai/routes.ts';
import { aggregateActivity, type AdminApi, type CatalogModel, type Infra } from './api.ts';
import type { Execution } from '../../src/executions.ts';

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
  const queuedId = '2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a';
  const executions: Execution[] = [
    {
      id: '7f4a8d1c-2b3e-4a5f-9c6d-0e1f2a3b4c5d',
      parentId: queuedId,
      startedAt: now.getTime() - 3_000,
      channel: 'telegram',
      input: 'voice',
      status: 'ok',
      durationMs: 1086,
      intent: 'today',
      steps: [
        { name: 'Download', durationMs: 154, status: 'ok' },
        { name: 'Trascrizione', durationMs: 520, status: 'ok', model: 'openai/whisper-large-v3-turbo' },
        { name: 'Lettura intento', durationMs: 9, status: 'ok' },
        { name: 'Decisione', durationMs: 268, status: 'ok', model: 'example/model-fast', costUsd: 0.000012 },
        { name: 'Salvataggio intento', durationMs: 14, status: 'ok' },
        { name: 'Lettura diario', durationMs: 18, status: 'ok' },
        { name: 'Risposta', durationMs: 91, status: 'ok' },
      ],
    },
    {
      id: queuedId,
      startedAt: now.getTime() - 5_000,
      channel: 'telegram',
      input: 'voice',
      status: 'queued',
      durationMs: 24,
      steps: [{ name: 'Accodamento', durationMs: 18, status: 'ok' }],
    },
    {
      id: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
      startedAt: now.getTime() - 150_000,
      channel: 'whatsapp',
      input: 'text',
      status: 'error',
      durationMs: 940,
      steps: [
        { name: 'Scrittura diario', durationMs: 14, status: 'ok' },
        { name: 'Risposta', durationMs: 918, status: 'error' },
      ],
    },
    {
      id: '2f098530-5116-4609-ac65-dfdcf253a7ca',
      startedAt: now.getTime() - 310_000,
      channel: 'telegram',
      input: 'command',
      status: 'ok',
      durationMs: 127,
      steps: [
        { name: 'Comando', durationMs: 20, status: 'ok' },
        { name: 'Risposta', durationMs: 102, status: 'ok' },
      ],
    },
  ];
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
    executions: async () => structuredClone(executions),
  };
}
