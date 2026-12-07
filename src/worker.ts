import { createMemoryState } from '@chat-adapter/state-memory';
import { createTelegramAdapter, TelegramAdapter, type TelegramMessage } from '@chat-adapter/telegram';
import { createWhatsAppAdapter, WhatsAppAdapter } from '@chat-adapter/whatsapp';
import {
  Actions,
  Button,
  Card,
  Chat,
  ConsoleLogger,
  type CardElement,
  type SlashCommandEvent,
  type WebhookOptions,
} from 'chat';
import { Effect } from 'effect';
import { aiAdminPath, serveAiAdmin } from './ai/admin.ts';
import { openRouterService } from './ai/openrouter.ts';
import { readAiRoute, type AiUse } from './ai/routes.ts';
import { localDay as diaryDayAt, zoneFormatter } from './calendar.ts';
import { capture, cloudflareDiary, listDiaryDay, type RouteDiaryText } from './diary/capture.ts';
import { finalizeClosedDays, prepareEveningRecap } from './daily/finalization.ts';
import { createDailyNoteStore } from './daily/note/store.ts';
import { showDailyNote } from './daily/note/view.ts';
import { createDailySummarizerGate } from './daily/summarizer/gate.ts';
import { createDailySummarizer } from './daily/summarizer/provider.ts';
import { dispatchDiaryBriefing } from './diary/briefing.ts';
import { correctDiaryEntry } from './diary/correction.ts';
import { classifyDiaryIntent, createDiaryIntentStore } from './diary/intent.ts';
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
import { handleTaskCommand, showTasks } from './task/command.ts';
import { transcribeVoice, WorkersAIQuotaExhausted } from './voice/transcription.ts';
import { createVoiceDeferredStore } from './voice/deferred-store.ts';
import type { VoiceFence } from './voice/fence.ts';
import { decodeVoiceJob, downloadTelegramVoice, type VoiceJob } from './voice/job.ts';

