import { createMemoryState } from '@chat-adapter/state-memory';
import { TelegramAdapter } from '@chat-adapter/telegram';
import { createWhatsAppAdapter, WhatsAppAdapter } from '@chat-adapter/whatsapp';
import { Actions, Button, Card, Chat, ConsoleLogger, type CardElement, type SlashCommandEvent } from 'chat';
import { Effect } from 'effect';
import { aiAdminPath, serveAiAdmin } from './ai/admin.ts';
import {
  admitAi,
  aiBudgetStatus,
  aiEnabled,
  aiPaused,
  AiPaused,
  resumeAi,
  stopAi,
  type AiBudgetEnv,
} from './ai/budget.ts';
import { openRouterService, type InferenceMetrics } from './ai/openrouter.ts';
import { readAiRoute, type AiUse } from './ai/routes.ts';
import { localDay as diaryDayAt, zoneFormatter } from './calendar.ts';
import { capture, cloudflareDiary, listDiaryDay, type RouteDiaryText } from './diary/capture.ts';
import {
  finalizeClosedDays,
  prepareEveningRecap,
  type DailyFinalizationProvider,
} from './daily/finalization.ts';
import { createDailyNoteStore } from './daily/note/store.ts';
import { showDailyNote } from './daily/note/view.ts';
import { createDailySummarizerGate } from './daily/summarizer/gate.ts';
import { createDailySummarizer } from './daily/summarizer/provider.ts';
import { dispatchDiaryBriefing } from './diary/briefing.ts';
import { correctDiaryEntry } from './diary/correction.ts';
import { classifyDiaryIntent, createDiaryIntentStore } from './diary/intent.ts';
import { executionsPath } from './executions.ts';
import { expireExecutions, observeExecution, type ExecutionTrace } from './execution-log.ts';
import { handleGoalCommand } from './goal/command.ts';
import {
  disconnectIntegration,
  integrationResources,
  launchIntegration,
  runIntegrationEvidence,
  serveIntegration,
  serveIntegrationEvidenceWebhook,
  showIntegrationEvidence,
  showIntegrations,
  type IntegrationEnv,
} from './integration/commands.ts';
import { handlePeriodReport, periodRangeForDay, refreshPeriodReport } from './period-report/command.ts';
import { createPeriodReportStore } from './period-report/store.ts';
import { handleReminderCommand } from './reminder/command.ts';
import { dispatchReminders } from './reminder/dispatch.ts';
import { createReminderStore } from './reminder/store.ts';
import { showStatus } from './diary/status-command.ts';
import { BuddyTelegramAdapter } from './telegram/adapter.ts';
import { handleTaskCommand, showTasks } from './task/command.ts';
import { transcribeVoice, WorkersAIQuotaExhausted } from './voice/transcription.ts';
import { createVoiceDeferredStore } from './voice/deferred-store.ts';
import type { VoiceFence } from './voice/fence.ts';
import { decodeVoiceJob, downloadTelegramVoice, type VoiceJob } from './voice/job.ts';

interface Env extends IntegrationEnv, AiBudgetEnv {
  BUDDY_OPENROUTER_API_KEY?: string;
  BUDDY_AI_ADMIN_PASSWORD?: string;
  DAILY_SUMMARIZER?: Fetcher;
  DIARY_INTENT_CLASSIFIER?: Fetcher;
  PILOT_VOICE_TRANSCRIBER?: Fetcher;
  BUDDY_STT_ACCOUNT_ID?: string;
  BUDDY_STT_API_TOKEN?: string;
  BUDDY_DIARY_TIME_ZONE?: string;
  BUDDY_BRIEFING_MORNING?: string;
  BUDDY_BRIEFING_EVENING?: string;
  TELEGRAM_USER?: string;
  TELEGRAM_PAIR_CODE?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_API_URL?: string;
  VOICE_QUEUE?: Queue<VoiceJob>;
  WHATSAPP_USER?: string;
  WHATSAPP_PAIR_CODE?: string;
  WHATSAPP_ACCESS_TOKEN?: string;
  WHATSAPP_PHONE_NUMBER_ID?: string;
  WHATSAPP_APP_SECRET?: string;
  WHATSAPP_VERIFY_TOKEN?: string;
  WHATSAPP_API_URL?: string;
}

