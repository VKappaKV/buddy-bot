import { describe, expect, it } from 'vitest';
import {
  DailyFinalizationUnavailable,
  dailyFinalizationRetryDelayMs,
  finalizeClosedDays,
} from '../../src/daily/finalization.ts';
import type { DailyNoteDay, DailyNoteSource, DailyNoteStore } from '../../src/daily/note/store.ts';

const source: DailyNoteSource = { messageId: 'm1', sentAt: 10, text: 'Walked by the river.' };
const day: DailyNoteDay = { ownerId: 'owner', localDay: '2026-11-29', inputVersion: 2, finalVersion: 1 };

function fakeStore(overrides: Partial<DailyNoteStore> = {}) {
  const finalized: Parameters<DailyNoteStore['finalize']>[0][] = [];
  const released: string[] = [];
  const parked: Parameters<DailyNoteStore['parkOverflow']>[] = [];
  const deferred: Parameters<DailyNoteStore['deferRetry']>[] = [];
  const store = {
    listEligibleClosedDays: async () => [day],
    readSources: async () => ({ rows: [source], overflow: false }),
    dirtyStatement: () => null,
    acquireLease: async () => true,
    parkOverflow: async (...args: Parameters<DailyNoteStore['parkOverflow']>) => {
      parked.push(args);
      return true;
    },
    finalize: async (input: Parameters<DailyNoteStore['finalize']>[0]) => {
      finalized.push(input);
      return true;
    },
    releaseLease: async (_owner: string, _localDay: string, token: string) => {
      released.push(token);
    },
    deferRetry: async (...args: Parameters<DailyNoteStore['deferRetry']>) => {
      deferred.push(args);
      return true;
    },
    readLatest: async () => null,
    readRevision: async () => null,
    prepareRevision: async () => true,
    ...overrides,
  } satisfies DailyNoteStore;
  return { store, finalized, released, parked, deferred };
}

