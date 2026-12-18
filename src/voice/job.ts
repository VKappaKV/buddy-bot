import { Option, Schema } from 'effect';
import { isCalendarDay } from '../calendar.ts';
import { cancelBody, readProviderBody } from '../provider-body.ts';

export const maxAudioBytes = 1024 * 1024;
const MAX_METADATA_BYTES = 64 * 1024;
const TELEGRAM_TIMEOUT_MS = 10_000;

const boundedString = (limit: number) =>
  Schema.String.check(Schema.makeFilter((value) => value.length > 0 && value.length <= limit));
const timestamp = Schema.Number.check(
  Schema.makeFilter((value) => Number.isSafeInteger(value) && value >= 0),
);
const voiceJob = Schema.Struct({
  executionId: Schema.optional(
    Schema.String.check(
      Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u),
    ),
  ),
  messageId: boundedString(256),
  threadId: boundedString(256),
  userId: boundedString(256),
  fileId: boundedString(512),
  fileSize: Schema.optional(timestamp.check(Schema.makeFilter((value) => value <= maxAudioBytes))),
  caption: Schema.String.check(Schema.makeFilter((value) => value.length <= 4096)),
  sentAt: timestamp,
  localDay: Schema.String.check(Schema.makeFilter(isCalendarDay)),
});
export type VoiceJob = typeof voiceJob.Type;
const decodeJob = Schema.decodeUnknownOption(voiceJob, { onExcessProperty: 'error' });

export class WorkersAIQuotaExhausted extends Error {
  constructor() {
    super('Workers AI daily free quota is exhausted');
    this.name = 'WorkersAIQuotaExhausted';
  }
}

export class VoiceFailure extends Schema.TaggedError<VoiceFailure>()('VoiceFailure', {
  reason: Schema.Literals(['download', 'size', 'transcription', 'quota', 'paused']),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export class TerminalVoiceUnavailable extends Schema.TaggedError<TerminalVoiceUnavailable>()(
  'TerminalVoiceUnavailable',
  {},
) {}

export class TelegramVoiceUnavailable extends Error {
  constructor() {
    super('Telegram voice file is unavailable');
    this.name = 'TelegramVoiceUnavailable';
  }
}

export function decodeVoiceJob(input: unknown): VoiceJob | undefined {
  const decoded = decodeJob(input);
  if (Option.isNone(decoded)) return undefined;
  const { executionId, fileSize, ...job } = decoded.value;
  return {
    ...job,
    ...(executionId === undefined ? {} : { executionId }),
    ...(fileSize === undefined ? {} : { fileSize }),
  };
}

async function readBounded(response: Response, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > limit)) {
    cancelBody(response.body);
    throw new Error('Telegram response exceeded size limit');
  }
  if (!response.body) return new Uint8Array();
  const bytes = await readProviderBody(response.body, limit, signal);
  if (!bytes) throw new Error('Telegram response exceeded size limit');
  return bytes;
}

function apiBase(apiUrl?: string): URL {
  let base: URL;
  try {
    base = new URL(apiUrl ?? 'https://api.telegram.org');
  } catch {
    throw new Error('Invalid Telegram API base');
  }
  if (base.protocol !== 'https:' && base.hostname !== 'localhost' && base.hostname !== '127.0.0.1') {
    throw new Error('Invalid Telegram API base');
  }
  if (base.username || base.password || base.search || base.hash)
    throw new Error('Invalid Telegram API base');
  base.pathname = `${base.pathname.replace(/\/+$/u, '')}/`;
  return base;
}

function safeFilePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 1024 &&
    !value.startsWith('/') &&
    !value.includes('\\') &&
    !/[?#]/u.test(value) &&
    !Array.from(value).some(
      (character) => character.charCodeAt(0) <= 0x20 || character.charCodeAt(0) === 0x7f,
    ) &&
    value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
  );
}

export async function downloadTelegramVoice(
  job: VoiceJob,
  config: { botToken: string; apiUrl?: string; signal?: AbortSignal },
): Promise<Uint8Array> {
  if (!config.botToken || config.botToken.length > 512) throw new Error('Invalid Telegram configuration');
  const base = apiBase(config.apiUrl);
  const token = encodeURIComponent(config.botToken);
  const signal = config.signal
    ? AbortSignal.any([config.signal, AbortSignal.timeout(TELEGRAM_TIMEOUT_MS)])
    : AbortSignal.timeout(TELEGRAM_TIMEOUT_MS);
  const getFileUrl = new URL(`bot${token}/getFile`, base);
  getFileUrl.searchParams.set('file_id', job.fileId);
  const metadataResponse = await fetch(getFileUrl, { method: 'GET', redirect: 'manual', signal });
  if (!metadataResponse.ok || metadataResponse.status >= 300) {
    if (metadataResponse.status === 400) {
      try {
        const errorBytes = await readBounded(metadataResponse, MAX_METADATA_BYTES, signal);
        const errorBody: unknown = JSON.parse(new TextDecoder().decode(errorBytes));
        if (
          errorBody &&
          typeof errorBody === 'object' &&
          (errorBody as { ok?: unknown }).ok === false &&
          (errorBody as { error_code?: unknown }).error_code === 400 &&
          typeof (errorBody as { description?: unknown }).description === 'string' &&
          (errorBody as { description: string }).description.toLowerCase() === 'bad request: invalid file_id'
        ) {
          throw new TelegramVoiceUnavailable();
        }
      } catch (error) {
        if (error instanceof TelegramVoiceUnavailable) throw error;
      }
      throw new Error('Telegram file lookup failed');
    }
    cancelBody(metadataResponse.body);
    throw new Error('Telegram file lookup failed');
  }
  const metadataBytes = await readBounded(metadataResponse, MAX_METADATA_BYTES, signal);
  let metadata: unknown;
  try {
    metadata = JSON.parse(new TextDecoder().decode(metadataBytes));
  } catch {
    throw new Error('Invalid Telegram file metadata');
  }
  if (!metadata || typeof metadata !== 'object') throw new Error('Invalid Telegram file metadata');
  const result = (metadata as { ok?: unknown; result?: unknown }).result;
  if ((metadata as { ok?: unknown }).ok !== true || !result || typeof result !== 'object') {
    throw new Error('Telegram file lookup failed');
  }
  const file = result as { file_path?: unknown; file_size?: unknown };
  if (
    !safeFilePath(file.file_path) ||
    (file.file_size !== undefined &&
      (typeof file.file_size !== 'number' ||
        !Number.isSafeInteger(file.file_size) ||
        file.file_size < 0 ||
        file.file_size > maxAudioBytes))
  ) {
    throw new Error('Invalid Telegram file metadata');
  }
  const encodedPath = file.file_path.split('/').map(encodeURIComponent).join('/');
  const fileUrl = new URL(`file/bot${token}/${encodedPath}`, base);
  if (fileUrl.origin !== base.origin || !fileUrl.pathname.startsWith(base.pathname)) {
    throw new Error('Invalid Telegram file path');
  }
  const fileResponse = await fetch(fileUrl, { method: 'GET', redirect: 'manual', signal });
  if (!fileResponse.ok || fileResponse.status >= 300) {
    cancelBody(fileResponse.body);
    throw new Error('Telegram file download failed');
  }
  const bytes = await readBounded(fileResponse, maxAudioBytes, signal);
  if (!bytes.byteLength || (file.file_size !== undefined && bytes.byteLength !== file.file_size)) {
    throw new Error('Invalid Telegram file size');
  }
  return bytes;
}
