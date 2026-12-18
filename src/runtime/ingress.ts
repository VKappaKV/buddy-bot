import { createMemoryState } from '@chat-adapter/state-memory';
import { Chat, type CardElement } from 'chat';
import { Effect } from 'effect';
import { aiAdminPath, serveAiAdmin } from '../ai/admin.ts';
import { localDay as diaryDayAt } from '../calendar.ts';
import { capture, cloudflareDiary } from '../diary/capture.ts';
import { executionsPath } from '../executions.ts';
import { observeExecution } from '../execution-log.ts';
import { serveIntegration } from '../integration/ingress.ts';
import { serveIntegrationEvidenceWebhook } from '../integration/evidence/ingress.ts';
import { telegramAdapter } from '../telegram/adapter.ts';
import { telegramOwner, telegramRawMessage, telegramVoiceFile } from '../telegram/owner.ts';
import { createDiaryTextRoute } from '../telegram/diary.ts';
import { registerTelegramCommands } from '../telegram/commands.ts';
import { whatsappAdapter } from '../whatsapp/adapter.ts';
import { timingSafeEqual } from '../crypto.ts';
import { decodeVoiceJob, maxAudioBytes } from '../voice/job.ts';
import { transcribeWithTrace } from '../voice/transcription.ts';
import { logger, defaultDiaryTimeZone } from './env.ts';
import type { Env } from './env.ts';

const providerWebhookFailure = 'Servizio temporaneamente indisponibile.';

function epochMs(value: unknown): number | undefined {
  const ms =
    value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(String(value));
  return Number.isFinite(ms) && ms >= 0 ? Math.trunc(ms) : undefined;
}

