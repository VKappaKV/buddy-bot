import { describe, expect, it } from 'vitest';
import { runNextEvidencePage } from '../../../src/integration/evidence/import.ts';
import {
  evidenceCursorMaxLength,
  type EvidenceProgress,
  type EvidenceSource,
} from '../../../src/integration/evidence/model.ts';

const source: EvidenceSource = {
  provider: 'github',
  kind: 'repository',
  remoteId: 'repo',
  parentId: 'install',
  label: 'org/repo',
  accountId: 'acct',
  connectionRevision: 1,
  selectionGeneration: 2,
  selectionRevision: 3,
};
const blank = (): EvidenceProgress => ({
  version: 0,
  watermark: null,
  window: null,
  cursor: null,
  attemptedAt: null,
  failure: null,
});
function fixture(initial = blank()) {
  let progress = { ...initial };
  const commits: unknown[] = [];
  const store = {
    listSources: async () => [source],
    readProgress: async () => ({ ...progress }),
    commitPage: async (x: {
      expectedVersion: number;
      window: { from: number; through: number };
      page: { nextCursor: string | null };
      now: number;
    }) => {
      commits.push(x);
      if (x.expectedVersion !== progress.version) return false;
      progress = {
        version: progress.version + 1,
        watermark: x.page.nextCursor === null ? x.window.through : progress.watermark,
        window: x.page.nextCursor === null ? null : x.window,
        cursor: x.page.nextCursor,
        attemptedAt: x.now,
        failure: null,
      };
      return true;
    },
    failPage: async (x: { expectedVersion: number; failure: 'unavailable' | 'reauth'; now: number }) => {
      if (x.expectedVersion !== progress.version) return false;
      progress = { ...progress, version: progress.version + 1, attemptedAt: x.now, failure: x.failure };
      return true;
    },
  };
  return {
    store,
    commits,
    get progress() {
      return progress;
    },
  };
}
const ready = async () => ({
  status: 'ready' as const,
  accessToken: 'token',
  accountId: 'acct',
  revision: 1,
});

