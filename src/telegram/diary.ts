import { admitAi } from '../ai/budget.ts';
import { Actions, Button, Card, type CardElement } from 'chat';
import { Effect, Option, Schema } from 'effect';
import { localDay as diaryDayAt, zoneFormatter } from '../calendar.ts';
import {
  capture,
  cloudflareDiary,
  listDiaryDay,
  type RouteDiaryText,
  type DiaryTextDecision,
} from '../diary/capture.ts';
import {
  classifyDiaryIntent,
  createDiaryIntentStore,
  readTelegramRoute,
  type DiaryIntent,
} from '../diary/intent.ts';
import type { InferenceMetrics } from '../ai/openrouter.ts';
import type { ExecutionTrace } from '../execution-log.ts';
import { showTasks } from '../task/command.ts';
import type { VoiceFence } from '../voice/fence.ts';
import { defaultDiaryTimeZone } from '../runtime/env.ts';
import type { Env } from '../runtime/env.ts';
import { encodeBase64Url, decodeBase64Url } from '../encoding.ts';
import { telegramAiService } from './ai.ts';
import { routeAgent } from './agent.ts';

function encodeDiaryCursor(day: string, sentAt: number, messageId: string): string {
  return encodeBase64Url(new TextEncoder().encode(JSON.stringify({ d: day, s: sentAt, m: messageId })));
}

const decodeCursor = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      d: Schema.String,
      s: Schema.Number,
      m: Schema.String,
    }),
  ),
);

function decodeDiaryCursor(token: string, day: string): { sentAt: number; messageId: string } | undefined {
  if (!/^[A-Za-z0-9_-]{1,512}$/u.test(token)) return undefined;
  try {
    const parsed = decodeCursor(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(decodeBase64Url(token)),
    );
    if (Option.isNone(parsed)) return undefined;
    const cursor = parsed.value;
    if (
      cursor.d !== day ||
      !Number.isSafeInteger(cursor.s) ||
      cursor.s < 0 ||
      !cursor.m ||
      cursor.m.length > 256
    )
      return undefined;
    return { sentAt: cursor.s, messageId: cursor.m };
  } catch {
    return undefined;
  }
}

export async function todayDiaryReply(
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

export function createDiaryTextRoute(
  env: Env,
  trace: ExecutionTrace,
  send: (reply: string | CardElement) => Promise<unknown>,
  voiceFence?: VoiceFence,
): RouteDiaryText {
  const store = createDiaryIntentStore(env.DB);
  const decide = async (message: Parameters<RouteDiaryText>[0]): Promise<DiaryTextDecision> => {
    const { id, userId, text, sentAt, localDay } = message;
    if (sentAt === undefined || !localDay)
      return env.BUDDY_AGENT_MODEL ? { action: 'skip' } : { action: 'save' };
    const previous = await trace.measure('Lettura intento', () => readTelegramRoute(env.DB, userId, id));
    let record = previous.record;
    if (!record) {
      let intent: DiaryIntent;
      if (previous.turn) {
        const { turn } = previous;
        if (turn !== 'save' && turn !== 'today' && turn !== 'clarify') return { action: 'duplicate' };
        intent = turn;
      } else if (env.BUDDY_AGENT_MODEL) {
        const decision = await routeAgent(env, trace, message, send, voiceFence);
        if (typeof decision !== 'string') return decision;
        intent = decision;
      } else {
        const metrics: InferenceMetrics = {};
        const classifier = await telegramAiService(env, 'diary-intent', env.DIARY_INTENT_CLASSIFIER, metrics);
        if (!classifier || !(await admitAi(env.DB, env))) return { action: 'save' };
        intent = await trace.measure('Decisione', async (step) => {
          const result = await classifyDiaryIntent(text, classifier, undefined, () => {
            step.status = 'error';
          });
          Object.assign(step, metrics);
          return result;
        });
      }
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
    switch (record.intent) {
      case 'save':
        return { action: 'save' };
      case 'tasks': {
        const reply = await trace.measure('Lettura attività', () => showTasks(env.DB, userId));
        return { action: 'reply', send: () => send(reply) };
      }
      case 'today': {
        const reply = await trace.measure('Lettura diario', () =>
          todayDiaryReply(env, userId, localDay, env.BUDDY_DIARY_TIME_ZONE || defaultDiaryTimeZone),
        );
        return reply ? { action: 'reply', send: () => send(reply) } : { action: 'skip' };
      }
      case 'clarify': {
        if (!record.text || record.choice) {
          trace.status = 'skipped';
          return { action: 'skip' };
        }
        return {
          action: 'reply',
          send: () =>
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
            ),
        };
      }
      default: {
        const unreachable: never = record;
        throw new Error(`Unknown diary intent: ${unreachable}`);
      }
    }
  };
  return decide;
}

export async function finishDiaryChoice(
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
