import { aiPaused } from '../ai/budget.ts';
import { type CardElement } from 'chat';
import { Effect } from 'effect';
import { dayMs } from '../calendar.ts';
import { capture, cloudflareDiary } from '../diary/capture.ts';
import { observeExecution, type ExecutionTrace } from '../execution-log.ts';
import type { Env } from '../runtime/env.ts';
import { telegramAdapter } from '../telegram/adapter.ts';
import { telegramOwner } from '../telegram/owner.ts';
import { createDiaryTextRoute } from '../telegram/diary.ts';
import { transcribeWithTrace } from './transcription.ts';
import { createVoiceDeferredStore } from './deferred-store.ts';
import { decodeVoiceJob, downloadTelegramVoice, type VoiceJob } from './job.ts';

const deferredVoiceRetention = 2 * dayMs;
const deferredVoiceLease = 90_000;
const deferredVoiceRetry = 300_000;

function nextVoiceQuotaAttempt(now: number): number {
  return (Math.floor(now / dayMs) + 1) * dayMs + 60_000;
}

function matchesVoiceOwner(job: VoiceJob, adapter: ReturnType<typeof telegramAdapter>): boolean {
  const [chatId, rawMessageId, ...extra] = job.messageId.split(':');
  const messageId = Number(rawMessageId);
  if (
    chatId !== job.userId ||
    extra.length ||
    !Number.isSafeInteger(messageId) ||
    messageId < 1 ||
    String(messageId) !== rawMessageId
  )
    return false;
  try {
    const thread = adapter.decodeThreadId(job.threadId);
    return thread.chatId === job.userId && adapter.encodeThreadId(thread) === job.threadId;
  } catch {
    return false;
  }
}

async function processVoiceJob(
  job: VoiceJob,
  env: Env,
  token: string,
  adapter: ReturnType<typeof telegramAdapter>,
  trace: ExecutionTrace,
  leaseToken?: string,
): Promise<'processed' | 'quota' | 'paused' | 'retry'> {
  const voiceFence = {
    ownerId: job.userId,
    messageId: job.messageId,
    fixedOwnerId: env.TELEGRAM_USER,
    leaseToken,
  };
  const send = (reply: string | CardElement) =>
    trace.measure('Risposta', () => adapter.postMessage(job.threadId, reply, job.messageId));
  return Effect.runPromise(
    capture(
      {
        channel: 'telegram',
        id: job.messageId,
        userId: job.userId,
        text: job.caption,
        sentAt: job.sentAt,
        localDay: job.localDay,
      },
      {
        size: job.fileSize,
        download: () =>
          trace.measure('Download', () =>
            downloadTelegramVoice(job, { botToken: token, apiUrl: env.TELEGRAM_API_URL }),
          ),
      },
      { testUser: env.TELEGRAM_USER, pairCode: env.TELEGRAM_PAIR_CODE },
      send,
      (bytes) => transcribeWithTrace(env, trace, bytes),
      createDiaryTextRoute(env, trace, send, voiceFence),
    ).pipe(
      Effect.provide(cloudflareDiary(env.DB, voiceFence, trace)),
      Effect.match({
        onFailure: (failure) => {
          if (failure._tag === 'VoiceFailure' && (failure.reason === 'quota' || failure.reason === 'paused'))
            return failure.reason;
          return 'retry' as const;
        },
        onSuccess: () => 'processed' as const,
      }),
    ),
  );
}

export async function handleVoiceQueue(
  batch: MessageBatch<unknown>,
  env: Env,
  ctx?: ExecutionContext,
): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN || env.TELEGRAM_TOKEN || '';
  if (!token || !env.TELEGRAM_WEBHOOK_SECRET) throw new Error('Queue configuration unavailable');
  const adapter = telegramAdapter(env);
  const ownerId = await telegramOwner(env);
  const store = createVoiceDeferredStore(env.DB);
  for (const message of batch.messages) {
    try {
      const job = decodeVoiceJob(message.body);
      if (!job || !matchesVoiceOwner(job, adapter)) {
        message.retry();
        continue;
      }
      if (!ownerId || job.userId !== ownerId || (await store.known(ownerId, job.messageId))) {
        message.ack();
        continue;
      }
      await observeExecution(
        env.DB,
        ctx,
        'telegram',
        'voice',
        async (trace) => {
          const now = Date.now();
          const blockedUntil = await store.getQuotaUntil(ownerId, now);
          const alreadySaved = blockedUntil !== null && (await store.alreadySaved(ownerId, job.messageId));
          if (blockedUntil !== null && !alreadySaved) {
            await trace.measure('Rinvio', () =>
              store.defer(job, blockedUntil, now + deferredVoiceRetention, now),
            );
            trace.status = 'deferred';
          } else {
            const outcome = await processVoiceJob(job, env, token, adapter, trace);
            if (outcome === 'retry') {
              trace.status = 'retry';
              message.retry();
              return;
            }
            if (outcome === 'quota' || outcome === 'paused') {
              const failedAt = Date.now();
              const retryAt =
                outcome === 'quota' ? nextVoiceQuotaAttempt(failedAt) : failedAt + deferredVoiceRetry;
              await trace.measure('Rinvio', () =>
                store.defer(
                  job,
                  retryAt,
                  failedAt + deferredVoiceRetention,
                  failedAt,
                  outcome === 'quota' ? retryAt : undefined,
                ),
              );
              trace.status = 'deferred';
            }
          }
          message.ack();
        },
        job.executionId,
      );
    } catch {
      message.retry();
    }
  }
}

export async function recoverDeferredVoice(
  env: Env,
  ownerId: string | null,
  ctx?: ExecutionContext,
): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN || env.TELEGRAM_TOKEN;
  if (!env.VOICE_QUEUE || !token || !env.TELEGRAM_WEBHOOK_SECRET) return;
  const store = createVoiceDeferredStore(env.DB);
  await store.expire(null, Date.now());
  if (!ownerId || (await aiPaused(env.DB, env))) return;
  const lease = await store.claimDue(ownerId, Date.now(), crypto.randomUUID(), deferredVoiceLease);
  if (!lease) return;
  const adapter = telegramAdapter(env);
  if (!matchesVoiceOwner(lease.job, adapter)) {
    await store.retry(ownerId, lease.job.messageId, lease.token, Date.now(), lease.expiresAt);
    return;
  }
  await observeExecution(
    env.DB,
    ctx,
    'telegram',
    'voice',
    async (trace) => {
      const outcome = await processVoiceJob(lease.job, env, token, adapter, trace, lease.token);
      const now = Date.now();
      if (outcome === 'processed') {
        if ((await telegramOwner(env)) !== ownerId) return;
        await store.finish(ownerId, lease.job.messageId, lease.token, now);
      } else {
        const retryAt = outcome === 'quota' ? nextVoiceQuotaAttempt(now) : now + deferredVoiceRetry;
        await trace.measure('Rinvio', () =>
          store.retry(
            ownerId,
            lease.job.messageId,
            lease.token,
            now,
            retryAt,
            outcome === 'quota' ? retryAt : undefined,
          ),
        );
        trace.status = outcome === 'quota' || outcome === 'paused' ? 'deferred' : 'retry';
      }
    },
    lease.job.executionId,
  );
}