const fakeWhatsAppOrigin = 'https://whatsapp.test';
const logger = new ConsoleLogger('silent');
const defaultDiaryTimeZone = 'Europe/Rome';
const maxVoiceBytes = 1024 * 1024;
const millisecondsPerDay = 86_400_000;
const deferredVoiceRetention = 2 * millisecondsPerDay;
const deferredVoiceLease = 90_000;
const deferredVoiceRetry = 300_000;
const providerWebhookFailure = 'Servizio temporaneamente indisponibile.';
const scheduledFailure = 'Buddy scheduled work failed';
const queueSetupFailure = 'Buddy voice queue setup failed';

function epochMs(value: unknown): number | undefined {
  const ms =
    value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(String(value));
  return Number.isFinite(ms) && ms >= 0 ? Math.trunc(ms) : undefined;
}

function encodeDiaryCursor(day: string, sentAt: number, messageId: string): string {
  return btoa(JSON.stringify({ d: day, s: sentAt, m: messageId }))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

function decodeDiaryCursor(token: string, day: string): { sentAt: number; messageId: string } | undefined {
  if (!/^[A-Za-z0-9_-]{1,512}$/u.test(token)) return undefined;
  try {
    const base64 = token.replaceAll('-', '+').replaceAll('_', '/');
    const parsed: unknown = JSON.parse(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4)));
    if (!parsed || typeof parsed !== 'object') return undefined;
    const cursor = parsed as { d?: unknown; s?: unknown; m?: unknown };
    if (
      cursor.d !== day ||
      typeof cursor.s !== 'number' ||
      !Number.isSafeInteger(cursor.s) ||
      cursor.s < 0 ||
      typeof cursor.m !== 'string' ||
      !cursor.m ||
      cursor.m.length > 256
    )
      return undefined;
    return { sentAt: cursor.s as number, messageId: cursor.m };
  } catch {
    return undefined;
  }
}

type TelegramRawMessage = {
  chat?: { type?: unknown; id?: unknown };
  date?: unknown;
  text?: unknown;
  message_id?: unknown;
  reply_to_message?: { message_id?: unknown; chat?: { id?: unknown; type?: unknown } };
  caption?: unknown;
  voice?: { file_id?: unknown; file_size?: unknown };
  audio?: { file_id?: unknown; file_size?: unknown };
};

function telegramRawMessage(raw: unknown): TelegramRawMessage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as { message?: TelegramRawMessage } & TelegramRawMessage;
  return value.message ?? value;
}

function telegramVoiceFile(raw: TelegramRawMessage | undefined) {
  const media = raw?.voice ?? raw?.audio;
  if (!media || typeof media.file_id !== 'string' || !media.file_id) return undefined;
  return {
    fileId: media.file_id,
    ...(typeof media.file_size === 'number' ? { fileSize: media.file_size } : {}),
  };
}

async function telegramOwner(env: Env): Promise<string | null> {
  if (env.TELEGRAM_USER) return env.TELEGRAM_USER;
  return env.DB.prepare('SELECT user_id FROM test_owners WHERE channel=?')
    .bind('telegram')
    .first<string>('user_id');
}

