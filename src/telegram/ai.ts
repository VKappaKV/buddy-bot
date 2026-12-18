import { admitAi, aiEnabled, stopAi } from '../ai/budget.ts';
import { openRouterService, type InferenceMetrics } from '../ai/openrouter.ts';
import { readAiRoute, type AiUse } from '../ai/routes.ts';
import { createDailySummarizerGate } from '../daily/summarizer/gate.ts';
import { createDailySummarizer } from '../daily/summarizer/provider.ts';
import type { DailyFinalizationProvider } from '../daily/finalization.ts';
import { observeExecution } from '../execution-log.ts';
import type { Env } from '../runtime/env.ts';

export async function telegramAiService(
  env: Env,
  use: AiUse,
  defaultService?: Fetcher,
  metrics?: InferenceMetrics,
) {
  if (!aiEnabled(env)) return undefined;
  const key = env.BUDDY_OPENROUTER_API_KEY;
  if (!key) return defaultService;
  const route = await readAiRoute(env.DB, use);
  if (!route) return defaultService;
  const protectedPilot = env.BUDDY_AI_LIMITS !== undefined;
  const service = openRouterService(key, use, route, metrics, protectedPilot);
  if (!protectedPilot) return service;
  return {
    async fetch(input: RequestInfo | URL, init?: RequestInit) {
      const response = await service.fetch(input, init);
      if (response.status === 402) await stopAi(env.DB, 'provider-credit');
      return response;
    },
  };
}

export async function createTelegramSummarizer(
  env: Env,
  ctx?: ExecutionContext,
): Promise<DailyFinalizationProvider | undefined> {
  const metrics: InferenceMetrics = {};
  const service = await telegramAiService(env, 'daily-summary', env.DAILY_SUMMARIZER, metrics);
  if (!service) return undefined;
  const summarize = createDailySummarizer({
    service: {
      async fetch(input, init) {
        if (!(await admitAi(env.DB, env)) || init?.signal?.aborted)
          return new Response(null, { status: 503 });
        return service.fetch(input, init);
      },
    },
    gate: createDailySummarizerGate(env.DB),
    now: Date.now,
  });
  return (input) =>
    observeExecution(env.DB, ctx, 'telegram', 'summary', (trace) =>
      trace.measure('Riepilogo AI', async (step) => {
        try {
          return await summarize(input);
        } finally {
          Object.assign(step, metrics);
        }
      }),
    );
}
