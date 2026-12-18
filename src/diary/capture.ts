import { AiPaused } from '../ai/budget.ts';
import { isCalendarDay } from '../calendar.ts';
import { Effect, Schema } from 'effect';
import {
  TelegramVoiceUnavailable,
  maxAudioBytes,
  VoiceFailure,
  TerminalVoiceUnavailable,
  WorkersAIQuotaExhausted,
} from '../voice/job.ts';
import { Incoming, type Receipt } from './message.ts';
import { DiaryStorage, storage } from './store.ts';
export { cloudflareDiary } from './store.ts';

type Voice = {
  size?: number;
  download?: () => Promise<Uint8Array | ArrayBuffer>;
};
type Transcribe = (bytes: Uint8Array) => Promise<string>;
export type DiaryTextDecision =
  | { action: 'save' }
  | { action: 'duplicate' | 'paused' }
  | { action: 'reply'; send: () => Promise<unknown> }
  | { action: 'skip' };
/** Legacy callback routes are normalized at the capture boundary. */
export type RouteDiaryText = (
  message: typeof Incoming.Type,
) => Promise<DiaryTextDecision | (() => Promise<unknown>) | undefined>;

class ReplyFailure extends Schema.TaggedError<ReplyFailure>()('ReplyFailure', {
  cause: Schema.Defect(),
}) {}

export const capture = Effect.fn('capture')(function* (
  input: unknown,
  voice: Voice | undefined,
  policy: { testUser?: string; pairCode?: string },
  reply: (text: string) => Promise<unknown>,
  transcribe: Transcribe,
  routeText?: RouteDiaryText,
) {
  const message = yield* Schema.decodeUnknownEffect(Incoming)(input);
  if (
    (message.sentAt === undefined) !== (message.localDay === undefined) ||
    (message.channel !== 'telegram' && message.sentAt !== undefined) ||
    (message.sentAt !== undefined && (!Number.isSafeInteger(message.sentAt) || message.sentAt < 0)) ||
    (message.localDay !== undefined && !isCalendarDay(message.localDay))
  ) {
    return;
  }
  const diary = yield* DiaryStorage;
  const respond = (text: string) =>
    Effect.tryPromise({ try: () => reply(text), catch: (cause) => new ReplyFailure({ cause }) });

  if (policy.pairCode && message.text.trim() === policy.pairCode) {
    const user = policy.testUser ?? (yield* diary.owner(message.channel));
    if (user && user !== message.userId) return;
    if (yield* diary.pair(message.channel, message.userId)) yield* respond('Canale di test collegato.');
    return;
  }
  if (!message.text.trim() && !voice) return;
  const state = yield* diary.captureState(message, policy.testUser);
  if (state === 'ignore') return;

  let text = message.text;
  if (state === 'new') {
    if (voice) {
      const download = voice.download;
      if (!download) return yield* new VoiceFailure({ reason: 'download' });
      if ((voice.size ?? 0) > maxAudioBytes) return yield* new VoiceFailure({ reason: 'size' });
      const diagnoseVoice = (feedback: string) =>
        diary
          .claimVoiceDiagnostic(message)
          .pipe(Effect.flatMap((claimed) => (claimed ? respond(feedback).pipe(Effect.ignore) : Effect.void)));
      const bytes = yield* Effect.tryPromise({
        try: download,
        catch: (cause) =>
          cause instanceof TelegramVoiceUnavailable
            ? new TerminalVoiceUnavailable({})
            : new VoiceFailure({ reason: 'download', cause }),
      }).pipe(
        Effect.catchTag('TerminalVoiceUnavailable', () =>
          diagnoseVoice('Non riesco più a scaricare quel vocale. Inviamelo di nuovo oppure scrivimi.').pipe(
            Effect.as(undefined),
          ),
        ),
      );
      if (bytes === undefined) return;
      if (!bytes.byteLength || bytes.byteLength > maxAudioBytes)
        return yield* new VoiceFailure({ reason: 'size' });
      const transcript = yield* Effect.tryPromise({
        try: () => transcribe(new Uint8Array(bytes)),
        catch: (cause) =>
          new VoiceFailure({
            reason:
              cause instanceof AiPaused
                ? 'paused'
                : cause instanceof WorkersAIQuotaExhausted
                  ? 'quota'
                  : 'transcription',
            cause,
          }),
      });
      if (!transcript.trim()) {
        yield* diagnoseVoice('Non ho rilevato parole nel vocale. Puoi riprovare o scrivermi.');
        return;
      }
      text = [text.trim(), transcript.trim()].filter(Boolean).join('\n');
    }
    if (routeText) {
      if (voice) yield* diary.checkVoiceAuthority(message);
      const routed = yield* storage(() => routeText({ ...message, text }));
      const decision =
        typeof routed === 'function'
          ? { action: 'reply' as const, send: routed }
          : (routed ?? { action: 'save' as const });
      switch (decision.action) {
        case 'duplicate':
          // A concurrent delivery owns the terminal voice claim.
          return;
        case 'paused':
          return yield* new VoiceFailure({ reason: 'paused' });
        case 'save':
          break;
        case 'skip':
        case 'reply': {
          const claimed = !voice || (yield* diary.claimVoiceDiagnostic(message));
          if (claimed && decision.action === 'reply') {
            yield* Effect.tryPromise({ try: decision.send, catch: (cause) => new ReplyFailure({ cause }) });
          }
          return;
        }
      }
    }
  }

  const receipt = yield* diary.saveAndClaimReceipt(message, state === 'new' ? text : undefined);
  if (!receipt) return;
  // An ambiguous provider failure must not trigger a second confirmation.
  const status = yield* respond('Annotazione salvata.').pipe(
    Effect.match({ onFailure: (): Receipt => 'unknown', onSuccess: (): Receipt => 'sent' }),
  );
  yield* diary.finishReceipt(message, status);
});

export const listDiaryDay = Effect.fn('listDiaryDay')(function* (
  input: {
    channel: 'telegram';
    userId: string;
    localDay: string;
    after?: { sentAt: number; messageId: string };
  },
  policy: { testUser?: string; pairCode?: string },
) {
  const diary = yield* DiaryStorage;
  const user = policy.testUser ?? (yield* diary.owner(input.channel));
  if (input.userId !== user) return undefined;
  const rows = yield* diary.listDay(input);
  const hasMore = rows.length > 5;
  const entries = rows.slice(0, 5);
  const last = entries.at(-1);
  return {
    entries,
    ...(hasMore && last ? { next: { sentAt: last.sentAt, messageId: last.messageId } } : {}),
  };
});