async function telegramAiService(env: Env, use: AiUse, defaultService?: Fetcher, metrics?: InferenceMetrics) {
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

async function createTelegramSummarizer(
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

async function finalizeTelegramDiary(
  env: Env,
  ownerId: string,
  tick: Date,
  ctx?: ExecutionContext,
): Promise<void> {
  const provider = await createTelegramSummarizer(env, ctx);
  const today = diaryDayAt(tick.getTime(), env.BUDDY_DIARY_TIME_ZONE || defaultDiaryTimeZone);
  const closed = await finalizeClosedDays({
    store: createDailyNoteStore(env.DB),
    ownerId,
    beforeLocalDay: today,
    now: Date.now,
    limit: 1,
    sourceLimit: 500,
    leaseMs: 60_000,
    provider,
  });
  const finalized = closed.find((outcome) => outcome.status === 'finalized');
  if (!finalized) return;
  const store = createPeriodReportStore(env.DB);
  for (const cadence of ['week', 'month'] as const) {
    const range = periodRangeForDay(cadence, finalized.localDay);
    if (range.endDayExclusive <= today) await refreshPeriodReport({ store, ownerId, range, today });
  }
}

async function sendDiaryBriefings(
  env: Env,
  ownerId: string,
  tick: Date,
  ctx?: ExecutionContext,
): Promise<void> {
  if (!env.BUDDY_BRIEFING_MORNING && !env.BUDDY_BRIEFING_EVENING) return;
  await dispatchDiaryBriefing({
    db: env.DB,
    ownerId,
    now: tick,
    timeZone: env.BUDDY_DIARY_TIME_ZONE || defaultDiaryTimeZone,
    slots: { morning: env.BUDDY_BRIEFING_MORNING, evening: env.BUDDY_BRIEFING_EVENING },
    async send(reply) {
      const adapter = telegramAdapter(env);
      await adapter.postMessage(await adapter.openDM(ownerId), reply);
    },
    async eveningRecap(localDay) {
      const version = await env.DB.prepare(
        'SELECT input_version FROM daily_note_days WHERE owner_id=? AND local_day=?',
      )
        .bind(ownerId, localDay)
        .first<number>('input_version');
      if (version === null) return { text: '', facts: [], version };
      const recap = await prepareEveningRecap({
        store: createDailyNoteStore(env.DB),
        ownerId,
        localDay,
        version,
        now: Date.now,
        provider: await createTelegramSummarizer(env, ctx),
        leaseMs: 60_000,
        sourceLimit: 500,
      });
      return recap && { ...recap, version };
    },
  });
}

async function telegramOwnerCommand(raw: unknown, ownerId: string, env: Env) {
  const message = telegramRawMessage(raw);
  if (
    message?.chat?.type !== 'private' ||
    String(message.chat.id) !== ownerId ||
    typeof message.message_id !== 'number' ||
    !Number.isSafeInteger(message.message_id) ||
    message.message_id < 1 ||
    typeof message.date !== 'number' ||
    !Number.isInteger(message.date) ||
    message.date < 0 ||
    message.date > 8_640_000_000_000
  )
    return undefined;
  if ((await telegramOwner(env)) !== ownerId) return undefined;
  return { ownerId, commandId: `${ownerId}:${message.message_id}`, sentAt: message.date * 1_000 };
}

type OwnerCommand = NonNullable<Awaited<ReturnType<typeof telegramOwnerCommand>>>;

function ownerReplyMessageId(raw: unknown, ownerId: string): string | undefined {
  const original = telegramRawMessage(raw)?.reply_to_message;
  const id = original?.message_id;
  if (
    original?.chat?.type === 'private' &&
    String(original.chat.id) === ownerId &&
    typeof id === 'number' &&
    Number.isSafeInteger(id) &&
    id > 0
  )
    return `${ownerId}:${id}`;
  return undefined;
}

async function todayDiaryReply(
  env: Env,
  ownerId: string,
  localDay: string,
  timeZone: string,
  args = '',
): Promise<string | undefined> {
  const after = args ? decodeDiaryCursor(args, localDay) : undefined;
  const result = await Effect.runPromise(
    listDiaryDay(
      { channel: 'telegram', userId: ownerId, localDay, after },
      { testUser: env.TELEGRAM_USER },
    ).pipe(Effect.provide(cloudflareDiary(env.DB))),
  );
  if (!result) return undefined;
  if (args && !after) return 'Pagina non valida. Usa /oggi per aprire il diario di oggi.';
  if (!result.entries.length) return 'Oggi non hai ancora annotato nulla.';
  const formatTime = zoneFormatter(timeZone, 'clock');
  const lines = result.entries.map((entry) => `${formatTime.format(entry.sentAt)} — ${entry.text}`);
  const next = result.next
    ? `\n\nContinua: /oggi ${encodeDiaryCursor(localDay, result.next.sentAt, result.next.messageId)}`
    : '';
  return `Diario di oggi (${localDay}):\n\n${lines.join('\n\n')}${next}`;
}

function createDiaryTextRoute(
  env: Env,
  trace: ExecutionTrace,
  send: (reply: string | CardElement) => Promise<unknown>,
  voiceFence?: VoiceFence,
): RouteDiaryText {
  const store = createDiaryIntentStore(env.DB);
  return async ({ id, userId, text, sentAt, localDay }) => {
    if (sentAt === undefined || !localDay) return undefined;
    let record = await trace.measure('Lettura intento', () => store.read(userId, id));
    if (!record) {
      const metrics: InferenceMetrics = {};
      const classifier = await telegramAiService(env, 'diary-intent', env.DIARY_INTENT_CLASSIFIER, metrics);
      if (!classifier) return undefined;
      if (!(await admitAi(env.DB, env))) return undefined;
      const intent = await trace.measure('Decisione', async (step) => {
        const result = await classifyDiaryIntent(text, classifier, undefined, () => {
          step.status = 'error';
        });
        Object.assign(step, metrics);
        return result;
      });
      record = await trace.measure('Salvataggio intento', () =>
        store.getOrCreate({
          ownerId: userId,
          messageId: id,
          intent,
          voiceFence,
          text,
          sentAt,
          localDay,
        }),
      );
    }
    if (!record) throw new Error('Diary intent could not be recorded');
    trace.intent = record.intent;
    if (record.intent === 'save') return undefined;
    if (record.intent === 'tasks') {
      const reply = await trace.measure('Lettura attività', () => showTasks(env.DB, userId));
      return () => send(reply);
    }
    if (record.intent === 'today') {
      const reply = await trace.measure('Lettura diario', () =>
        todayDiaryReply(env, userId, localDay, env.BUDDY_DIARY_TIME_ZONE || defaultDiaryTimeZone),
      );
      return async () => {
        if (reply) await send(reply);
      };
    }
    if (!record.text || record.choice) {
      trace.status = 'skipped';
      return async () => {};
    }
    return () =>
      send(
        Card({
          title: 'Vuoi vedere gli appunti di oggi o salvare questo messaggio?',
          children: [
            Actions([
              Button({ id: 'diary-today', label: 'Mostra gli appunti', value: id }),
              Button({ id: 'diary-save', label: 'Salva come appunto', value: id }),
            ]),
          ],
        }),
      );
  };
}

async function finishDiaryChoice(
  env: Env,
  trace: ExecutionTrace,
  ownerId: string,
  messageId: string,
  choice: 'save' | 'today',
  send: (reply: string) => Promise<unknown>,
  confirmSave = send,
) {
  const store = createDiaryIntentStore(env.DB);
  const result = await trace.measure('Chiarimento', () => store.choose({ ownerId, messageId, choice }));
  if (!result.accepted) {
    trace.status = 'skipped';
    await trace.measure('Risposta', () =>
      send(
        result.record?.choice
          ? 'Hai già scelto per questo messaggio.'
          : 'Non trovo un chiarimento attivo. Inviami di nuovo l’appunto oppure usa /oggi.',
      ),
    );
    return;
  }
  trace.intent = choice;
  if (choice === 'today') {
    const timeZone = env.BUDDY_DIARY_TIME_ZONE || defaultDiaryTimeZone;
    const reply = await trace.measure('Lettura diario', () =>
      todayDiaryReply(env, ownerId, diaryDayAt(Date.now(), timeZone), timeZone),
    );
    if (reply) await trace.measure('Risposta', () => send(reply));
  } else if (result.payload) {
    await Effect.runPromise(
      capture(
        { channel: 'telegram', id: messageId, userId: ownerId, ...result.payload },
        undefined,
        { testUser: env.TELEGRAM_USER },
        (reply) => trace.measure('Risposta', () => confirmSave(reply)),
        async () => '',
      ).pipe(Effect.provide(cloudflareDiary(env.DB, undefined, trace))),
    );
    await store.completeSave(ownerId, messageId);
  }
}

function telegramAdapter(env: Env, ctx?: ExecutionContext) {
  const token = env.TELEGRAM_BOT_TOKEN || env.TELEGRAM_TOKEN;
  if (!token || !env.TELEGRAM_WEBHOOK_SECRET) throw new Error('Telegram adapter unavailable');
  const config = {
    botToken: token,
    secretToken: env.TELEGRAM_WEBHOOK_SECRET,
    mode: 'webhook',
    apiUrl: env.TELEGRAM_API_URL,
    persistThreadHistory: false,
    longMessages: 'split',
    logger,
  } as const;
  return new BuddyTelegramAdapter(config, Boolean(env.VOICE_QUEUE), ctx);
}

function nextVoiceQuotaAttempt(now: number): number {
  return (Math.floor(now / millisecondsPerDay) + 1) * millisecondsPerDay + 60_000;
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

function transcribeWithTrace(env: Env, trace: ExecutionTrace, bytes: Uint8Array) {
  return trace.measure('Trascrizione', async (step) => {
    if (!(await admitAi(env.DB, env))) throw new AiPaused();
    if (!env.PILOT_VOICE_TRANSCRIBER) step.model = 'openai/whisper-large-v3-turbo';
    const transcript = await transcribeVoice(
      bytes,
      env.BUDDY_STT_ACCOUNT_ID,
      env.BUDDY_STT_API_TOKEN,
      env.PILOT_VOICE_TRANSCRIBER,
    );
    if (!transcript.trim()) trace.status = 'skipped';
    return transcript;
  });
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
          if (failure._tag === 'VoiceFailure') {
            if (failure.cause instanceof WorkersAIQuotaExhausted) return 'quota' as const;
            if (failure.cause instanceof AiPaused) return 'paused' as const;
          }
          return 'retry' as const;
        },
        onSuccess: () => 'processed' as const,
      }),
    ),
  );
}