export async function handleRequest(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const path = new URL(request.url).pathname;
  try {
    if (path === aiAdminPath || path === executionsPath)
      return await serveAiAdmin(
        request,
        env.DB,
        env.BUDDY_AI_ADMIN_PASSWORD,
        Boolean(env.BUDDY_OPENROUTER_API_KEY),
      );
    if (path === '/integrazioni' || path.startsWith('/integrazioni/')) {
      return await serveIntegration(request, env, () => telegramOwner(env));
    }
    if (path === '/webhooks/integrazioni/github' || path === '/webhooks/integrazioni/linear') {
      const provider = path.endsWith('/github') ? 'github' : 'linear';
      return await serveIntegrationEvidenceWebhook(
        request,
        env,
        provider,
        () => telegramOwner(env),
        ctx ? (task) => ctx.waitUntil(task) : undefined,
      );
    }
  } catch {
    return new Response(providerWebhookFailure, {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
  const channel =
    path === '/webhooks/telegram' ? 'telegram' : path === '/webhooks/whatsapp' ? 'whatsapp' : null;
  if (!channel) return new Response('Not found', { status: 404 });
  if (request.method !== 'POST' && !(channel === 'whatsapp' && request.method === 'GET')) {
    return new Response('Method not allowed', { status: 405 });
  }

  let adapter;
  if (channel === 'telegram') {
    const token = env.TELEGRAM_BOT_TOKEN || env.TELEGRAM_TOKEN;
    if (!token || !env.TELEGRAM_WEBHOOK_SECRET) return new Response(null, { status: 404 });
    const encoder = new TextEncoder();
    const provided = encoder.encode(request.headers.get('x-telegram-bot-api-secret-token') ?? '');
    const expected = encoder.encode(env.TELEGRAM_WEBHOOK_SECRET);
    if (!timingSafeEqual(provided, expected)) {
      return new Response(null, { status: 401 });
    }
    adapter = telegramAdapter(env, ctx);
  } else {
    if (
      !env.WHATSAPP_ACCESS_TOKEN ||
      !env.WHATSAPP_APP_SECRET ||
      !env.WHATSAPP_PHONE_NUMBER_ID ||
      !env.WHATSAPP_VERIFY_TOKEN
    ) {
      return new Response(null, { status: 404 });
    }
    adapter = whatsappAdapter(env);
  }
  const chat = new Chat({
    userName: 'buddy_test_bot',
    adapters: { [channel]: adapter },
    // shortcut: per-request state makes SDK claims disposable; validate durable SDK state before a deployment.
    state: createMemoryState(),
    concurrency: 'concurrent',
    logger,
  });

  const policy =
    channel === 'telegram'
      ? { testUser: env.TELEGRAM_USER, pairCode: env.TELEGRAM_PAIR_CODE }
      : { testUser: env.WHATSAPP_USER, pairCode: env.WHATSAPP_PAIR_CODE };
  const diaryTimeZone = env.BUDDY_DIARY_TIME_ZONE || defaultDiaryTimeZone;
  if (channel === 'telegram') registerTelegramCommands(chat, env, ctx);
  let persisted = true;
  chat.onDirectMessage(async (thread, message) => {
    if (message.author.isBot || message.metadata.edited) return;
    const audio = message.attachments.find((attachment) => attachment.type === 'audio');
    await observeExecution(env.DB, ctx, channel, audio ? 'voice' : 'text', async (trace) => {
      const send = (reply: string | CardElement) =>
        trace.measure('Risposta', () => thread.reply(message, reply));
      const raw = channel === 'telegram' ? telegramRawMessage(message.raw) : undefined;
      const originalText = typeof raw?.text === 'string' ? raw.text : raw?.caption;
      const text =
        channel === 'whatsapp' && audio ? '' : typeof originalText === 'string' ? originalText : message.text;
      const privateTelegram = raw?.chat?.type === 'private' && String(raw.chat.id) === message.author.userId;
      const sentAt = channel === 'telegram' ? epochMs(message.metadata.dateSent) : undefined;
      if (channel === 'telegram' && env.VOICE_QUEUE && audio && sentAt !== undefined) {
        const media = telegramVoiceFile(raw);
        const owner = await telegramOwner(env);
        if (
          raw?.chat?.type === 'private' &&
          owner === message.author.userId &&
          !(env.TELEGRAM_PAIR_CODE && message.text.trim() === env.TELEGRAM_PAIR_CODE) &&
          media
        ) {
          if (media.fileSize !== undefined && media.fileSize > maxAudioBytes) {
            trace.status = 'skipped';
            await send('Il vocale è troppo lungo. Inviamene uno più breve oppure scrivimi il testo.');
            return;
          }
          const job = decodeVoiceJob({
            executionId: trace.id,
            messageId: message.id,
            threadId: thread.id,
            userId: message.author.userId,
            ...media,
            caption: text,
            sentAt,
            localDay: diaryDayAt(sentAt, diaryTimeZone),
          });
          if (!job) throw new Error('Invalid Telegram voice payload');
          const queue = env.VOICE_QUEUE;
          await trace.measure('Accodamento', () => queue.send(job));
          trace.status = 'queued';
          return;
        }
      }
      const download = audio?.fetchData;
      await Effect.runPromise(
        capture(
          {
            channel,
            id: message.id,
            userId: message.author.userId,
            text,
            ...(sentAt !== undefined
              ? {
                  sentAt,
                  localDay: diaryDayAt(sentAt, diaryTimeZone),
                }
              : {}),
          },
          audio && {
            size: audio.size,
            download: download && (() => trace.measure('Download', () => download())),
          },
          policy,
          send,
          (bytes) => transcribeWithTrace(env, trace, bytes),
          privateTelegram ? createDiaryTextRoute(env, trace, send) : undefined,
        ).pipe(Effect.provide(cloudflareDiary(env.DB, undefined, trace))),
      );
    });
  });
  const tasks: Promise<unknown>[] = [];
  try {
    const response = await chat.webhooks[channel](request, {
      deduplicate: false,
      propagateHandlerErrors: true,
      waitUntil(task) {
        tasks.push(
          task.catch(() => {
            persisted = false;
            if (!env.TELEGRAM_API_URL && !env.WHATSAPP_API_URL) console.warn('Test capture failed', channel);
          }),
        );
      },
    });
    for (const task of tasks) await task;
    return persisted ? response : new Response('Retry delivery', { status: 503 });
  } catch {
    return new Response('Retry delivery', { status: 503 });
  } finally {
    await chat.shutdown();
  }
}
