import type { Fetcher } from '@cloudflare/workers-types';
import {
  DailyFinalizationUnavailable,
  dailyFinalizationRetryDelayMs,
  type DailyFinalizationProvider,
} from './daily-finalization.ts';
import type { DailySummarizerGate } from './daily-summarizer-gate.ts';

const endpoint = 'https://summarizer.internal/daily';
const requestTimeoutMs = 15_000;
const maxResponseBytes = 16 * 1024;

class UnusableResponse extends Error {}

function cancelWithoutWaiting(target: ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array>) {
  try {
    void target.cancel().catch(() => undefined);
  } catch {
    // Cancellation is best effort; a service body must never hold up finalization.
  }
}

async function readJsonBody(response: Response, signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) throw new Error('Summarizer request timed out');
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null && /^\d+$/.test(declaredLength) && Number(declaredLength) > maxResponseBytes) {
    if (response.body) cancelWithoutWaiting(response.body);
    throw new UnusableResponse();
  }

  if (!response.body) throw new UnusableResponse();
  const reader = response.body.getReader();
  const abortReader = () => cancelWithoutWaiting(reader);
  signal.addEventListener('abort', abortReader, { once: true });
  const bytes = new Uint8Array(maxResponseBytes);
  let total = 0;
  try {
    while (true) {
      if (signal.aborted) throw new Error('Summarizer request timed out');
      const read = await reader.read();
      if (signal.aborted) throw new Error('Summarizer request timed out');
      if (read.done) break;
      if (total + read.value.byteLength > maxResponseBytes) {
        cancelWithoutWaiting(reader);
        throw new UnusableResponse();
      }
      bytes.set(read.value, total);
      total += read.value.byteLength;
    }
  } catch (error) {
    if (!(error instanceof UnusableResponse)) cancelWithoutWaiting(reader);
    throw error;
  } finally {
    signal.removeEventListener('abort', abortReader);
    try {
      reader.releaseLock();
    } catch {
      // A stalled underlying read may still own the lock after cancellation.
    }
  }

  try {
    // TextDecoder's default BOM handling matches Response.json(): a leading UTF-8 BOM is stripped.
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, total)),
    );
  } catch {
    throw new UnusableResponse();
  }
}

export function createDailySummarizer(input: {
  service: Pick<Fetcher, 'fetch'>;
  gate: DailySummarizerGate;
  now: () => number;
}): DailyFinalizationProvider {
  const { service, gate, now } = input;
  return async ({ ownerId, localDay, version, sources }) => {
    const startedAt = now();
    const holdUntil = startedAt + dailyFinalizationRetryDelayMs;
    if (startedAt < 0 || !Number.isSafeInteger(startedAt) || !Number.isSafeInteger(holdUntil))
      throw new DailyFinalizationUnavailable();
    const token = crypto.randomUUID();
    let claimed: boolean;
    try {
      claimed = await gate.claim(token, startedAt, holdUntil);
    } catch {
      throw new DailyFinalizationUnavailable();
    }
    if (!claimed) throw new DailyFinalizationUnavailable();
    const fetchAt = now();
    if (!Number.isSafeInteger(fetchAt) || fetchAt < 0 || fetchAt + requestTimeoutMs > holdUntil)
      throw new DailyFinalizationUnavailable();

    const pause = async (): Promise<never> => {
      const failedAt = now();
      const until = failedAt + dailyFinalizationRetryDelayMs;
      if (failedAt >= 0 && Number.isSafeInteger(failedAt) && Number.isSafeInteger(until)) {
        // The claim still expires if the pause write has an uncertain outcome.
        await gate.pause(token, failedAt, until).catch(() => undefined);
      }
      throw new DailyFinalizationUnavailable();
    };

    const controller = new AbortController();
    let timeoutResolve!: () => void;
    const timedOut = new Promise<void>((resolve) => {
      timeoutResolve = resolve;
    });
    const timer = setTimeout(() => {
      controller.abort();
      timeoutResolve();
    }, requestTimeoutMs);
    type Outcome = { response: Response; result?: unknown; unusable: boolean };
    let outcome: Outcome | undefined;
    try {
      const operation = (async (): Promise<Outcome> => {
        const response = await service.fetch(endpoint, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ownerId, localDay, version, sources }),
          signal: controller.signal,
        });
        if (controller.signal.aborted) {
          if (response.body) cancelWithoutWaiting(response.body);
          throw new Error('Summarizer request timed out');
        }
        let result: unknown;
        let unusable = false;
        if (response.ok) {
          try {
            result = await readJsonBody(response, controller.signal);
          } catch (error) {
            if (!(error instanceof UnusableResponse)) throw error;
            unusable = true;
          }
        } else if (response.body) {
          cancelWithoutWaiting(response.body);
        }
        return { response, result, unusable };
      })();
      outcome = await Promise.race([operation, timedOut.then(() => undefined)]);
    } catch {
      return pause();
    } finally {
      clearTimeout(timer);
    }
    if (!outcome) return pause();
    if (outcome.response.status === 429 || outcome.response.status >= 500) return pause();
    // If release is uncertain, keep the generated result and let the claim expire.
    await gate.release(token).catch(() => undefined);
    if (!outcome.response.ok || outcome.unusable)
      throw new Error('Daily summarizer returned an unusable response');
    return outcome.result;
  };
}