interface Env extends IntegrationEnv {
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

class QueueTelegramAdapter extends TelegramAdapter {
  protected override startTypingForPrivateMessage(
    telegramMessage: TelegramMessage,
    threadId: string,
    options?: WebhookOptions,
  ): void {
    if (telegramMessage.voice || telegramMessage.audio) return;
    super.startTypingForPrivateMessage(telegramMessage, threadId, options);
  }
}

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

async function telegramAiService(env: Env, use: AiUse, defaultService?: Fetcher) {
  const key = env.BUDDY_OPENROUTER_API_KEY;
  if (!key) return defaultService;
  const route = await readAiRoute(env.DB, use);
  return route ? openRouterService(key, use, route) : defaultService;
}

async function createTelegramSummarizer(env: Env) {
  const service = await telegramAiService(env, 'daily-summary', env.DAILY_SUMMARIZER);
  return (
    service &&
    createDailySummarizer({
      service,
      gate: createDailySummarizerGate(env.DB),
      now: Date.now,
    })
  );
}

async function finalizeTelegramDiary(env: Env, ownerId: string, tick: Date): Promise<void> {
  const provider = await createTelegramSummarizer(env);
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

async function sendDiaryBriefings(env: Env, ownerId: string, tick: Date): Promise<void> {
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
        provider: await createTelegramSummarizer(env),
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
  send: (reply: string | CardElement) => Promise<unknown>,
  voiceFence?: VoiceFence,
): RouteDiaryText {
  const store = createDiaryIntentStore(env.DB);
  return async ({ id, userId, text, sentAt, localDay }) => {
    if (sentAt === undefined || !localDay) return undefined;
    const existing = await store.read(userId, id);
    const classifier = existing
      ? undefined
      : await telegramAiService(env, 'diary-intent', env.DIARY_INTENT_CLASSIFIER);
    if (!existing && !classifier) return undefined;
    const record =
      existing ??
      (await store.getOrCreate({
        ownerId: userId,
        messageId: id,
        intent: await classifyDiaryIntent(text, classifier),
        voiceFence,
        text,
        sentAt,
        localDay,
      }));
    if (!record) throw new Error('Diary intent could not be recorded');
    if (record.intent === 'save') return undefined;
    if (record.intent === 'tasks') {
      const reply = await showTasks(env.DB, userId);
      return () => send(reply);
    }
    if (record.intent === 'today') {
      const reply = await todayDiaryReply(
        env,
        userId,
        localDay,
        env.BUDDY_DIARY_TIME_ZONE || defaultDiaryTimeZone,
      );
      return async () => {
        if (reply) await send(reply);
      };
    }
    if (!record.text || record.choice) return async () => {};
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
  ownerId: string,
  messageId: string,
  choice: 'save' | 'today',
  send: (reply: string) => Promise<unknown>,
  confirmSave = send,
) {
  const store = createDiaryIntentStore(env.DB);
  const result = await store.choose({ ownerId, messageId, choice });
  if (!result.accepted) {
    await send(
      result.record?.choice
        ? 'Hai già scelto per questo messaggio.'
        : 'Non trovo un chiarimento attivo. Inviami di nuovo l’appunto oppure usa /oggi.',
    );
    return;
  }
  if (choice === 'today') {
    const timeZone = env.BUDDY_DIARY_TIME_ZONE || defaultDiaryTimeZone;
    const reply = await todayDiaryReply(env, ownerId, diaryDayAt(Date.now(), timeZone), timeZone);
    if (reply) await send(reply);
  } else if (result.payload) {
    await Effect.runPromise(
      capture(
        { channel: 'telegram', id: messageId, userId: ownerId, ...result.payload },
        undefined,
        { testUser: env.TELEGRAM_USER },
        confirmSave,
        async () => '',
      ).pipe(Effect.provide(cloudflareDiary(env.DB))),
    );
    await store.completeSave(ownerId, messageId);
  }
}

function telegramAdapter(env: Env) {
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
  return env.VOICE_QUEUE ? new QueueTelegramAdapter(config) : createTelegramAdapter(config);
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

async function processVoiceJob(
  job: VoiceJob,
  env: Env,
  token: string,
  adapter: ReturnType<typeof telegramAdapter>,
  leaseToken?: string,
): Promise<'processed' | 'quota' | 'retry'> {
  const voiceFence = {
    ownerId: job.userId,
    messageId: job.messageId,
    fixedOwnerId: env.TELEGRAM_USER,
    leaseToken,
  };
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
        download: () => downloadTelegramVoice(job, { botToken: token, apiUrl: env.TELEGRAM_API_URL }),
      },
      { testUser: env.TELEGRAM_USER, pairCode: env.TELEGRAM_PAIR_CODE },
      (text) => adapter.postMessage(job.threadId, text, job.messageId),
      (bytes) =>
        transcribeVoice(
          bytes,
          env.BUDDY_STT_ACCOUNT_ID,
          env.BUDDY_STT_API_TOKEN,
          env.PILOT_VOICE_TRANSCRIBER,
        ),
      createDiaryTextRoute(
        env,
        (reply) => adapter.postMessage(job.threadId, reply, job.messageId),
        voiceFence,
      ),
    ).pipe(
      Effect.provide(cloudflareDiary(env.DB, voiceFence)),
      Effect.match({
        onFailure: (failure) =>
          failure._tag === 'VoiceFailure' && failure.cause instanceof WorkersAIQuotaExhausted
            ? ('quota' as const)
            : ('retry' as const),
        onSuccess: () => 'processed' as const,
      }),
    ),
  );
}

async function handleVoiceQueue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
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
      const now = Date.now();
      const blockedUntil = await store.getQuotaUntil(ownerId, now);
      const alreadySaved =
        blockedUntil !== null &&
        (await env.DB.prepare("SELECT 1 FROM diary WHERE channel='telegram' AND message_id=? AND owner=?")
          .bind(job.messageId, ownerId)
          .first());
      if (blockedUntil !== null && !alreadySaved) {
        await store.defer(job, blockedUntil, now + deferredVoiceRetention, now);
      } else {
        const outcome = await processVoiceJob(job, env, token, adapter);
        if (outcome === 'retry') {
          message.retry();
          continue;
        }
        if (outcome === 'quota') {
          const failedAt = Date.now();
          const retryAt = nextVoiceQuotaAttempt(failedAt);
          await store.defer(job, retryAt, failedAt + deferredVoiceRetention, failedAt, retryAt);
        }
      }
      message.ack();
    } catch {
      message.retry();
    }
  }
}