describe('finalizeClosedDays', () => {
  it('stops scanning a batch after shared provider unavailability and leaves the version eligible', async () => {
    const { store, finalized, released, deferred } = fakeStore({
      listEligibleClosedDays: async () => [day, { ...day, localDay: '2026-11-30' }],
    });
    let calls = 0;
    const outcome = await finalizeClosedDays({
      store,
      ownerId: day.ownerId,
      beforeLocalDay: '2026-12-01',
      now: () => 100,
      provider: async () => {
        calls += 1;
        throw new DailyFinalizationUnavailable();
      },
      limit: 2,
      sourceLimit: 20,
      leaseMs: 1_000,
    });
    expect(outcome).toEqual([
      { ownerId: day.ownerId, localDay: day.localDay, version: 2, status: 'unavailable' },
    ]);
    expect(calls).toBe(1);
    expect(finalized).toEqual([]);
    expect(deferred).toEqual([]);
    expect(released).toHaveLength(1);
  });

  it('finalizes structured provider considerations with the exact ordered source snapshot', async () => {
    const { store, finalized, released } = fakeStore();
    const outcome = await finalizeClosedDays({
      store,
      ownerId: 'owner',
      beforeLocalDay: '2026-12-01',
      now: () => 100,
      provider: async ({ sources }) => ({
        text: `The notes describe an outdoor routine. ${sources.length} entry was recorded.`,
        facts: [
          { type: 'activity', description: 'Took a riverside walk.', sourceNoteId: 'm1' },
          {
            type: 'progress',
            area: 'health',
            description: 'Unsupported source fact.',
            sourceNoteId: 'missing',
          },
        ],
      }),
      limit: 10,
      sourceLimit: 20,
      leaseMs: 1_000,
    });
    expect(outcome).toEqual([{ ownerId: 'owner', localDay: day.localDay, version: 2, status: 'finalized' }]);
    expect(finalized[0]).toMatchObject({
      version: 2,
      sourceSnapshot: [source],
      considerations: { text: 'The notes describe an outdoor routine. 1 entry was recorded.' },
      facts: [{ type: 'activity', description: 'Took a riverside walk.', sourceNoteId: 'm1' }],
      finalizedAt: 100,
    });
    expect(released).toHaveLength(1);
  });

  it('preserves explicit unavailability without inventing generated content', async () => {
    let acquireCalls = 0;
    let readCalls = 0;
    const { store, finalized, released } = fakeStore({
      acquireLease: async () => {
        acquireCalls++;
        return true;
      },
      readSources: async () => {
        readCalls++;
        return { rows: [source], overflow: false };
      },
    });
    const outcome = await finalizeClosedDays({
      store,
      ownerId: 'owner',
      beforeLocalDay: '2026-12-01',
      now: () => 100,
      limit: 10,
      sourceLimit: 20,
      leaseMs: 1_000,
    });
    expect(outcome[0]?.status).toBe('unavailable');
    expect(finalized).toEqual([]);
    expect(released).toEqual([]);
    expect(acquireCalls).toBe(0);
    expect(readCalls).toBe(0);
  });

  it('does not finalize an overflowing snapshot', async () => {
    const { store, finalized, parked, released } = fakeStore({
      readSources: async () => ({ rows: [source], overflow: true }),
    });
    const outcome = await finalizeClosedDays({
      store,
      ownerId: 'owner',
      beforeLocalDay: '2026-12-01',
      now: () => 100,
      provider: async () => ({ text: 'The day included time outdoors and a quiet walk.' }),
      limit: 1,
      sourceLimit: 1,
      leaseMs: 1_000,
    });
    expect(outcome[0]?.status).toBe('overflow');
    expect(finalized).toEqual([]);
    expect(parked).toEqual([
      ['owner', day.localDay, day.inputVersion, expect.stringMatching(/^daily-finalize-/), 100],
    ]);
    expect(released).toHaveLength(1);
  });

  it('defers provider failures and rejects considerations copied from source text', async () => {
    const failing = fakeStore();
    let tick = 100;
    const failed = await finalizeClosedDays({
      store: failing.store,
      ownerId: 'owner',
      beforeLocalDay: '2026-12-01',
      now: () => tick++,
      provider: async () => {
        throw new Error('provider failed');
      },
      limit: 1,
      sourceLimit: 20,
      leaseMs: 1_000,
    });
    expect(failed[0]?.status).toBe('failed');
    expect(failing.deferred).toEqual([
      [
        'owner',
        day.localDay,
        day.inputVersion,
        expect.stringMatching(/^daily-finalize-/),
        102,
        102 + dailyFinalizationRetryDelayMs,
      ],
    ]);
    expect(failing.released).toHaveLength(0);

    const copied = fakeStore();
    const rejected = await finalizeClosedDays({
      store: copied.store,
      ownerId: 'owner',
      beforeLocalDay: '2026-12-01',
      now: () => 100,
      provider: async () => ({ text: 'Walked by the river.' }),
      limit: 1,
      sourceLimit: 20,
      leaseMs: 1_000,
    });
    expect(rejected[0]?.status).toBe('failed');
    expect(copied.finalized).toEqual([]);
    expect(copied.deferred).toHaveLength(1);
    expect(copied.released).toHaveLength(0);
  });

  it('marks a corrected version stale when the retry write loses its fence', async () => {
    const fenced = fakeStore({ deferRetry: async () => false });
    const outcome = await finalizeClosedDays({
      store: fenced.store,
      ownerId: 'owner',
      beforeLocalDay: '2026-12-01',
      now: () => 100,
      provider: async () => null,
      limit: 1,
      sourceLimit: 20,
      leaseMs: 1_000,
    });
    expect(outcome[0]?.status).toBe('stale');
    expect(fenced.released).toHaveLength(0);
  });

  it('leaves the lease to expire when the retry write response is uncertain', async () => {
    const uncertain = fakeStore({
      deferRetry: async () => {
        throw new Error('write response lost');
      },
    });
    const outcome = await finalizeClosedDays({
      store: uncertain.store,
      ownerId: 'owner',
      beforeLocalDay: '2026-12-01',
      now: () => 100,
      provider: async () => {
        throw new Error('provider failed');
      },
      limit: 1,
      sourceLimit: 20,
      leaseMs: 1_000,
    });
    expect(outcome[0]?.status).toBe('failed');
    expect(uncertain.released).toHaveLength(0);
  });

  it('rejects whitespace-normalized concatenations of every source row while allowing new prose', async () => {
    const rows: DailyNoteSource[] = [
      { messageId: 'm1', sentAt: 10, text: 'Walked by the river.' },
      { messageId: 'm2', sentAt: 20, text: 'Bought fresh apples.' },
    ];
    const pasted = fakeStore({ readSources: async () => ({ rows, overflow: false }) });
    const rejected = await finalizeClosedDays({
      store: pasted.store,
      ownerId: 'owner',
      beforeLocalDay: '2026-12-01',
      now: () => 100,
      provider: async () => ({ text: '  WALKED   by the river.\nBought   fresh apples.  ' }),
      limit: 1,
      sourceLimit: 20,
      leaseMs: 1_000,
    });
    expect(rejected[0]?.status).toBe('failed');
    expect(pasted.finalized).toEqual([]);

    const summarized = fakeStore({ readSources: async () => ({ rows, overflow: false }) });
    const accepted = await finalizeClosedDays({
      store: summarized.store,
      ownerId: 'owner',
      beforeLocalDay: '2026-12-01',
      now: () => 100,
      provider: async () => ({ text: 'The notes capture a riverside walk and a small grocery errand.' }),
      limit: 1,
      sourceLimit: 20,
      leaseMs: 1_000,
    });
    expect(accepted[0]?.status).toBe('finalized');
  });

  it('drops late work when the lease/version fence rejects the commit', async () => {
    const { store, finalized, released } = fakeStore({ finalize: async () => false });
    const outcome = await finalizeClosedDays({
      store,
      ownerId: 'owner',
      beforeLocalDay: '2026-12-01',
      now: () => 100,
      provider: async () => ({ text: 'The notes describe an outdoor routine and a walk.' }),
      limit: 1,
      sourceLimit: 20,
      leaseMs: 1_000,
    });
    expect(outcome[0]?.status).toBe('stale');
    expect(finalized).toEqual([]);
    expect(released).toHaveLength(1);
  });

  it('uses distinct unpredictable lease tokens across attempts', async () => {
    const tokens: string[] = [];
    const { store } = fakeStore({
      acquireLease: async (_owner, _localDay, _version, token) => {
        tokens.push(token);
        return false;
      },
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      await finalizeClosedDays({
        store,
        ownerId: 'owner',
        beforeLocalDay: '2026-12-01',
        now: () => 100,
        provider: async () => ({ text: 'A sufficiently meaningful daily summary.' }),
        limit: 1,
        sourceLimit: 20,
        leaseMs: 1_000,
      });
    }
    expect(tokens).toHaveLength(3);
    expect(new Set(tokens).size).toBe(tokens.length);
    expect(tokens.every((token) => /^daily-finalize-[0-9a-f-]{36}$/i.test(token))).toBe(true);
  });

  it('rejects unknown provider shapes and summaries outside the bounded meaningful range', async () => {
    for (const result of [
      null,
      ['A sufficiently meaningful summary.'],
      { text: '  ' },
      { text: 'x'.repeat(2_001) },
    ]) {
      const { store, finalized } = fakeStore();
      const outcome = await finalizeClosedDays({
        store,
        ownerId: 'owner',
        beforeLocalDay: '2026-12-01',
        now: () => 100,
        provider: async () => result,
        limit: 1,
        sourceLimit: 20,
        leaseMs: 1_000,
      });
      expect(outcome[0]?.status).toBe('failed');
      expect(finalized).toEqual([]);
    }
  });
});
