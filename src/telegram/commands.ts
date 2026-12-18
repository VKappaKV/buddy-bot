import { aiBudgetStatus, aiEnabled, resumeAi, stopAi } from '../ai/budget.ts';
import { changeMemory, readContext } from '../agent/context.ts';
import { memoryCard } from './agent.ts';
import { TelegramAdapter } from '@chat-adapter/telegram';
import { type Chat, type SlashCommandEvent } from 'chat';
import { localDay as diaryDayAt, zoneFormatter } from '../calendar.ts';
import { showDailyNote } from '../daily/note/view.ts';
import { correctDiaryEntry } from '../diary/correction.ts';
import { showStatus } from '../diary/status-command.ts';
import { observeExecution, type ExecutionTrace } from '../execution-log.ts';
import { handleGoalCommand } from '../goal/command.ts';
import {
  disconnectIntegration,
  integrationResources,
  launchIntegration,
  showIntegrationEvidence,
  showIntegrations,
} from '../integration/commands.ts';
import { handlePeriodReport } from '../period-report/command.ts';
import { createPeriodReportStore } from '../period-report/store.ts';
import { handleReminderCommand } from '../reminder/command.ts';
import { createReminderStore } from '../reminder/store.ts';
import { handleTaskCommand } from '../task/command.ts';
import { createVoiceDeferredStore } from '../voice/deferred-store.ts';
import { defaultDiaryTimeZone } from '../runtime/env.ts';
import type { Env } from '../runtime/env.ts';
import { telegramAdapter } from './adapter.ts';
import {
  telegramOwner,
  telegramOwnerCommand,
  ownerReplyMessageId,
  telegramRawMessage,
  type OwnerCommand,
} from './owner.ts';
import { todayDiaryReply, finishDiaryChoice } from './diary.ts';

export function registerTelegramCommands(chat: Chat, env: Env, ctx?: ExecutionContext) {
  const diaryTimeZone = env.BUDDY_DIARY_TIME_ZONE || defaultDiaryTimeZone;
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

  onOwnerCommand('/ai_budget', () => aiBudgetStatus(env.DB, env));
  onOwnerCommand('/ricordi', async ({ ownerId }, event) => {
    const { memory } = await readContext(env.DB, ownerId);
    await event.channel.post(memoryCard(memory));
  });
  onOwnerCommand('/ai_pausa', async () => {
    if (env.BUDDY_AI_LIMITS === undefined) return 'I limiti AI di Buddy vanno attivati nella configurazione.';
    await stopAi(env.DB, 'manual');
    return 'AI in pausa. Le richieste già partite possono terminare.';
  });
  onOwnerCommand('/ai_riprendi', async () => {
    if (!aiEnabled(env) || env.BUDDY_AI_LIMITS === undefined)
      return 'L’AI va abilitata nella configurazione.';
    await resumeAi(env.DB);
    return aiBudgetStatus(env.DB, env);
  });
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
  onOwnerCommand('/scollega', (command, { text }) => disconnectIntegration(env, { ...command, args: text }));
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
  chat.onAction(['diary-today', 'diary-save', 'memory-keep', 'memory-skip', 'memory-drop'], async (event) => {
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
      const action = event.actionId;
      if (action === 'memory-keep' || action === 'memory-skip' || action === 'memory-drop') {
        if (!env.BUDDY_AGENT_MODEL && action === 'memory-keep') return;
        const reply = await trace.measure('Comando', () => changeMemory(env.DB, ownerId, messageId, action));
        await trace.measure('Risposta', () => thread.post(reply));
        return;
      }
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