describe('runNextEvidencePage', () => {
  it('pins a seven day window through pagination, then advances the watermark', async () => {
    const f = fixture();
    const fetchPage = async ({ cursor }: { cursor: string | null }) => ({
      events: [],
      nextCursor: cursor ? null : 'next',
    });
    const first = await runNextEvidencePage({
      ownerId: 'owner',
      provider: 'github',
      store: f.store,
      getAccess: ready,
      fetchPage,
      now: () => 10 * 86_400_000,
    });
    expect(first.status).toBe('partial');
    expect(f.progress.window).toEqual({ from: 3 * 86_400_000, through: 10 * 86_400_000 });
    const second = await runNextEvidencePage({
      ownerId: 'owner',
      provider: 'github',
      store: f.store,
      getAccess: ready,
      fetchPage,
      now: () => 10 * 86_400_000 + 60_001,
    });
    expect(second.status).toBe('completed');
    expect(f.progress.watermark).toBe(10 * 86_400_000);
  });

  it('retains the active window and cursor on provider failure and reports revocation', async () => {
    const f = fixture({ ...blank(), version: 4, window: { from: 1, through: 9 }, cursor: 'keep' });
    const result = await runNextEvidencePage({
      ownerId: 'owner',
      provider: 'github',
      store: f.store,
      getAccess: ready,
      fetchPage: async () => {
        throw new Error('401');
      },
      classifyFailure: () => 'reauth',
      now: () => 20_000,
      minIntervalMs: 0,
    });
    expect(result.status).toBe('reauth');
    expect(f.progress).toMatchObject({ window: { from: 1, through: 9 }, cursor: 'keep', failure: 'reauth' });
  });

  it('keeps coverage visibly incomplete when a provider cursor exceeds the durable limit', async () => {
    const window = { from: 100, through: 200 };
    const f = fixture({ ...blank(), version: 3, watermark: 100, window, cursor: 'previous-page' });
    const result = await runNextEvidencePage({
      ownerId: 'owner',
      provider: 'github',
      store: f.store,
      getAccess: ready,
      fetchPage: async () => ({ events: [], nextCursor: 'x'.repeat(evidenceCursorMaxLength + 1) }),
      now: () => 250,
    });
    expect(result.status).toBe('retry');
    expect(f.commits).toEqual([]);
    expect(f.progress).toMatchObject({
      window,
      cursor: 'previous-page',
      watermark: 100,
      attemptedAt: 250,
      failure: 'unavailable',
    });
  });

  it('records access failures against the partial progress and reports a lost CAS as conflict', async () => {
    const initial = { ...blank(), version: 4, watermark: 7, window: { from: 1, through: 9 }, cursor: 'keep' };
    for (const [getAccess, expected] of [
      [
        async () => {
          throw new Error('offline');
        },
        'retry',
      ],
      [async () => ({ status: 'retry' as const }), 'retry'],
      [async () => ({ status: 'reauth' as const }), 'reauth'],
    ] as const) {
      const f = fixture(initial);
      const result = await runNextEvidencePage({
        ownerId: 'owner',
        provider: 'github',
        store: f.store,
        getAccess,
        fetchPage: async () => ({ events: [], nextCursor: null }),
        now: () => 20_000,
      });
      expect(result.status).toBe(expected);
      expect(f.progress).toMatchObject({
        version: 5,
        watermark: 7,
        window: { from: 1, through: 9 },
        cursor: 'keep',
        attemptedAt: 20_000,
        failure: expected === 'reauth' ? 'reauth' : 'unavailable',
      });
    }

    const f = fixture(initial);
    const staleStore = { ...f.store, failPage: async () => false };
    const result = await runNextEvidencePage({
      ownerId: 'owner',
      provider: 'github',
      store: staleStore,
      getAccess: async () => {
        throw new Error('offline');
      },
      fetchPage: async () => ({ events: [], nextCursor: null }),
      now: () => 30_000,
    });
    expect(result.status).toBe('conflict');
    expect(f.progress).toEqual(initial);
  });

  it('catches up from the existing watermark without skipping an old gap', async () => {
    const watermark = 5 * 86_400_000;
    const f = fixture({ ...blank(), watermark });
    const store = { ...f.store, listSources: async () => [{ ...source, connectionRevision: 2 }] };
    let received: { window: { from: number; through: number } } | undefined;
    const result = await runNextEvidencePage({
      ownerId: 'owner',
      provider: 'github',
      store,
      getAccess: async () => ({ status: 'ready', accessToken: 't', accountId: 'acct', revision: 2 }),
      fetchPage: async ({ window }) => {
        received = { window };
        return { events: [], nextCursor: null };
      },
      now: () => 100 * 86_400_000,
      minIntervalMs: 0,
    });
    expect(result.status).toBe('completed');
    expect(received?.window).toEqual({ from: watermark - 120_000, through: 12 * 86_400_000 - 120_000 });
  });

  it('accepts a source only after a same-account, same-selection revision refresh', async () => {
    const f = fixture();
    const store = { ...f.store, listSources: async () => [{ ...source, connectionRevision: 2 }] };
    let received: { window: { from: number; through: number } } | undefined;
    const result = await runNextEvidencePage({
      ownerId: 'owner',
      provider: 'github',
      store,
      getAccess: async () => ({ status: 'ready', accessToken: 't', accountId: 'acct', revision: 2 }),
      fetchPage: async ({ window }) => {
        received = { window };
        return { events: [], nextCursor: null };
      },
      now: () => 10 * 86_400_000,
      minIntervalMs: 0,
    });
    expect(result.status).toBe('completed');
    expect(received?.window).toEqual({ from: 3 * 86_400_000, through: 10 * 86_400_000 });
  });
});
