import { Option, Schema } from 'effect';
import type { Env } from '../runtime/env.ts';

const rawChat = Schema.Struct({
  type: Schema.optionalKey(Schema.Unknown),
  id: Schema.optionalKey(Schema.Unknown),
});
const rawMedia = Schema.Struct({
  file_id: Schema.optionalKey(Schema.Unknown),
  file_size: Schema.optionalKey(Schema.Unknown),
});
const rawMessage = Schema.Struct({
  chat: Schema.optionalKey(rawChat),
  date: Schema.optionalKey(Schema.Unknown),
  text: Schema.optionalKey(Schema.Unknown),
  message_id: Schema.optionalKey(Schema.Unknown),
  reply_to_message: Schema.optionalKey(
    Schema.Struct({
      message_id: Schema.optionalKey(Schema.Unknown),
      chat: Schema.optionalKey(rawChat),
    }),
  ),
  caption: Schema.optionalKey(Schema.Unknown),
  voice: Schema.optionalKey(rawMedia),
  audio: Schema.optionalKey(rawMedia),
});
type TelegramRawMessage = typeof rawMessage.Type;
const decodeRawMessage = Schema.decodeUnknownOption(rawMessage);
const decodeRawUpdate = Schema.decodeUnknownOption(Schema.Struct({ message: rawMessage }));

export function telegramRawMessage(raw: unknown): TelegramRawMessage | undefined {
  const update = decodeRawUpdate(raw);
  if (Option.isSome(update)) return update.value.message;
  const message = decodeRawMessage(raw);
  return Option.isSome(message) ? message.value : undefined;
}

export function telegramVoiceFile(raw: TelegramRawMessage | undefined) {
  const media = raw?.voice ?? raw?.audio;
  if (!media || typeof media.file_id !== 'string' || !media.file_id) return undefined;
  return {
    fileId: media.file_id,
    ...(typeof media.file_size === 'number' ? { fileSize: media.file_size } : {}),
  };
}

export async function telegramOwner(env: Env): Promise<string | null> {
  if (env.TELEGRAM_USER) return env.TELEGRAM_USER;
  return env.DB.prepare('SELECT user_id FROM test_owners WHERE channel=?')
    .bind('telegram')
    .first<string>('user_id');
}

export async function telegramOwnerCommand(raw: unknown, ownerId: string, env: Env) {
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

export type OwnerCommand = NonNullable<Awaited<ReturnType<typeof telegramOwnerCommand>>>;

export function ownerReplyMessageId(raw: unknown, ownerId: string): string | undefined {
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
