import { createMemoryState } from '@chat-adapter/state-memory';
import { createTelegramAdapter, TelegramAdapter, type TelegramMessage } from '@chat-adapter/telegram';
import { createWhatsAppAdapter, WhatsAppAdapter } from '@chat-adapter/whatsapp';
import { Chat, ConsoleLogger, type WebhookOptions } from 'chat';
import { Effect } from 'effect';
import { capture, cloudflareDiary, listDiaryDay } from './capture.ts';
import { finalizeClosedDays } from './daily-finalization.ts';
import { createDailyNoteStore } from './daily-note-store.ts';
import { showDailyNote } from './daily-note-view.ts';
import { createDailySummarizerGate } from './daily-summarizer-gate.ts';
import { createDailySummarizer } from './daily-summarizer.ts';
import { correctDiaryEntry } from './diary-correction.ts';
import { handleGoalCommand } from './goal-command.ts';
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
} from './integrations.ts';
import { handlePeriodReport, periodRangeForDay, refreshPeriodReport } from './period-report-command.ts';
import { createPeriodReportStore } from './period-report-store.ts';
import { handleReminderCommand } from './reminder-command.ts';
import { dispatchReminders } from './reminder-dispatch.ts';
import { createReminderStore } from './reminder-store.ts';
import { transcribeVoice, WorkersAIQuotaExhausted } from './transcription.ts';
import { createVoiceDeferredStore } from './voice-deferred-store.ts';
import { decodeVoiceJob, downloadTelegramVoice, type VoiceJob } from './voice-job.ts';