async function handleVoiceQueue(
  batch: MessageBatch<unknown>,
  env: Env,
  ctx?: ExecutionContext,
): Promise<void> {
  let token: string;
  let adapter: ReturnType<typeof telegramAdapter>;
  let ownerId: string | null;
  let store: ReturnType<typeof createVoiceDeferredStore>;
  token = env.TELEGRAM_BOT_TOKEN || env.TELEGRAM_TOKEN || '';
  if (!token || !env.TELEGRAM_WEBHOOK_SECRET) throw new Error('Queue configuration unavailable');
  adapter = telegramAdapter(env);
  ownerId = await telegramOwner(env);
  store = createVoiceDeferredStore(env.DB);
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
          const alreadySaved =
            blockedUntil !== null &&
            (await env.DB.prepare("SELECT 1 FROM diary WHERE channel='telegram' AND message_id=? AND owner=?")
              .bind(job.messageId, ownerId)
              .first());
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

async function recoverDeferredVoice(env: Env, ownerId: string | null, ctx?: ExecutionContext): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN || env.TELEGRAM_TOKEN;
  if (!env.VOICE_QUEUE || !token || !env.TELEGRAM_WEBHOOK_SECRET) return;
  const store = createVoiceDeferredStore(env.DB);
  await store.expire(null, Date.now());
  if (!ownerId) return;
  if (await aiPaused(env.DB, env)) return;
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

type MediaTransport = NonNullable<Parameters<WhatsAppAdapter['downloadMedia']>[1]>;

class LocalWhatsAppAdapter extends WhatsAppAdapter {
  override downloadMedia(id: string) {
    // shortcut: use the local fetch mock for media bytes; verify the SDK's default transport on real WhatsApp later.
    return super.downloadMedia(id, async (url, signal, headers) => {
      if (url.origin !== fakeWhatsAppOrigin) throw new Error('Only the fake media host is allowed');
      const response = await fetch(url, {
        signal,
        headers: { ...headers, 'accept-encoding': 'identity' },
        redirect: 'manual',
      });
      const reader = response.body?.getReader();
      return {
        statusCode: response.status,
        headers: Object.fromEntries(response.headers),
        destroy() {
          void reader?.cancel().catch(() => {});
        },
        async *[Symbol.asyncIterator]() {
          if (!reader) return;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) return;
              yield value;
            }
          } finally {
            reader.releaseLock();
          }
        },
      } as Awaited<ReturnType<MediaTransport>>;
    });
  }
}

