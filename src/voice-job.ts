export type VoiceJob = {
  messageId: string;
  threadId: string;
  userId: string;
  fileId: string;
  fileSize?: number;
  caption: string;
  sentAt: number;
  localDay: string;
};

const MAX_AUDIO_BYTES = 1024 * 1024;
const MAX_METADATA_BYTES = 64 * 1024;
const TELEGRAM_TIMEOUT_MS = 10_000;
const JOB_KEYS = new Set([
  'messageId',
  'threadId',
  'userId',
  'fileId',
  'fileSize',
  'caption',
  'sentAt',
  'localDay',
]);

export class TelegramVoiceUnavailable extends Error {
  constructor() {
    super('Telegram voice file is unavailable');
    this.name = 'TelegramVoiceUnavailable';
  }
}

function isCalendarDay(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= monthDays[month - 1];
}

function boundedString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength;
}

export function decodeVoiceJob(input: unknown): VoiceJob | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some((key) => !JOB_KEYS.has(key))) return undefined;
  if (
    !boundedString(value.messageId, 256) ||
    !boundedString(value.threadId, 256) ||
    !boundedString(value.userId, 256) ||
    !boundedString(value.fileId, 512) ||
    typeof value.caption !== 'string' ||
    value.caption.length > 4096 ||
    typeof value.sentAt !== 'number' ||
    !Number.isSafeInteger(value.sentAt) ||
    value.sentAt < 0 ||
    typeof value.localDay !== 'string' ||
    !isCalendarDay(value.localDay) ||
    (value.fileSize !== undefined &&
      (typeof value.fileSize !== 'number' ||
        !Number.isSafeInteger(value.fileSize) ||
        value.fileSize < 0 ||
        value.fileSize > MAX_AUDIO_BYTES))
  ) {
    return undefined;
  }
  return {
    messageId: value.messageId,
    threadId: value.threadId,
    userId: value.userId,
    fileId: value.fileId,
    ...(value.fileSize === undefined ? {} : { fileSize: value.fileSize }),
    caption: value.caption,
    sentAt: value.sentAt,
    localDay: value.localDay,
  };
}

async function readBounded(response: Response, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > limit)) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Telegram response exceeded size limit');
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      let abortListener: (() => void) | undefined;
      let read: ReadableStreamReadResult<Uint8Array>;
      try {
        read = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            abortListener = () => {
              reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
              void reader.cancel().catch(() => {});
            };
            signal.addEventListener('abort', abortListener, { once: true });
            if (signal.aborted) abortListener();
          }),
        ]);
      } finally {
        if (abortListener) signal.removeEventListener('abort', abortListener);
      }
      signal.throwIfAborted();
      const { done, value } = read;
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => {});
        throw new Error('Telegram response exceeded size limit');
      }
      chunks.push(value);
    }
  } finally {
    if (!signal.aborted) reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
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
    await metadataResponse.body?.cancel().catch(() => {});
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
        file.file_size > MAX_AUDIO_BYTES))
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
    await fileResponse.body?.cancel().catch(() => {});
    throw new Error('Telegram file download failed');
  }
  const bytes = await readBounded(fileResponse, MAX_AUDIO_BYTES, signal);
  if (!bytes.byteLength || (file.file_size !== undefined && bytes.byteLength !== file.file_size)) {
    throw new Error('Invalid Telegram file size');
  }
  return bytes;
}
