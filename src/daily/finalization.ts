import { dailyConsiderationText } from './note/revision.ts';
import { Option, Schema } from 'effect';
import { type DailyNoteSource, type DailyNoteStore, type FinalizedDailyNote } from './note/store.ts';
import { parseDailyNoteFacts, type DailyNoteFact } from '../diary/facts.ts';

const decodeConsiderations = Schema.decodeUnknownOption(
  Schema.Struct({ text: Schema.String, facts: Schema.optionalKey(Schema.Unknown) }),
);

export type DailyFinalizationProvider = (input: {
  ownerId: string;
  localDay: string;
  version: number;
  sources: readonly DailyNoteSource[];
}) => Promise<unknown>;

type DayRevision = { ownerId: string; localDay: string; version: number };

export type DailyFinalizationOutcome = DayRevision & {
  status: 'finalized' | 'unavailable' | 'overflow' | 'stale' | 'failed';
};

export const dailyFinalizationRetryDelayMs = 5 * 60_000;

export class DailyFinalizationUnavailable extends Error {
  constructor() {
    super('Daily summarizer temporarily unavailable');
    this.name = 'DailyFinalizationUnavailable';
  }
}

type RevisionStore = Pick<
  DailyNoteStore,
  'readSources' | 'readRevision' | 'acquireLease' | 'parkOverflow' | 'releaseLease'
>;
type FinalizeStore = RevisionStore & Pick<DailyNoteStore, 'finalize' | 'deferRetry'>;
type DraftStore = RevisionStore & Pick<DailyNoteStore, 'prepareRevision' | 'deferRetry'>;
type RevisionOptions = {
  now: () => number;
  provider?: DailyFinalizationProvider;
  sourceLimit: number;
  leaseMs: number;
};

export type FinalizeClosedDaysInput = RevisionOptions & {
  store: FinalizeStore & Pick<DailyNoteStore, 'listEligibleClosedDays'>;
  ownerId: string;
  beforeLocalDay: string;
  limit: number;
};

export type PrepareEveningRecapInput = RevisionOptions & DayRevision & { store: DraftStore };
type Draft = { text: string; facts: readonly DailyNoteFact[] };
type FinalizeResult = DailyFinalizationOutcome['status'];

/** Prepare and durably retain an evening draft without advancing the published version. */
export async function prepareEveningRecap(input: PrepareEveningRecapInput): Promise<Draft | null> {
  const { ownerId, localDay, version, provider } = input;
  if (
    !provider ||
    !ownerId ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    input.sourceLimit < 1 ||
    input.leaseMs < 1
  )
    return null;
  const draft = await reviseDay(
    { ownerId, localDay, version },
    {
      ...input,
      provider,
      mode: 'draft',
      sourceLimit: Math.min(input.sourceLimit, 500),
    },
  );
  return typeof draft === 'string' ? null : draft;
}

function parseConsiderations(
  value: unknown,
  sources: readonly DailyNoteSource[],
): { considerations: { text: string }; facts: DailyNoteFact[] } | null {
  const parsed = decodeConsiderations(value);
  if (Option.isNone(parsed)) return null;
  const { text, facts } = parsed.value;
  const summary = text.trim();
  if ((!summary && sources.length > 0) || summary.length > 2_000) return null;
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
  const sourceIds = new Set(sources.map(({ messageId }) => messageId));
  return {
    considerations: { text: summary },
    facts: parseDailyNoteFacts(facts, sourceIds),
  };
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
  const days = await store.listEligibleClosedDays(
    ownerId,
    beforeLocalDay,
    currentTime,
    batchLimit,
    !provider,
  );
  const outcomes: DailyFinalizationOutcome[] = [];
  for (const { ownerId, localDay, inputVersion: version } of days) {
    const day = { ownerId, localDay, version };
    const status = await reviseDay(day, { ...input, mode: 'final', sourceLimit });
    outcomes.push({ ...day, status });
    if (provider && status === 'unavailable') break;
  }
  return outcomes;
}

