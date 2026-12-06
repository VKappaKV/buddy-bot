import type { Fetcher } from '@cloudflare/workers-types';
import {
  DailyFinalizationUnavailable,
  dailyFinalizationRetryDelayMs,
  type DailyFinalizationProvider,
} from '../finalization.ts';
import type { DailySummarizerGate } from './gate.ts';
import { cancelBody, readProviderBody, withinProviderDeadline } from '../../provider-body.ts';

const endpoint = 'https://summarizer.internal/daily';
const requestTimeoutMs = 15_000;
const maxResponseBytes = 16 * 1024;

class UnusableResponse extends Error {}

async function readJsonBody(response: Response, signal: AbortSignal): Promise<unknown> {
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null && /^\d+$/.test(declaredLength) && Number(declaredLength) > maxResponseBytes) {
    cancelBody(response.body);
    throw new UnusableResponse();
  }
  const bytes = await readProviderBody(response.body, maxResponseBytes, signal);
  if (!bytes) throw new UnusableResponse();
  try {
    // TextDecoder's default BOM handling matches Response.json(): a leading UTF-8 BOM is stripped.
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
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

    type Outcome = { response: Response; result?: unknown; unusable: boolean };
    let outcome: Outcome | undefined;
    try {
      outcome = await withinProviderDeadline(requestTimeoutMs, async (signal): Promise<Outcome> => {
        const response = await service.fetch(endpoint, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ownerId, localDay, version, sources }),
          signal,
        });
        if (signal.aborted) {
          cancelBody(response.body);
          signal.throwIfAborted();
        }
        let result: unknown;
        let unusable = false;
        if (response.ok) {
          try {
            result = await readJsonBody(response, signal);
          } catch (error) {
            if (!(error instanceof UnusableResponse)) throw error;
            unusable = true;
          }
        } else cancelBody(response.body);
        return { response, result, unusable };
      });
    } catch {
      return pause();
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
