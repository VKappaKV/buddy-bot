import { afterEach, expect, it, vi } from 'vitest';
import { decodeVoiceJob, downloadTelegramVoice, TelegramVoiceUnavailable } from '../../src/voice/job.ts';

const MAX_FILE_SIZE = 1024 * 1024;
const API_URL = 'https://telegram.test';

const validJob = {
  messageId: 'message-123',
  threadId: 'thread-456',
  userId: 'user-789',
  fileId: 'telegram-file-id',
  fileSize: 12,
  caption: 'A short voice note',
  sentAt: 1_798_730_400,
  localDay: '2026-12-01',
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('accepts metadata-only voice jobs and rejects malformed, oversized, or audio-bearing payloads', () => {
  expect(decodeVoiceJob(validJob)).toEqual(validJob);
  expect(decodeVoiceJob({ ...validJob, fileSize: undefined })).toMatchObject({
    messageId: validJob.messageId,
    fileId: validJob.fileId,
  });
  expect(decodeVoiceJob({ ...validJob, localDay: '2026-02-29' })).toBeUndefined();
  expect(decodeVoiceJob({ ...validJob, messageId: '' })).toBeUndefined();
  expect(decodeVoiceJob({ ...validJob, fileSize: MAX_FILE_SIZE + 1 })).toBeUndefined();
  expect(decodeVoiceJob({ ...validJob, audio: 'base64-audio-data' })).toBeUndefined();
});

it.each([
  { sentAt: Number.MAX_SAFE_INTEGER + 1 },
  { sentAt: -1 },
  { fileSize: 1.5 },
  { fileSize: Number.NaN },
  { caption: 'x'.repeat(4097) },
  { executionId: '00000000-0000-0000-0000-000000000000' },
])('rejects invalid bounded voice metadata %j', (invalid) => {
  expect(decodeVoiceJob({ ...validJob, ...invalid })).toBeUndefined();
});

it('omits absent optional metadata and rejects an array at the queue boundary', () => {
  const decoded = decodeVoiceJob({ ...validJob, fileSize: undefined, executionId: undefined });
  expect(decoded).toBeDefined();
  expect(Object.hasOwn(decoded!, 'fileSize')).toBe(false);
  expect(Object.hasOwn(decoded!, 'executionId')).toBe(false);
  expect(decodeVoiceJob([validJob])).toBeUndefined();
});

it('resolves a fresh Telegram file path and returns the fetched bytes', async () => {
  const bytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53]);
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ok: true, result: { file_path: 'voice/abc.oga', file_size: bytes.length } }),
    )
    .mockResolvedValueOnce(new Response(bytes));
  vi.stubGlobal('fetch', fetchMock);

  const result = await downloadTelegramVoice(validJob, { botToken: 'test-token', apiUrl: API_URL });

  expect([...result]).toEqual([...bytes]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
    `${API_URL}/bottest-token/getFile?file_id=${encodeURIComponent(validJob.fileId)}`,
  );
  expect(String(fetchMock.mock.calls[1]?.[0])).toBe(`${API_URL}/file/bottest-token/voice/abc.oga`);
  expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ redirect: 'manual' });
});

it('classifies only Telegram’s exact invalid file_id response as unavailable', async () => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
    Response.json(
      {
        ok: false,
        error_code: 400,
        description: 'Bad Request: invalid file_id',
      },
      { status: 400 },
    ),
  );
  vi.stubGlobal('fetch', fetchMock);

  await expect(
    downloadTelegramVoice(validJob, { botToken: 'test-token', apiUrl: API_URL }),
  ).rejects.toBeInstanceOf(TelegramVoiceUnavailable);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([
  [
    'ambiguous invalid id',
    {
      ok: false,
      error_code: 400,
      description: 'Bad Request: wrong file_id or the file is temporarily unavailable',
    },
  ],
  ['different error description', { ok: false, error_code: 400, description: 'Bad Request: another issue' }],
  ['wrong error code', { ok: false, error_code: 429, description: 'Bad Request: invalid file_id' }],
])('keeps %s as a generic lookup failure', async (_label, payload) => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(payload, { status: 400 }));
  vi.stubGlobal('fetch', fetchMock);

  await expect(
    downloadTelegramVoice(validJob, { botToken: 'test-token', apiUrl: API_URL }),
  ).rejects.not.toBeInstanceOf(TelegramVoiceUnavailable);
});

it.each([404, 429, 500, 503])('keeps getFile HTTP %i as a generic lookup failure', async (status) => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status }));
  vi.stubGlobal('fetch', fetchMock);

  await expect(
    downloadTelegramVoice(validJob, { botToken: 'test-token', apiUrl: API_URL }),
  ).rejects.not.toBeInstanceOf(TelegramVoiceUnavailable);
});

it('rejects Telegram metadata that says the file is over the limit before downloading it', async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ok: true, result: { file_path: 'voice/large.oga', file_size: MAX_FILE_SIZE + 1 } }),
    );
  vi.stubGlobal('fetch', fetchMock);

  await expect(
    downloadTelegramVoice(validJob, { botToken: 'test-token', apiUrl: API_URL }),
  ).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('rejects a response with an oversized Content-Length before reading its body', async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ok: true, result: { file_path: 'voice/large.oga', file_size: 1 } }),
    )
    .mockResolvedValueOnce(
      new Response(new Uint8Array(), { headers: { 'content-length': String(MAX_FILE_SIZE + 1) } }),
    );
  vi.stubGlobal('fetch', fetchMock);

  await expect(
    downloadTelegramVoice(validJob, { botToken: 'test-token', apiUrl: API_URL }),
  ).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('rejects an oversized chunked download and unsafe file paths', async () => {
  const overLimitBody = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_FILE_SIZE + 1));
      controller.close();
    },
  });
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ok: true, result: { file_path: 'voice/large.oga', file_size: 1 } }),
    )
    .mockResolvedValueOnce(new Response(overLimitBody));
  vi.stubGlobal('fetch', fetchMock);

  await expect(
    downloadTelegramVoice(validJob, { botToken: 'test-token', apiUrl: API_URL }),
  ).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledTimes(2);

  fetchMock
    .mockReset()
    .mockResolvedValueOnce(
      Response.json({ ok: true, result: { file_path: '../outside.oga', file_size: 1 } }),
    );
  await expect(
    downloadTelegramVoice(validJob, { botToken: 'test-token', apiUrl: API_URL }),
  ).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('cancels a stalled response body when the request signal aborts', async () => {
  let markReadStarted!: () => void;
  const readStarted = new Promise<void>((resolve) => {
    markReadStarted = resolve;
  });
  let cancelled = false;
  const stalledBody = new ReadableStream<Uint8Array>(
    {
      pull() {
        markReadStarted();
        return new Promise<void>(() => {});
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ok: true, result: { file_path: 'voice/stalled.oga', file_size: 1 } }),
    )
    .mockResolvedValueOnce(new Response(stalledBody));
  vi.stubGlobal('fetch', fetchMock);
  const controller = new AbortController();

  const download = downloadTelegramVoice(validJob, {
    botToken: 'test-token',
    apiUrl: API_URL,
    signal: controller.signal,
  });
  await readStarted;
  controller.abort();

  await expect(download).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancelled).toBe(true);
  const firstSignal = fetchMock.mock.calls[0]?.[1]?.signal;
  const secondSignal = fetchMock.mock.calls[1]?.[1]?.signal;
  expect(firstSignal).toBeDefined();
  expect(secondSignal).toBe(firstSignal);
});
