import { describe, expect, it, vi } from 'vitest';
import {
  DailyFinalizationUnavailable,
  dailyFinalizationRetryDelayMs,
} from '../../../src/daily/finalization.ts';
import { createDailySummarizer } from '../../../src/daily/summarizer/provider.ts';
import type { DailySummarizerGate } from '../../../src/daily/summarizer/gate.ts';

function makeGate(overrides: Partial<DailySummarizerGate> = {}) {
  const calls: { kind: string; args: unknown[] }[] = [];
  const gate = {
    claim: async (...args: Parameters<DailySummarizerGate['claim']>) => {
      calls.push({ kind: 'claim', args });
      return true;
    },
    pause: async (...args: Parameters<DailySummarizerGate['pause']>) => {
      calls.push({ kind: 'pause', args });
      return true;
    },
    release: async (...args: Parameters<DailySummarizerGate['release']>) => {
      calls.push({ kind: 'release', args });
    },
    ...overrides,
  } satisfies DailySummarizerGate;
  return { gate, calls };
}

const request = {
  ownerId: 'owner',
  localDay: '2026-11-30',
  version: 3,
  sources: [{ messageId: 'm1', sentAt: 12, text: 'Walked outside.' }],
};

describe('createDailySummarizer', () => {
  it('claims uniquely, preserves the fetch receiver, and posts the source snapshot', async () => {
    const { gate, calls } = makeGate();
    const receiver = { marker: true };
    const fetch = vi.fn(function (this: unknown, url: RequestInfo | URL, init?: RequestInit) {
      expect(this).toMatchObject(receiver);
      expect(url).toBe('https://summarizer.internal/daily');
      expect(init?.method).toBe('POST');
      expect(init?.redirect).toBe('manual');
      expect(JSON.parse(String(init?.body))).toEqual(request);
      return Promise.resolve(Response.json({ text: 'A new summary of the day.' }));
    });
    const now = vi.fn().mockReturnValueOnce(1_000).mockReturnValueOnce(1_000);
    const service = { fetch: fetch as never, ...receiver };
    const summarize = createDailySummarizer({ service, gate, now });
    await expect(summarize(request)).resolves.toEqual({ text: 'A new summary of the day.' });
    expect(calls.map(({ kind }) => kind)).toEqual(['claim', 'release']);
    expect(calls[0]?.args[0]).toMatch(/^[0-9a-f-]{36}$/i);
    expect(calls[0]?.args.slice(1)).toEqual([1_000, 1_000 + dailyFinalizationRetryDelayMs]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not contact the service when another worker owns the gate', async () => {
    const { gate, calls } = makeGate({
      claim: async (...args) => {
        calls.push({ kind: 'claim', args });
        return false;
      },
    });
    const fetch = vi.fn();
    const summarize = createDailySummarizer({ service: { fetch } as never, gate, now: () => 10 });
    await expect(summarize(request)).rejects.toBeInstanceOf(DailyFinalizationUnavailable);
    expect(fetch).not.toHaveBeenCalled();
    expect(calls.map(({ kind }) => kind)).toEqual(['claim']);
  });

  it('does not fetch when a successful claim leaves less than the request deadline', async () => {
    const { gate, calls } = makeGate();
    const fetch = vi.fn();
    const now = vi
      .fn()
      .mockReturnValueOnce(1_000)
      .mockReturnValueOnce(1_000 + dailyFinalizationRetryDelayMs - 14_999);
    const summarize = createDailySummarizer({ service: { fetch } as never, gate, now });
    await expect(summarize(request)).rejects.toBeInstanceOf(DailyFinalizationUnavailable);
    expect(fetch).not.toHaveBeenCalled();
    expect(calls.map(({ kind }) => kind)).toEqual(['claim']);
  });

  it('uses a fresh failure time for throttling and server errors', async () => {
    for (const status of [429, 503]) {
      const { gate, calls } = makeGate();
      const now = vi
        .fn()
        .mockReturnValueOnce(1_000_000)
        .mockReturnValueOnce(1_000_000)
        .mockReturnValueOnce(1_000_250);
      const fetch = vi.fn(async () => new Response(null, { status }));
      const summarize = createDailySummarizer({ service: { fetch } as never, gate, now });
      await expect(summarize(request)).rejects.toBeInstanceOf(DailyFinalizationUnavailable);
      expect(calls.map(({ kind }) => kind)).toEqual(['claim', 'pause']);
      expect(calls[1]?.args.slice(1)).toEqual([1_000_250, 1_000_250 + dailyFinalizationRetryDelayMs]);
    }
  });

  it('treats a body stream transport failure as an outage', async () => {
    const { gate, calls } = makeGate();
    let tick = 4;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new TypeError('stream failed'));
        },
      }),
    );
    const summarize = createDailySummarizer({
      service: { fetch: async () => response } as never,
      gate,
      now: () => tick++,
    });
    await expect(summarize(request)).rejects.toBeInstanceOf(DailyFinalizationUnavailable);
    expect(calls.map(({ kind }) => kind)).toEqual(['claim', 'pause']);
    expect(calls[1]?.args.slice(1)).toEqual([6, 6 + dailyFinalizationRetryDelayMs]);
  });

  it('keeps the deadline active while consuming the response body', async () => {
    vi.useFakeTimers();
    try {
      const { gate, calls } = makeGate();
      let tick = 4;
      let canceled = false;
      let settleHeaders!: (response: Response) => void;
      const fetchPromise = new Promise<Response>((resolve) => {
        settleHeaders = resolve;
      });
      const response = new Response(
        new ReadableStream<Uint8Array>({
          pull() {
            // Deliberately never resolve a read, even when the request signal aborts.
            return new Promise<void>(() => undefined);
          },
          cancel() {
            canceled = true;
          },
        }),
      );
      let capturedSignal: AbortSignal | undefined;
      const summarize = createDailySummarizer({
        service: {
          fetch: async (_url: RequestInfo | URL, init?: RequestInit) => {
            capturedSignal = init?.signal as AbortSignal;
            return fetchPromise;
          },
        } as never,
        gate,
        now: () => tick++,
      });
      const pending = expect(summarize(request)).rejects.toBeInstanceOf(DailyFinalizationUnavailable);
      await vi.advanceTimersByTimeAsync(10_000);
      settleHeaders(response);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(calls.map(({ kind }) => kind)).toEqual(['claim']);
      expect(canceled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(calls.map(({ kind }) => kind)).toEqual(['claim', 'pause']);
      expect(canceled).toBe(true);
      expect(capturedSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pauses when headers exceed the deadline even if fetch ignores the abort signal', async () => {
    vi.useFakeTimers();
    try {
      const { gate, calls } = makeGate();
      let tick = 4;
      let settleFetch!: (response: Response) => void;
      const fetchPromise = new Promise<Response>((resolve) => {
        settleFetch = resolve;
      });
      const summarize = createDailySummarizer({
        service: { fetch: () => fetchPromise } as never,
        gate,
        now: () => tick++,
      });
      const pending = expect(summarize(request)).rejects.toBeInstanceOf(DailyFinalizationUnavailable);
      await vi.advanceTimersByTimeAsync(15_000);
      await pending;
      expect(calls.map(({ kind }) => kind)).toEqual(['claim', 'pause']);
      let canceled = false;
      settleFetch(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"text":"late"}'));
            },
            cancel() {
              canceled = true;
            },
          }),
        ),
      );
      await vi.waitFor(() => expect(canceled).toBe(true));
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases after malformed JSON and other per-note client errors', async () => {
    const encoder = new TextEncoder();
    const invalidUtf8 = Uint8Array.of(...encoder.encode('{"text":"'), 0xc3, 0x28, ...encoder.encode('"}'));
    const canceled = vi.fn(() => new Promise<never>(() => {}));
    const clientError = new Response(new ReadableStream({ cancel: canceled }), { status: 422 });
    for (const response of [new Response('{'), new Response(invalidUtf8), clientError]) {
      const { gate, calls } = makeGate();
      const summarize = createDailySummarizer({
        service: { fetch: async () => response } as never,
        gate,
        now: () => 8,
      });
      await expect(summarize(request)).rejects.toBeTruthy();
      expect(calls.map(({ kind }) => kind)).toEqual(['claim', 'release']);
    }
    expect(canceled).toHaveBeenCalledOnce();
  });

  it('accepts split UTF-8 at the byte limit when the provider reuses the chunk buffer', async () => {
    const body = JSON.stringify({ text: 'é'.repeat(1_000), padding: 'x'.repeat(14_357) });
    const content = `\uFEFF${body}`;
    const bytes = new TextEncoder().encode(content);
    expect(bytes.byteLength).toBe(16 * 1024);
    const split = bytes.findIndex((byte, index) => byte >= 0xc0 && index < bytes.length - 1);
    const parts = [bytes.subarray(0, split + 1), bytes.subarray(split + 1)];
    const buffer = new Uint8Array(bytes.length);
    const { gate, calls } = makeGate();
    const summarize = createDailySummarizer({
      service: {
        fetch: async () =>
          new Response(
            new ReadableStream<Uint8Array>(
              {
                pull(controller) {
                  const part = parts.shift();
                  if (!part) return controller.close();
                  buffer.set(part);
                  controller.enqueue(buffer.subarray(0, part.length));
                },
              },
              { highWaterMark: 0 },
            ),
            { headers: { 'content-length': String(bytes.byteLength) } },
          ),
      } as never,
      gate,
      now: () => 8,
    });
    await expect(summarize(request)).resolves.toEqual({
      text: 'é'.repeat(1_000),
      padding: 'x'.repeat(14_357),
    });
    expect(calls.map(({ kind }) => kind)).toEqual(['claim', 'release']);
  });

  it('releases the same-note gate for bodies above the byte limit despite misleading length headers', async () => {
    const oversized = new TextEncoder().encode(JSON.stringify({ text: 'x'.repeat(16 * 1024) }));
    expect(oversized.byteLength).toBeGreaterThan(16 * 1024);
    for (const headers of [
      new Headers({ 'content-length': '1' }),
      new Headers(),
      new Headers({ 'content-length': String(oversized.byteLength + 1) }),
    ]) {
      const { gate, calls } = makeGate();
      const summarize = createDailySummarizer({
        service: {
          fetch: async () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(oversized);
                  controller.close();
                },
              }),
              { headers },
            ),
        } as never,
        gate,
        now: () => 8,
      });
      await expect(summarize(request)).rejects.toBeTruthy();
      expect(calls.map(({ kind }) => kind)).toEqual(['claim', 'release']);
    }
  });

  it('treats a declared body length above the byte limit as a per-note error', async () => {
    const { gate, calls } = makeGate();
    const summarize = createDailySummarizer({
      service: {
        fetch: async () =>
          new Response('{"text":"ok"}', { headers: { 'content-length': String(16 * 1024 + 1) } }),
      } as never,
      gate,
      now: () => 8,
    });
    await expect(summarize(request)).rejects.toBeTruthy();
    expect(calls.map(({ kind }) => kind)).toEqual(['claim', 'release']);
  });

  it('preserves usable 2xx values when release response is lost', async () => {
    const { gate } = makeGate({
      release: async () => {
        throw new Error('lost release response');
      },
    });
    const summarize = createDailySummarizer({
      service: { fetch: async () => Response.json({ text: 'Useful summary.' }) } as never,
      gate,
      now: () => 8,
    });
    await expect(summarize(request)).resolves.toEqual({ text: 'Useful summary.' });
  });

  it('does not release after pause write response is lost', async () => {
    const calls: string[] = [];
    const gate: DailySummarizerGate = {
      claim: async () => {
        calls.push('claim');
        return true;
      },
      pause: async () => {
        calls.push('pause');
        throw new Error('lost pause response');
      },
      release: async () => {
        calls.push('release');
      },
    };
    const summarize = createDailySummarizer({
      service: { fetch: async () => new Response(null, { status: 500 }) } as never,
      gate,
      now: () => 8,
    });
    await expect(summarize(request)).rejects.toBeInstanceOf(DailyFinalizationUnavailable);
    expect(calls).toEqual(['claim', 'pause']);
  });

  it('does not contact the service when its clock is invalid', async () => {
    const { gate, calls } = makeGate();
    const fetch = vi.fn();
    const summarize = createDailySummarizer({ service: { fetch } as never, gate, now: () => NaN });
    await expect(summarize(request)).rejects.toBeInstanceOf(DailyFinalizationUnavailable);
    expect(fetch).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });
});
