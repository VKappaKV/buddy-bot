import { dispatchAiBudgetAlert } from '../ai/budget.ts';
import { expireExecutions } from '../execution-log.ts';
import { expireContext } from '../agent/context.ts';
import { createDiaryIntentStore } from '../diary/intent.ts';
import { runIntegrationEvidence } from '../integration/evidence/poll.ts';
import { dispatchReminders } from '../reminder/dispatch.ts';
import { createReminderStore } from '../reminder/store.ts';
import { telegramOwner } from '../telegram/owner.ts';
import { telegramAdapter } from '../telegram/adapter.ts';
import { finalizeTelegramDiary, sendDiaryBriefings } from '../telegram/scheduling.ts';
import { recoverDeferredVoice } from '../voice/runtime.ts';
import type { Env } from './env.ts';

const scheduledFailure = 'Buddy scheduled work failed';

export async function handleScheduled(
  controller: ScheduledController,
  env: Env,
  ctx?: ExecutionContext,
): Promise<void> {
  const cleanup = Promise.all([
    expireExecutions(env.DB).catch(() => console.warn('Buddy telemetry cleanup unavailable')),
    expireContext(env.DB).catch(() => console.warn('Buddy context cleanup unavailable')),
  ]);
  if (ctx) {
    try {
      ctx.waitUntil(cleanup);
    } catch {
      await cleanup;
    }
  } else await cleanup;
  let ownerId: string | null;
  try {
    ownerId = await telegramOwner(env);
    if (!ownerId) {
      await Promise.all([
        recoverDeferredVoice(env, null),
        createDiaryIntentStore(env.DB).cleanupExpired(Date.now(), 50),
      ]);
      return;
    }
  } catch {
    throw new Error(scheduledFailure);
  }
  const now = new Date();
  const sendBudgetAlert =
    env.BUDDY_AI_LIMITS !== undefined &&
    (env.TELEGRAM_BOT_TOKEN || env.TELEGRAM_TOKEN) &&
    env.TELEGRAM_WEBHOOK_SECRET;
  let outcomes: PromiseSettledResult<unknown>[];
  try {
    outcomes = await Promise.allSettled([
      sendBudgetAlert &&
        dispatchAiBudgetAlert(env.DB, (text) => telegramAdapter(env).sendAiBudgetAlert(ownerId, text)),
      dispatchReminders({
        store: createReminderStore(env.DB),
        ownerId,
        now,
        async send(occurrence) {
          const adapter = telegramAdapter(env);
          const threadId = await adapter.openDM(ownerId);
          return adapter.postMessage(
            threadId,
            `Promemoria del diario. Scrivi una nota o manda un vocale. Per rinviarlo usa questo comando.\n\n/promemoria rimanda 20 ${occurrence.id}`,
          );
        },
      }),
      finalizeTelegramDiary(env, ownerId, now, ctx),
      sendDiaryBriefings(env, ownerId, new Date(controller.scheduledTime), ctx),
      runIntegrationEvidence(env, ownerId),
      recoverDeferredVoice(env, ownerId, ctx),
      createDiaryIntentStore(env.DB).cleanupExpired(now.getTime(), 50),
    ]);
  } catch {
    throw new Error(scheduledFailure);
  }
  const failed = outcomes.find((outcome) => outcome.status === 'rejected');
  if (failed) throw new Error(scheduledFailure);
}
