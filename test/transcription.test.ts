import { afterEach, expect, it, vi } from 'vitest';
import { transcribeVoice, WorkersAIQuotaExhausted } from '../src/transcription.ts';

const ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const TOKEN = 'private-test-token';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubResponse(response: Response) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

it.each([3036, '3036'])('classifies Workers AI daily quota code %s', async (code) => {
  const fetchMock = stubResponse(
    Response.json({ errors: [{ code, message: `sensitive body ${TOKEN}` }] }, { status: 429 }),
  );

  let caught: unknown;
  try {
    await transcribeVoice(new Uint8Array([1, 2, 3]), ACCOUNT_ID, TOKEN);
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(WorkersAIQuotaExhausted);
  expect(String(caught)).not.toContain(TOKEN);
  expect(String(caught)).not.toContain('sensitive body');
  expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
    authorization: `Bearer ${TOKEN}`,
  });
});

it.each([
  ['temporary capacity', { errors: [{ code: 3040 }] }],
  ['malformed JSON', '{ not JSON and still sensitive: private-test-token'],
  ['generic 429 response', { success: false }],
])('keeps %s as an ordinary HTTP error', async (_label, body) => {
  const response =
    typeof body === 'string' ? new Response(body, { status: 429 }) : Response.json(body, { status: 429 });
  stubResponse(response);

  const caught = await transcribeVoice(new Uint8Array([1]), ACCOUNT_ID, TOKEN).catch(
    (error: unknown) => error,
  );
  expect(caught).toBeInstanceOf(Error);
  expect(caught).not.toBeInstanceOf(WorkersAIQuotaExhausted);
  expect(String(caught)).toBe('Error: Workers AI returned HTTP 429');
  expect(String(caught)).not.toContain(TOKEN);
  expect(String(caught)).not.toContain('not JSON');
});

it('does not classify a quota code beyond the 64 KiB inspection limit', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(`${' '.repeat(65 * 1024)}{"errors":[{"code":3036}]}`));
    },
    cancel() {
      cancelled = true;
    },
  });
  stubResponse(new Response(body, { status: 429 }));

  await expect(transcribeVoice(new Uint8Array([1]), ACCOUNT_ID, TOKEN)).rejects.toMatchObject({
    message: 'Workers AI returned HTTP 429',
  });
  expect(cancelled).toBe(true);
});

it('returns decoded Whisper text for a successful response', async () => {
  const fetchMock = stubResponse(Response.json({ success: true, result: { text: 'Meet me at noon.' } }));

  await expect(transcribeVoice(new Uint8Array([1, 2, 3]), ACCOUNT_ID, TOKEN)).resolves.toBe(
    'Meet me at noon.',
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
    method: 'POST',
    redirect: 'manual',
  });
});

it('uses the injected fixture for quota classification without credentials or global fetch', async () => {
  const globalFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('global fetch was used'));
  vi.stubGlobal('fetch', globalFetch);
  const fixtureFetch = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ errors: [{ code: 3036, message: 'daily quota' }] }, { status: 429 }));

  await expect(
    transcribeVoice(new Uint8Array([1, 2, 3]), undefined, undefined, { fetch: fixtureFetch }),
  ).rejects.toBeInstanceOf(WorkersAIQuotaExhausted);

  expect(globalFetch).not.toHaveBeenCalled();
  expect(fixtureFetch).toHaveBeenCalledTimes(1);
  const [url, init] = fixtureFetch.mock.calls[0]!;
  expect(url).toBe('https://pilot-fault.internal/voice');
  expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
  expect(new Headers(init?.headers).has('authorization')).toBe(false);
  expect(JSON.parse(String(init?.body))).toEqual({ audio: 'AQID', task: 'transcribe' });
});

it('calls the injected fixture fetch with its receiver', async () => {
  const globalFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('global fetch was used'));
  vi.stubGlobal('fetch', globalFetch);
  const fixture = {
    calls: 0,
    async fetch(input: RequestInfo | URL, init?: RequestInit) {
      expect(this).toBe(fixture);
      this.calls += 1;
      expect(input).toBe('https://pilot-fault.internal/voice');
      expect(new Headers(init?.headers).has('authorization')).toBe(false);
      return Response.json({ success: true, result: { text: 'Receiver preserved.' } });
    },
  };

  await expect(transcribeVoice(new Uint8Array([1, 2, 3]), undefined, undefined, fixture)).resolves.toBe(
    'Receiver preserved.',
  );

  expect(fixture.calls).toBe(1);
  expect(globalFetch).not.toHaveBeenCalled();
});

it('uses the shared response parser for a successful fixture response', async () => {
  const globalFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('global fetch was used'));
  vi.stubGlobal('fetch', globalFetch);
  const fixtureFetch = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ success: true, result: { text: 'Fixture transcript.' } }));

  await expect(
    transcribeVoice(new Uint8Array([1, 2, 3]), undefined, undefined, { fetch: fixtureFetch }),
  ).resolves.toBe('Fixture transcript.');

  expect(globalFetch).not.toHaveBeenCalled();
  expect(fixtureFetch).toHaveBeenCalledTimes(1);
  const [, init] = fixtureFetch.mock.calls[0]!;
  expect(init?.headers).toMatchObject({ 'content-type': 'application/json' });
  expect(new Headers(init?.headers).has('authorization')).toBe(false);
  expect(JSON.parse(String(init?.body))).toEqual({ audio: 'AQID', task: 'transcribe' });
});