async function recoverDeferredVoice(env: Env, ownerId: string | null): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN || env.TELEGRAM_TOKEN;
  if (!env.VOICE_QUEUE || !token || !env.TELEGRAM_WEBHOOK_SECRET) return;
  const store = createVoiceDeferredStore(env.DB);
  await store.expire(null, Date.now());
  if (!ownerId) return;
  const lease = await store.claimDue(ownerId, Date.now(), crypto.randomUUID(), deferredVoiceLease);
  if (!lease) return;
  const adapter = telegramAdapter(env);
  if (!matchesVoiceOwner(lease.job, adapter)) {
    await store.retry(ownerId, lease.job.messageId, lease.token, Date.now(), lease.expiresAt);
    return;
  }
  const outcome = await processVoiceJob(lease.job, env, token, adapter, lease.token);
  const now = Date.now();
  if (outcome === 'processed') {
    if ((await telegramOwner(env)) !== ownerId) return;
    await store.finish(ownerId, lease.job.messageId, lease.token, now);
  } else {
    const retryAt = outcome === 'quota' ? nextVoiceQuotaAttempt(now) : now + deferredVoiceRetry;
    await store.retry(
      ownerId,
      lease.job.messageId,
      lease.token,
      now,
      retryAt,
      outcome === 'quota' ? retryAt : undefined,
    );
  }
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
      if (path === aiAdminPath)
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
      adapter = telegramAdapter(env);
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

    const diary = cloudflareDiary(env.DB);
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
        handle: (command: OwnerCommand, event: SlashCommandEvent) => string | void | Promise<string | void>,
      ) => {
        chat.onSlashCommand(name, async (event) => {
          const command = await telegramOwnerCommand(event.raw, event.user.userId, env);
          if (!command) return;
          const reply = await handle(command, event);
          if (reply !== undefined) await event.channel.post(reply);
        });
      };

      onOwnerCommand('/integrazioni', ({ ownerId }) => showIntegrations(env, ownerId));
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
      onOwnerCommand('/salva', async ({ ownerId }, { raw, channel }) => {
        const originalId = ownerReplyMessageId(raw, ownerId);
        if (!originalId) return 'Rispondi con /salva al tuo messaggio originale da chiarire.';
        await finishDiaryChoice(
          env,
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
        await finishDiaryChoice(
          env,
          ownerId,
          messageId,
          event.actionId === 'diary-save' ? 'save' : 'today',
          (reply) => thread.post(reply),
          (reply) => telegram.postMessage(event.threadId, reply, messageId),
        );
      });
    }
    let persisted = true;
    chat.onDirectMessage(async (thread, message) => {
      if (message.author.isBot || message.metadata.edited) return;
      const audio = message.attachments.find((attachment) => attachment.type === 'audio');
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
          if (media.fileSize !== undefined && media.fileSize > maxVoiceBytes) {
            await thread.reply(
              message,
              'Il vocale è troppo lungo. Inviamene uno più breve oppure scrivimi il testo.',
            );
            return;
          }
          const job = decodeVoiceJob({
            messageId: message.id,
            threadId: thread.id,
            userId: message.author.userId,
            ...media,
            caption: text,
            sentAt,
            localDay: diaryDayAt(sentAt, diaryTimeZone),
          });
          if (!job) throw new Error('Invalid Telegram voice payload');
          await env.VOICE_QUEUE.send(job);
          return;
        }
      }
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
          audio && { size: audio.size, download: audio.fetchData },
          policy,
          (text) => thread.reply(message, text),
          (bytes) =>
            transcribeVoice(
              bytes,
              env.BUDDY_STT_ACCOUNT_ID,
              env.BUDDY_STT_API_TOKEN,
              env.PILOT_VOICE_TRANSCRIBER,
            ),
          privateTelegram ? createDiaryTextRoute(env, (reply) => thread.reply(message, reply)) : undefined,
        ).pipe(Effect.provide(diary)),
      );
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
  async queue(batch, env) {
    try {
      await handleVoiceQueue(batch, env);
    } catch {
      throw new Error(queueSetupFailure);
    }
  },
  async scheduled(controller, env) {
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
        finalizeTelegramDiary(env, ownerId, now),
        sendDiaryBriefings(env, ownerId, new Date(controller.scheduledTime)),
        runIntegrationEvidence(env, ownerId),
        recoverDeferredVoice(env, ownerId),
        createDiaryIntentStore(env.DB).cleanupExpired(now.getTime(), 50),
      ]);
    } catch {
      throw new Error(scheduledFailure);
    }
    const failed = outcomes.find((outcome) => outcome.status === 'rejected');
    if (failed) throw new Error(scheduledFailure);
  },
} satisfies ExportedHandler<Env>;
