import {
  evidenceCursorMaxLength,
  type EvidencePage,
  type EvidenceProgress,
  type EvidenceSource,
  type EvidenceWindow,
} from './integration-evidence.ts';
import type { IntegrationProvider } from './integration-launch.ts';

type Store = Pick<
  ReturnType<typeof import('./integration-evidence-store.ts').createIntegrationEvidenceStore>,
  'listSources' | 'readProgress' | 'commitPage' | 'failPage'
>;
type Access =
  | { status: 'ready'; accessToken: string; accountId: string; revision: number }
  | { status: 'retry' | 'reauth' };
type Target = { remoteId: string; parentId: string | null };
const DAY = 24 * 60 * 60 * 1000;
const OVERLAP = 2 * 60 * 1000;

export type EvidencePollOutcome =
  | { status: 'idle' }
  | { status: 'partial' | 'completed'; source: EvidenceSource; progress: EvidenceProgress }
  | { status: 'retry' | 'reauth'; source?: EvidenceSource }
  | { status: 'conflict'; source?: EvidenceSource };

export async function runNextEvidencePage(input: {
  ownerId: string;
  provider: IntegrationProvider;
  target?: Target;
  store: Store;
  getAccess(provider: IntegrationProvider): Promise<Access>;
  fetchPage(input: {
    source: EvidenceSource;
    accessToken: string;
    window: EvidenceWindow;
    cursor: string | null;
    signal: AbortSignal;
  }): Promise<EvidencePage>;
  now?: () => number;
  minIntervalMs?: number;
  classifyFailure?(
    error: unknown,
    source: EvidenceSource,
  ): 'unavailable' | 'reauth' | Promise<'unavailable' | 'reauth'>;
}): Promise<EvidencePollOutcome> {
  const clock = input.now ?? Date.now;
  const sources = await input.store.listSources(input.ownerId, input.provider);
  const found = input.target
    ? sources.find(
        (item) => item.remoteId === input.target!.remoteId && item.parentId === input.target!.parentId,
      )
    : sources[0];
  if (!found) return { status: input.target ? 'conflict' : 'idle' };
  const source: EvidenceSource = found;

  let progress = await input.store.readProgress(input.ownerId, source);
  const interval =
    input.minIntervalMs ?? (progress.window && progress.failure === null ? 60_000 : 5 * 60_000);
  if (progress.attemptedAt !== null && clock() - progress.attemptedAt < interval) return { status: 'idle' };

  let current = source;
  let access: Access;
  try {
    access = await input.getAccess(input.provider);
  } catch {
    return await saveAccessFailure('unavailable');
  }
  if (access.status !== 'ready')
    return await saveAccessFailure(access.status === 'reauth' ? 'reauth' : 'unavailable', access.status);
  if (access.accountId !== source.accountId) return { status: 'conflict', source };
  if (access.revision !== source.connectionRevision) {
    const refreshed = await input.store.listSources(input.ownerId, input.provider);
    const replacement = refreshed.find(
      (item) =>
        item.kind === source.kind &&
        item.remoteId === source.remoteId &&
        item.parentId === source.parentId &&
        item.accountId === source.accountId &&
        item.selectionGeneration === source.selectionGeneration &&
        item.selectionRevision === source.selectionRevision &&
        item.connectionRevision === access.revision,
    );
    if (!replacement) return { status: 'conflict', source };
    current = replacement;
    progress = await input.store.readProgress(input.ownerId, current);
  }

  const atStart = clock();
  if (!progress.window && progress.watermark !== null && progress.watermark >= atStart)
    return { status: 'idle' };
  const from = Math.max(0, progress.watermark === null ? atStart - 7 * DAY : progress.watermark - OVERLAP);
  const window = progress.window ?? { from, through: Math.min(atStart, from + 7 * DAY) };
  const signal = AbortSignal.timeout(15_000);
  let page: EvidencePage;
  try {
    page = await input.fetchPage({
      source: current,
      accessToken: access.accessToken,
      window,
      cursor: progress.window ? progress.cursor : null,
      signal,
    });
    if (
      !page ||
      !Array.isArray(page.events) ||
      page.events.length > 100 ||
      (page.nextCursor !== null &&
        (typeof page.nextCursor !== 'string' ||
          !page.nextCursor ||
          page.nextCursor.length > evidenceCursorMaxLength)) ||
      (progress.window && page.nextCursor !== null && page.nextCursor === progress.cursor)
    )
      throw new Error('Invalid evidence page');
  } catch (error) {
    let failure: 'unavailable' | 'reauth' = 'unavailable';
    try {
      failure = (await input.classifyFailure?.(error, current)) ?? 'unavailable';
    } catch {
      failure = 'unavailable';
    }
    const saved = await input.store.failPage({
      ownerId: input.ownerId,
      source: current,
      expectedVersion: progress.version,
      failure,
      now: clock(),
    });
    return saved
      ? { status: failure === 'reauth' ? 'reauth' : 'retry', source: current }
      : { status: 'conflict', source: current };
  }
  const saved = await input.store.commitPage({
    ownerId: input.ownerId,
    source: current,
    expectedVersion: progress.version,
    window,
    page,
    now: clock(),
  });
  if (!saved) return { status: 'conflict', source: current };
  progress = await input.store.readProgress(input.ownerId, current);
  return { status: page.nextCursor === null ? 'completed' : 'partial', source: current, progress };

  async function saveAccessFailure(
    failure: 'unavailable' | 'reauth',
    outcome: 'retry' | 'reauth' = 'retry',
  ): Promise<EvidencePollOutcome> {
    const saved = await input.store.failPage({
      ownerId: input.ownerId,
      source,
      expectedVersion: progress.version,
      failure,
      now: clock(),
    });
    return saved ? { status: outcome, source } : { status: 'conflict', source };
  }
}