export default {
  async fetch(request, env, ctx?: ExecutionContext) {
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
      if (provided.length !== expected.length || !crypto.subtle.timingSafeEqual(provided, expected)) {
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
      const config = {
        accessToken: env.WHATSAPP_ACCESS_TOKEN,
        appSecret: env.WHATSAPP_APP_SECRET,
        phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
        verifyToken: env.WHATSAPP_VERIFY_TOKEN,
        apiUrl: env.WHATSAPP_API_URL,
        userName: 'buddy_test_bot',
        logger,
      };
      adapter =
        env.WHATSAPP_API_URL === fakeWhatsAppOrigin
          ? new LocalWhatsAppAdapter(config)
          : createWhatsAppAdapter(config);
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
    if (channel === 'telegram') {
      // Validate the configured IANA zone before handling Telegram flows.
      zoneFormatter(diaryTimeZone);
      const onOwnerCommand = (
        name: string,
        handle: (
          command: OwnerCommand,
          event: SlashCommandEvent,
          trace: ExecutionTrace,
        ) => string | void | Promise<string | void>,
      ) => {
        chat.onSlashCommand(name, async (event) => {
          const command = await telegramOwnerCommand(event.raw, event.user.userId, env);
          if (!command) return;
          await observeExecution(env.DB, ctx, 'telegram', 'command', async (trace) => {
            const reply =
              name === '/salva'
                ? await handle(command, event, trace)
                : await trace.measure('Comando', () => handle(command, event, trace));
            if (reply !== undefined) await trace.measure('Risposta', () => event.channel.post(reply));
          });
        });
      };

      onOwnerCommand('/integrazioni', ({ ownerId }) => showIntegrations(env, ownerId));
      onOwnerCommand('/ai_budget', () => aiBudgetStatus(env.DB, env));
      onOwnerCommand('/ai_pausa', async () => {
        if (env.BUDDY_AI_LIMITS === undefined)
          return 'I limiti AI di Buddy vanno attivati nella configurazione.';
        await stopAi(env.DB, 'manual');
        return 'AI in pausa. Le richieste già partite possono terminare.';
      });
      onOwnerCommand('/ai_riprendi', async () => {
        if (!aiEnabled(env) || env.BUDDY_AI_LIMITS === undefined)
          return 'L’AI va abilitata nella configurazione.';
        await resumeAi(env.DB);
        return aiBudgetStatus(env.DB, env);
      });
      onOwnerCommand('/evidenze', ({ ownerId }, { text }) => showIntegrationEvidence(env, ownerId, text));
      onOwnerCommand('/collega', ({ ownerId }, { text }) => launchIntegration(env, ownerId, text));
      for (const [name, action] of [
        ['/risorse', 'browse'],
        ['/segui', 'select'],
        ['/rimuovirisorsa', 'remove'],
      ] as const) {
        onOwnerCommand(name, (command, { text }) =>
          integrationResources(env, { ...command, action, args: text }),
        );
      }
      onOwnerCommand('/scollega', (command, { text }) =>
        disconnectIntegration(env, { ...command, args: text }),
      );
      onOwnerCommand('/giorno', ({ ownerId, sentAt }, { text }) =>
        showDailyNote(env.DB, {
          ownerId,
          today: diaryDayAt(sentAt, diaryTimeZone),
          timeZone: diaryTimeZone,
          args: text,
        }),
      );
      onOwnerCommand('/vocali', async ({ ownerId }) => {
        const store = createVoiceDeferredStore(env.DB);
        const [{ pending, expired }, blockedUntil] = await Promise.all([
          store.counts(ownerId),
          store.getQuotaUntil(ownerId, Date.now()),
        ]);
        const retryAfter =
          blockedUntil === null
            ? ''
            : `\nNuovi tentativi dopo ${new Intl.DateTimeFormat('it-IT', { timeZone: diaryTimeZone, dateStyle: 'short', timeStyle: 'short' }).format(blockedUntil)}.`;
        return `Vocali in attesa · ${pending}\nVocali scaduti da reinviare · ${expired}${retryAfter}`;
      });
      onOwnerCommand('/salva', async ({ ownerId }, { raw, channel }, trace) => {
        const originalId = ownerReplyMessageId(raw, ownerId);
        if (!originalId) return 'Rispondi con /salva al tuo messaggio originale da chiarire.';
        await finishDiaryChoice(
          env,
          trace,
          ownerId,
          originalId,
          'save',
          (reply) => channel.post(reply),
          (reply) => telegramAdapter(env).postMessage(channel.id, reply, originalId),
        );
      });
      onOwnerCommand('/correggi', async ({ ownerId, commandId, sentAt }, event) => {
        const text = event.text.trim();
        const sourceMessageId = ownerReplyMessageId(event.raw, ownerId);
        if (!text || !sourceMessageId)
          return 'Rispondi alla tua annotazione originale con /correggi e il testo aggiornato.';
        const result = await correctDiaryEntry(env.DB, {
          ownerId,
          commandId,
          sourceMessageId,
          at: sentAt,
          text,
        });
        return result === 'missing'
          ? 'Non trovo un’annotazione correggibile per quel messaggio.'
          : result === 'unchanged'
            ? 'L’annotazione non è cambiata.'
            : 'Annotazione corretta.';
      });
      onOwnerCommand('/obiettivi', (command, { text }) =>
        handleGoalCommand({
          ...command,
          db: env.DB,
          localDay: diaryDayAt(command.sentAt, diaryTimeZone),
          args: text.trim(),
        }),
      );
      onOwnerCommand('/status', ({ ownerId, sentAt }, { text }) =>
        showStatus({ db: env.DB, ownerId, area: text, localDay: diaryDayAt(sentAt, diaryTimeZone) }),
      );
      onOwnerCommand('/attivita', (command, { text }) =>
        handleTaskCommand({ ...command, db: env.DB, args: text }),
      );
      onOwnerCommand('/promemoria', (command, { text }) =>
        handleReminderCommand({
          ...command,
          store: createReminderStore(env.DB),
          defaultTimeZone: diaryTimeZone,
          args: text.trim(),
        }),
      );
      for (const [name, cadence] of [
        ['/settimana', 'week'],
        ['/mese', 'month'],
      ] as const) {
        onOwnerCommand(name, ({ ownerId, sentAt }, { text }) =>
          handlePeriodReport({
            store: createPeriodReportStore(env.DB),
            ownerId,
            cadence,
            today: diaryDayAt(sentAt, diaryTimeZone),
            args: text,
          }),
        );
      }
      onOwnerCommand('/oggi', ({ ownerId, sentAt }, { text }) =>
        todayDiaryReply(env, ownerId, diaryDayAt(sentAt, diaryTimeZone), diaryTimeZone, text.trim()),
      );
      chat.onAction(['diary-today', 'diary-save'], async (event) => {
        const thread = event.thread;
        const telegram = event.adapter;
        if (!(telegram instanceof TelegramAdapter)) return;
        const ownerId = event.user.userId;
        const messageId = event.value;
        const raw = telegramRawMessage(event.raw);
        if (!thread || !messageId || raw?.chat?.type !== 'private' || String(raw.chat.id) !== ownerId) return;
        const [originalChatId, originalId, extra] = messageId.split(':');
        if (originalChatId !== ownerId || !/^[1-9]\d{0,15}$/u.test(originalId ?? '') || extra !== undefined)
          return;
        if ((await telegramOwner(env)) !== ownerId) return;
        await observeExecution(env.DB, ctx, 'telegram', 'command', async (trace) => {
          await finishDiaryChoice(
            env,
            trace,
            ownerId,
            messageId,
            event.actionId === 'diary-save' ? 'save' : 'today',
            (reply) => thread.post(reply),
            (reply) => telegram.postMessage(event.threadId, reply, messageId),
          );
        });
      });
    }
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
          channel === 'whatsapp' && audio
            ? ''
            : typeof originalText === 'string'
              ? originalText
              : message.text;
        const privateTelegram =
          raw?.chat?.type === 'private' && String(raw.chat.id) === message.author.userId;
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
            if (media.fileSize !== undefined && media.fileSize > maxVoiceBytes) {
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
              if (!env.TELEGRAM_API_URL && !env.WHATSAPP_API_URL)
                console.warn('Test capture failed', channel);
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
  },
  async queue(batch, env, ctx?: ExecutionContext) {
    try {
      await handleVoiceQueue(batch, env, ctx);
    } catch {
      throw new Error(queueSetupFailure);
    }
  },
  async scheduled(controller, env, ctx?: ExecutionContext) {
    const cleanup = expireExecutions(env.DB).catch(() => console.warn('Buddy telemetry cleanup unavailable'));
    if (ctx) ctx.waitUntil(cleanup);
    else await cleanup;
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
    let outcomes: PromiseSettledResult<unknown>[];
    try {
      outcomes = await Promise.allSettled([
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
  },
} satisfies ExportedHandler<Env>;