interface Env extends IntegrationEnv {
  DAILY_SUMMARIZER?: Fetcher;
  PILOT_VOICE_TRANSCRIBER?: Fetcher;
  BUDDY_STT_ACCOUNT_ID?: string;
  BUDDY_STT_API_TOKEN?: string;
  BUDDY_DIARY_TIME_ZONE?: string;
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

function diaryDayAt(epochMs: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(epochMs);
  const part = (type: string) => parts.find((item) => item.type === type)?.value;
  const year = part('year');
  const month = part('month');
  const day = part('day');
  if (!year || !month || !day) throw new Error('Unable to derive diary day');
  return `${year}-${month}-${day}`;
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

async function finalizeTelegramDiary(env: Env, ownerId: string, tick: Date): Promise<void> {
  const summarizer = env.DAILY_SUMMARIZER;
  if (!summarizer) return;
  const today = diaryDayAt(tick.getTime(), env.BUDDY_DIARY_TIME_ZONE || defaultDiaryTimeZone);
  const closed = await finalizeClosedDays({
    store: createDailyNoteStore(env.DB),
    ownerId,
    beforeLocalDay: today,
    now: Date.now,
    limit: 1,
    sourceLimit: 500,
    leaseMs: 60_000,
    provider: createDailySummarizer({
      service: summarizer,
      gate: createDailySummarizerGate(env.DB),
      now: Date.now,
    }),
  });
  const finalized = closed.find((outcome) => outcome.status === 'finalized');
  if (!finalized) return;
  const store = createPeriodReportStore(env.DB);
  for (const cadence of ['week', 'month'] as const) {
    const range = periodRangeForDay(cadence, finalized.localDay);
    if (range.endDayExclusive <= today) await refreshPeriodReport({ store, ownerId, range, today });
  }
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
    ).pipe(
      Effect.provide(
        cloudflareDiary(env.DB, {
          ownerId: job.userId,
          messageId: job.messageId,
          fixedOwnerId: env.TELEGRAM_USER,
          leaseToken,
        }),
      ),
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
      new Intl.DateTimeFormat('en-CA', { timeZone: diaryTimeZone }).format(0);
    }

    if (channel === 'telegram') {
      chat.onSlashCommand('/integrazioni', async (event) => {
        const command = await telegramOwnerCommand(event.raw, event.user.userId, env);
        if (command) await event.channel.post(await showIntegrations(env, command.ownerId));
      });
      chat.onSlashCommand('/evidenze', async (event) => {
        const command = await telegramOwnerCommand(event.raw, event.user.userId, env);
        if (command)
          await event.channel.post(await showIntegrationEvidence(env, command.ownerId, event.text));
      });
      chat.onSlashCommand('/collega', async (event) => {
        const command = await telegramOwnerCommand(event.raw, event.user.userId, env);
        if (command) await event.channel.post(await launchIntegration(env, command.ownerId, event.text));
      });
      for (const [name, action] of [
        ['/risorse', 'browse'],
        ['/segui', 'select'],
        ['/rimuovirisorsa', 'remove'],
      ] as const) {
        chat.onSlashCommand(name, async (event) => {
          const command = await telegramOwnerCommand(event.raw, event.user.userId, env);
          if (command)
            await event.channel.post(
              await integrationResources(env, { ...command, action, args: event.text }),
            );
        });
      }
      chat.onSlashCommand('/scollega', async (event) => {
        const command = await telegramOwnerCommand(event.raw, event.user.userId, env);
        if (command)
          await event.channel.post(await disconnectIntegration(env, { ...command, args: event.text }));
      });
      chat.onSlashCommand('/giorno', async (event) => {
        const command = await telegramOwnerCommand(event.raw, event.user.userId, env);
        if (!command) return;
        await event.channel.post(
          await showDailyNote(env.DB, {
            ownerId: command.ownerId,
            today: diaryDayAt(command.sentAt, diaryTimeZone),
            timeZone: diaryTimeZone,
            args: event.text,
          }),
        );
      });
      chat.onSlashCommand('/vocali', async (event) => {
        const command = await telegramOwnerCommand(event.raw, event.user.userId, env);
        if (!command) return;
        const store = createVoiceDeferredStore(env.DB);
        const [{ pending, expired }, blockedUntil] = await Promise.all([
          store.counts(command.ownerId),
          store.getQuotaUntil(command.ownerId, Date.now()),
        ]);
        const retryAfter =
          blockedUntil === null
            ? ''
            : `\nNuovi tentativi dopo ${new Intl.DateTimeFormat('it-IT', { timeZone: diaryTimeZone, dateStyle: 'short', timeStyle: 'short' }).format(blockedUntil)}.`;
        await event.channel.post(
          `Vocali in attesa · ${pending}\nVocali scaduti da reinviare · ${expired}${retryAfter}`,
        );
      });
      chat.onSlashCommand('/correggi', async (event) => {
        const command = await telegramOwnerCommand(event.raw, event.user.userId, env);
        if (!command) return;
        const original = telegramRawMessage(event.raw)?.reply_to_message;
        const text = event.text.trim();
        if (
          !text ||
          original?.chat?.type !== 'private' ||
          String(original.chat.id) !== command.ownerId ||
          typeof original.message_id !== 'number' ||
          !Number.isSafeInteger(original.message_id) ||
          original.message_id < 1
        ) {
          await event.channel.post(
            'Rispondi alla tua annotazione originale con /correggi e il testo aggiornato.',
          );
          return;
        }
        const result = await correctDiaryEntry(env.DB, {
          ownerId: command.ownerId,
          commandId: command.commandId,
          sourceMessageId: `${command.ownerId}:${original.message_id}`,
          at: command.sentAt,
          text,
        });
        await event.channel.post(
          result === 'missing'
            ? 'Non trovo un’annotazione correggibile per quel messaggio.'
            : result === 'unchanged'
              ? 'L’annotazione non è cambiata.'
              : 'Annotazione corretta.',
        );
      });
      chat.onSlashCommand('/obiettivi', async (event) => {
        const command = await telegramOwnerCommand(event.raw, event.user.userId, env);
        if (!command) return;
        const reply = await handleGoalCommand({
          ...command,
          db: env.DB,
          localDay: diaryDayAt(command.sentAt, diaryTimeZone),
          args: event.text.trim(),
        });
        await event.channel.post(reply);
      });
      chat.onSlashCommand('/promemoria', async (event) => {
        const command = await telegramOwnerCommand(event.raw, event.user.userId, env);
        if (!command) return;
        const reply = await handleReminderCommand({
          ...command,
          store: createReminderStore(env.DB),
          defaultTimeZone: diaryTimeZone,
          args: event.text.trim(),
        });
        await event.channel.post(reply);
      });
      for (const [name, cadence] of [
        ['/settimana', 'week'],
        ['/mese', 'month'],
      ] as const) {
        chat.onSlashCommand(name, async (event) => {
          const command = await telegramOwnerCommand(event.raw, event.user.userId, env);
          if (!command) return;
          const reply = await handlePeriodReport({
            store: createPeriodReportStore(env.DB),
            ownerId: command.ownerId,
            cadence,
            today: diaryDayAt(command.sentAt, diaryTimeZone),
            args: event.text,
          });
          await event.channel.post(reply);
        });
      }
      chat.onSlashCommand('/oggi', async (event) => {
        const telegramMessage = telegramRawMessage(event.raw);
        if (telegramMessage?.chat?.type !== 'private') return;
        const sentAt = typeof telegramMessage.date === 'number' ? telegramMessage.date * 1000 : undefined;
        if (sentAt === undefined || !Number.isSafeInteger(sentAt) || sentAt < 0) return;
        const localDay = diaryDayAt(sentAt, diaryTimeZone);
        const args = event.text.trim();
        const after = args ? decodeDiaryCursor(args, localDay) : undefined;
        const result = await Effect.runPromise(
          listDiaryDay({ channel: 'telegram', userId: event.user.userId, localDay, after }, policy).pipe(
            Effect.provide(diary),
          ),
        );
        if (!result) return;
        if (args && !after) {
          await event.channel.post('Pagina non valida. Usa /oggi per aprire il diario di oggi.');
          return;
        }
        if (result.entries.length === 0) {
          await event.channel.post('Oggi non hai ancora annotato nulla.');
          return;
        }
        const lines = result.entries.map((entry) => {
          const time = new Intl.DateTimeFormat('it-IT', {
            timeZone: diaryTimeZone,
            hour: '2-digit',
            minute: '2-digit',
          }).format(entry.sentAt);
          return `${time} — ${entry.text}`;
        });
        const next = result.next
          ? `\n\nContinua: /oggi ${encodeDiaryCursor(localDay, result.next.sentAt, result.next.messageId)}`
          : '';
        await event.channel.post(`Diario di oggi (${localDay}):\n\n${lines.join('\n\n')}${next}`);
      });
    }
    let persisted = true;
    chat.onDirectMessage(async (thread, message) => {
      if (message.author.isBot || message.metadata.edited) return;
      const audio = message.attachments.find((attachment) => attachment.type === 'audio');
      const text = channel === 'whatsapp' && audio ? '' : message.text;
      const sentAt = channel === 'telegram' ? epochMs(message.metadata.dateSent) : undefined;
      if (channel === 'telegram' && env.VOICE_QUEUE && audio && sentAt !== undefined) {
        const raw = telegramRawMessage(message.raw);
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
            caption: typeof raw.caption === 'string' ? raw.caption : message.text,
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
  async scheduled(_controller, env) {
    let ownerId: string | null;
    try {
      ownerId = await telegramOwner(env);
      if (!ownerId) {
        await recoverDeferredVoice(env, null);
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
        runIntegrationEvidence(env, ownerId),
        recoverDeferredVoice(env, ownerId),
      ]);
    } catch {
      throw new Error(scheduledFailure);
    }
    const failed = outcomes.find((outcome) => outcome.status === 'rejected');
    if (failed) throw new Error(scheduledFailure);
  },
} satisfies ExportedHandler<Env>;
