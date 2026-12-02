import type { DailyNoteDay, DailyNoteSource, DailyNoteStore } from './daily-note-store.ts';

export type DailyConsiderations = { text: string };

export type DailyFinalizationProvider = (input: {
  ownerId: string;
  localDay: string;
  version: number;
  sources: readonly DailyNoteSource[];
}) => Promise<unknown>;

export type DailyFinalizationOutcome = {
  ownerId: string;
  localDay: string;
  version: number;
  status: 'finalized' | 'unavailable' | 'overflow' | 'stale' | 'failed';
};

export const dailyFinalizationRetryDelayMs = 5 * 60_000;

export class DailyFinalizationUnavailable extends Error {
  constructor() {
    super('Daily summarizer temporarily unavailable');
    this.name = 'DailyFinalizationUnavailable';
  }
}

export type FinalizeClosedDaysInput = {
  store: Pick<
    DailyNoteStore,
    | 'listEligibleClosedDays'
    | 'readSources'
    | 'acquireLease'
    | 'parkOverflow'
    | 'finalize'
    | 'releaseLease'
    | 'deferRetry'
  >;
  ownerId: string;
  beforeLocalDay: string;
  now: () => number;
  provider?: DailyFinalizationProvider;
  limit: number;
  sourceLimit: number;
  leaseMs: number;
};

function parseConsiderations(
  value: unknown,
  sources: readonly DailyNoteSource[],
): DailyConsiderations | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const text = (value as Record<string, unknown>).text;
  if (typeof text !== 'string') return null;
  const summary = text.trim();
  if (!summary || summary.length > 2_000) return null;
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  const normalized = normalize(summary);
  const allSourceText = normalize(sources.map(({ text: sourceText }) => sourceText).join(' '));
  const directlyConcatenatedSourceText = normalize(
    sources.map(({ text: sourceText }) => sourceText).join(''),
  );
  if (
    sources.some(({ text: sourceText }) => normalized === normalize(sourceText)) ||
    (allSourceText !== '' && normalized === allSourceText) ||
    (directlyConcatenatedSourceText !== '' && normalized === directlyConcatenatedSourceText)
  )
    return null;
  return { text: summary };
}

/** Finalize a bounded set of closed days. Generation remains an injected, optional capability. */
export async function finalizeClosedDays(
  input: FinalizeClosedDaysInput,
): Promise<DailyFinalizationOutcome[]> {
  const { store, ownerId, beforeLocalDay, now, provider } = input;
  const batchLimit = Number.isInteger(input.limit) && input.limit > 0 ? Math.min(input.limit, 100) : 0;
  const sourceLimit =
    Number.isInteger(input.sourceLimit) && input.sourceLimit > 0 ? Math.min(input.sourceLimit, 500) : 0;
  if (
    !ownerId ||
    batchLimit === 0 ||
    sourceLimit === 0 ||
    !Number.isSafeInteger(input.leaseMs) ||
    input.leaseMs < 1
  )
    return [];

  const currentTime = now();
  if (!Number.isSafeInteger(currentTime)) return [];
  const days = await store.listEligibleClosedDays(ownerId, beforeLocalDay, currentTime, batchLimit);
  const outcomes: DailyFinalizationOutcome[] = [];
  for (const day of days) {
    const result = await finalizeOne(store, day, now, provider, sourceLimit, input.leaseMs);
    outcomes.push(result);
    if (provider && result.status === 'unavailable') break;
  }
  return outcomes;
}

async function finalizeOne(
  store: FinalizeClosedDaysInput['store'],
  day: DailyNoteDay,
  now: () => number,
  provider: DailyFinalizationProvider | undefined,
  sourceLimit: number,
  leaseMs: number,
): Promise<DailyFinalizationOutcome> {
  const outcome = (status: DailyFinalizationOutcome['status']): DailyFinalizationOutcome => ({
    ownerId: day.ownerId,
    localDay: day.localDay,
    version: day.inputVersion,
    status,
  });
  if (!provider) return outcome('unavailable');
  const token = `daily-finalize-${crypto.randomUUID()}`;
  let acquired = false;
  let deferringRetry = false;
  try {
    const acquiredAt = now();
    if (!Number.isSafeInteger(acquiredAt)) return outcome('failed');
    acquired = await store.acquireLease(
      day.ownerId,
      day.localDay,
      day.inputVersion,
      token,
      acquiredAt,
      leaseMs,
    );
    if (!acquired) return outcome('stale');
    const { rows, overflow } = await store.readSources(day.ownerId, day.localDay, sourceLimit);
    if (overflow) {
      const parkedAt = now();
      if (!Number.isSafeInteger(parkedAt)) return outcome('failed');
      return (await store.parkOverflow(day.ownerId, day.localDay, day.inputVersion, token, parkedAt))
        ? outcome('overflow')
        : outcome('stale');
    }
    let considerations: DailyConsiderations | null;
    try {
      considerations = parseConsiderations(
        await provider({
          ownerId: day.ownerId,
          localDay: day.localDay,
          version: day.inputVersion,
          sources: rows,
        }),
        rows,
      );
    } catch (error) {
      if (error instanceof DailyFinalizationUnavailable) return outcome('unavailable');
      considerations = null;
    }
    if (!considerations) {
      const failedAt = now();
      const retryAfter = failedAt + dailyFinalizationRetryDelayMs;
      if (!Number.isSafeInteger(failedAt) || !Number.isSafeInteger(retryAfter)) return outcome('failed');
      // The write owns the lease transition. If its result is unknown, lease expiry can recover the work.
      deferringRetry = true;
      const deferred = await store.deferRetry(
        day.ownerId,
        day.localDay,
        day.inputVersion,
        token,
        failedAt,
        retryAfter,
      );
      return outcome(deferred ? 'failed' : 'stale');
    }
    const finalizedAt = now();
    if (!Number.isSafeInteger(finalizedAt)) return outcome('failed');
    const committed = await store.finalize({
      ownerId: day.ownerId,
      localDay: day.localDay,
      version: day.inputVersion,
      token,
      now: finalizedAt,
      finalizedAt,
      sourceSnapshot: rows,
      considerations,
    });
    return outcome(committed ? 'finalized' : 'stale');
  } catch {
    return outcome('failed');
  } finally {
    if (acquired && !deferringRetry) {
      try {
        await store.releaseLease(day.ownerId, day.localDay, token);
      } catch {
        /* lease expiry remains the recovery path */
      }
    }
  }
}
