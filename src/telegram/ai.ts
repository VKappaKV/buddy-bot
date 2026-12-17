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
  const key = env.BUDDY_OPENROUTER_API_KEY;
  if (!key) return defaultService;
  const route = await readAiRoute(env.DB, use);
  return route ? openRouterService(key, use, route, metrics) : defaultService;
}

export async function createTelegramSummarizer(
  env: Env,
  ctx?: ExecutionContext,
): Promise<DailyFinalizationProvider | undefined> {
  const metrics: InferenceMetrics = {};
  const service = await telegramAiService(env, 'daily-summary', env.DAILY_SUMMARIZER, metrics);
  if (!service) return undefined;
  const summarize = createDailySummarizer({
    service,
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