type FinalizeWork = RevisionOptions & { mode: 'final'; store: FinalizeStore };
type DraftWork = RevisionOptions & { mode: 'draft'; store: DraftStore; provider: DailyFinalizationProvider };

function reviseDay(day: DayRevision, work: FinalizeWork): Promise<FinalizeResult>;
function reviseDay(day: DayRevision, work: DraftWork): Promise<FinalizeResult | Draft>;
async function reviseDay(day: DayRevision, work: FinalizeWork | DraftWork): Promise<FinalizeResult | Draft> {
  const { ownerId, localDay, version } = day;
  const { store, now, provider, sourceLimit, leaseMs, mode } = work;
  let prepared: FinalizedDailyNote | null = null;
  if (mode === 'final') {
    try {
      prepared = await store.readRevision(ownerId, localDay, version);
    } catch {
      return 'failed';
    }
    if (!provider && !prepared) return 'unavailable';
  }

  const token = `daily-${mode === 'draft' ? 'evening' : 'finalize'}-${crypto.randomUUID()}`;
  let release = false;
  try {
    const claimedAt = now();
    if (!Number.isSafeInteger(claimedAt)) return 'failed';
    release = await store.acquireLease(ownerId, localDay, version, token, claimedAt, leaseMs);
    if (!release) return 'stale';
    const { rows, overflow } = await store.readSources(ownerId, localDay, sourceLimit);
    if (overflow) {
      const parkedAt = now();
      if (!Number.isSafeInteger(parkedAt)) return 'failed';
      return (await store.parkOverflow(ownerId, localDay, version, token, parkedAt)) ? 'overflow' : 'stale';
    }
    if (mode === 'draft') {
      const existing = await store.readRevision(ownerId, localDay, version);
      if (existing)
        return {
          text: dailyConsiderationText(existing.considerations),
          facts: existing.facts,
        };
    }

    const sources = prepared?.sourceSnapshot ?? rows;
    let parsed: ReturnType<typeof parseConsiderations> = null;
    if (prepared) {
      parsed = parseConsiderations(
        { text: dailyConsiderationText(prepared.considerations), facts: prepared.facts },
        sources,
      );
    } else if (mode === 'draft' && !sources.length) {
      parsed = { considerations: { text: '' }, facts: [] };
    } else {
      if (!provider) return 'unavailable';
      try {
        parsed = parseConsiderations(await provider({ ...day, sources }), sources);
      } catch (error) {
        if (error instanceof DailyFinalizationUnavailable) return 'unavailable';
      }
    }

    if (!parsed) {
      if (work.mode === 'draft') return 'failed';
      const failedAt = now();
      const retryAfter = failedAt + dailyFinalizationRetryDelayMs;
      if (!Number.isSafeInteger(failedAt) || !Number.isSafeInteger(retryAfter)) return 'failed';
      // The deferred write owns the lease transition even if its outcome is uncertain.
      release = false;
      return (await work.store.deferRetry(ownerId, localDay, version, token, failedAt, retryAfter))
        ? 'failed'
        : 'stale';
    }
    const savedAt = now();
    if (!Number.isSafeInteger(savedAt)) return 'failed';
    const revision = {
      ...day,
      token,
      now: savedAt,
      finalizedAt: savedAt,
      sourceSnapshot: sources,
      ...parsed,
    };
    if (work.mode === 'final') return (await work.store.finalize(revision)) ? 'finalized' : 'stale';
    return (await work.store.prepareRevision(revision))
      ? { text: parsed.considerations.text, facts: parsed.facts }
      : 'stale';
  } catch {
    return 'failed';
  } finally {
    if (release) {
      try {
        await store.releaseLease(ownerId, localDay, token);
      } catch {
        /* lease expiry remains the recovery path */
      }
    }
  }
}
