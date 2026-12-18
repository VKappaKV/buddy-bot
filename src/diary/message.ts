import { Schema } from 'effect';

export const Incoming = Schema.Struct({
  channel: Schema.Literals(['telegram', 'whatsapp']),
  id: Schema.NonEmptyString,
  userId: Schema.NonEmptyString,
  text: Schema.String,
  sentAt: Schema.optionalKey(Schema.Number),
  localDay: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))),
});

export type DiaryMessage = typeof Incoming.Type;
export type Channel = DiaryMessage['channel'];
export type MessageKey = Pick<DiaryMessage, 'channel' | 'id'>;
export type Receipt = 'sent' | 'unknown';
